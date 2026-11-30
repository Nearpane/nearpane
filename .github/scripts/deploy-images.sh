#!/usr/bin/env bash
# Point rdesk's Deployments at the images of one build and wait for them.
#
#   IMAGE=ghcr.io/<owner>/rdesk TAG=<commit> deploy-images.sh
#
# Uses $IMAGE-api:$TAG and $IMAGE-web:$TAG, with KUBECONFIG pointing at the
# cluster (deploy/k8s/deploy-access.sh). A part whose sources haven't changed
# since the commit it runs now is left alone: restarting the API drops the
# sessions that are signaling through it. If a rollout fails, it's undone.
#
# Each new image is pulled first, by a Job that only runs `true`, before any
# Deployment changes: the API is replaced stop-then-start (one may run), so a
# pull that hangs mid-rollout would leave no API at all.
set -euo pipefail

: "${IMAGE:?}" "${TAG:?}"
NS="${NS:-rdesk}"
COMMON=(packages package.json pnpm-lock.yaml pnpm-workspace.yaml)

running() { # deployment container -> the tag it runs
  local image
  image="$(kubectl -n "$NS" get deployment "$1" -o jsonpath="{.spec.template.spec.containers[?(@.name==\"$2\")].image}")"
  echo "${image##*:}"
}

unchanged() { # tag, paths... -> true if those paths are the same since commit <tag>
  local from="$1"
  shift
  git cat-file -e "$from^{commit}" 2>/dev/null && git diff --quiet "$from" HEAD -- "$@"
}

# Pull an image into the cluster (a Job running `true` in it); fail, having
# changed nothing, if that doesn't finish within 5 minutes.
pull() { # part image
  local job="pull-$1"
  kubectl -n "$NS" delete job "$job" --ignore-not-found --wait=true >/dev/null
  kubectl -n "$NS" apply -f - >/dev/null <<JOB
apiVersion: batch/v1
kind: Job
metadata: { name: $job }
spec:
  backoffLimit: 0
  activeDeadlineSeconds: 300
  ttlSecondsAfterFinished: 600
  template:
    spec:
      restartPolicy: Never
      imagePullSecrets: [{ name: ghcr }]
      securityContext: { runAsNonRoot: true, runAsUser: 1000, seccompProfile: { type: RuntimeDefault } }
      containers:
        - name: pull
          image: "$2"
          command: ["true"]
          resources: { requests: { cpu: 10m, memory: 16Mi }, limits: { memory: 64Mi } }
          securityContext: { allowPrivilegeEscalation: false, capabilities: { drop: [ALL] } }
JOB
  if ! kubectl -n "$NS" wait --for=condition=complete "job/$job" --timeout=310s >/dev/null; then
    echo "::error::couldn't pull $2 into the cluster within 5 minutes; nothing was changed"
    kubectl -n "$NS" delete job "$job" --ignore-not-found >/dev/null
    exit 1
  fi
  kubectl -n "$NS" delete job "$job" --ignore-not-found >/dev/null
  echo "$1: image pulled"
}

todo=()
if unchanged "$(running api api)" apps/server "${COMMON[@]}"; then
  echo "api: nothing changed, left as it is"
else
  todo+=(api)
fi
if unchanged "$(running web web)" apps/web "${COMMON[@]}"; then
  echo "web: nothing changed, left as it is"
else
  todo+=(web)
fi

for part in "${todo[@]}"; do pull "$part" "$IMAGE-$part:$TAG"; done

changed=()
for part in "${todo[@]}"; do
  case "$part" in
    api) kubectl -n "$NS" set image deployment/api "api=$IMAGE-api:$TAG" "updates=$IMAGE-api:$TAG" ;;
    web) kubectl -n "$NS" set image deployment/web "web=$IMAGE-web:$TAG" ;;
  esac
  changed+=("$part")
done

for part in "${changed[@]}"; do
  if ! kubectl -n "$NS" rollout status "deployment/$part" --timeout=300s; then
    echo "::error::$part didn't come up; going back to what ran before"
    for p in "${changed[@]}"; do kubectl -n "$NS" rollout undo "deployment/$p"; done
    exit 1
  fi
done
echo "deployed: ${changed[*]:-nothing}"
