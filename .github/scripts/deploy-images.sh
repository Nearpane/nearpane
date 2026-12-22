#!/usr/bin/env bash
# Point rdesk's Deployments at the images of one build and wait for them.
#
#   IMAGE=ghcr.io/<owner>/rdesk TAG=<commit> [WEB_TAG=<commit>-<fingerprint>] deploy-images.sh
#
# Uses $IMAGE-api:$TAG and $IMAGE-web:$WEB_TAG (default $TAG), with KUBECONFIG
# pointing at the cluster (deploy/k8s/deploy-access.sh). A part whose sources
# haven't changed since the commit it runs now is left alone: restarting the
# API drops the sessions that are signaling through it. If a rollout fails,
# it's undone.
#
# An older build never replaces a newer one: after two quick merges the first
# one's deploy can come last. If the API or the web app runs a commit that
# already contains this one, nothing is changed. To go back, revert the commit
# on main, or run this by hand with ALLOW_OLDER=1.
#
# The web image also depends on its build arguments (the site address, the
# operator: .github/workflows/docker.yml). WEB_TAG carries a fingerprint of
# them after the commit; when it differs from the running tag's, the web app
# is deployed even if its sources haven't changed.
#
# Each new image is pulled first, by a Job that only runs `true`, before any
# Deployment changes, so a slow or stuck pull can't leave a rollout half done
# (with the API's old Recreate strategy it left no API at all).
set -euo pipefail

: "${IMAGE:?}" "${TAG:?}"
WEB_TAG="${WEB_TAG:-$TAG}"
NS="${NS:-rdesk}"
PULL_TIMEOUT="${PULL_TIMEOUT:-2700}" # seconds
COMMON=(packages package.json pnpm-lock.yaml pnpm-workspace.yaml)

running() { # deployment container -> the tag it runs
  local image
  image="$(kubectl -n "$NS" get deployment "$1" -o jsonpath="{.spec.template.spec.containers[?(@.name==\"$2\")].image}")"
  echo "${image##*:}"
}

fingerprint() { # tag -> the part after <commit>-, or nothing
  [[ "$1" == *-* ]] && echo "${1#*-}" || true
}

unchanged() { # tag, paths... -> true if those paths are the same since commit <tag>
  local from="$1"
  shift
  git cat-file -e "$from^{commit}" 2>/dev/null && git diff --quiet "$from" HEAD -- "$@"
}

newer() { # tag -> true if commit <tag> comes after the one being deployed
  local at
  at="$(git rev-parse --verify --quiet "$1^{commit}")" || return 1 # not a commit we know
  [[ "$at" != "$(git rev-parse HEAD)" ]] && git merge-base --is-ancestor HEAD "$at"
}

# Pull an image into the cluster (a Job running `true` in it); fail, having
# changed nothing, if that doesn't finish in time. Generous: nothing has
# changed yet, and ghcr.io can be slow to a cluster (~300 KB/s seen, 10
# minutes and more for the API image).
pull() { # part image
  local job="pull-$1"
  kubectl -n "$NS" delete job "$job" --ignore-not-found --wait=true >/dev/null
  kubectl -n "$NS" apply -f - >/dev/null <<JOB
apiVersion: batch/v1
kind: Job
metadata: { name: $job }
spec:
  backoffLimit: 0
  activeDeadlineSeconds: $PULL_TIMEOUT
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
  if ! kubectl -n "$NS" wait --for=condition=complete "job/$job" --timeout="$((PULL_TIMEOUT + 10))s" >/dev/null; then
    echo "::error::couldn't pull $2 into the cluster within $((PULL_TIMEOUT / 60)) minutes; nothing was changed"
    kubectl -n "$NS" delete job "$job" --ignore-not-found >/dev/null
    exit 1
  fi
  kubectl -n "$NS" delete job "$job" --ignore-not-found >/dev/null
  echo "$1: image pulled"
}

api_now="$(running api api)"
web_now="$(running web web)"
if [[ "${ALLOW_OLDER:-}" != 1 ]]; then
  for now in "$api_now" "${web_now%%-*}"; do
    if newer "$now"; then
      echo "::notice::the cluster already runs $now, which is newer than $(git rev-parse HEAD); nothing was changed"
      exit 0
    fi
  done
fi

todo=()
if unchanged "$api_now" apps/server "${COMMON[@]}"; then
  echo "api: nothing changed, left as it is"
else
  todo+=(api)
fi
if [[ "$(fingerprint "$web_now")" != "$(fingerprint "$WEB_TAG")" ]]; then
  echo "web: build arguments changed, deploying"
  todo+=(web)
elif unchanged "${web_now%%-*}" apps/web "${COMMON[@]}"; then
  echo "web: nothing changed, left as it is"
else
  todo+=(web)
fi

image() { # part -> its image for this deploy
  if [[ "$1" == web ]]; then echo "$IMAGE-web:$WEB_TAG"; else echo "$IMAGE-$1:$TAG"; fi
}

for part in "${todo[@]}"; do pull "$part" "$(image "$part")"; done

changed=()
for part in "${todo[@]}"; do
  case "$part" in
    api) kubectl -n "$NS" set image deployment/api "api=$IMAGE-api:$TAG" "updates=$IMAGE-api:$TAG" ;;
    web) kubectl -n "$NS" set image deployment/web "web=$(image web)" ;;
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
