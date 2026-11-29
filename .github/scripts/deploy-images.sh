#!/usr/bin/env bash
# Point rdesk's Deployments at the images of one build and wait for them.
#
#   IMAGE=ghcr.io/<owner>/rdesk TAG=<commit> deploy-images.sh
#
# Uses $IMAGE-api:$TAG and $IMAGE-web:$TAG, with KUBECONFIG pointing at the
# cluster (deploy/k8s/deploy-access.sh). A part whose sources haven't changed
# since the commit it runs now is left alone: restarting the API drops the
# sessions that are signaling through it. If a rollout fails, it's undone.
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

changed=()
if unchanged "$(running api api)" apps/server "${COMMON[@]}"; then
  echo "api: nothing changed, left as it is"
else
  kubectl -n "$NS" set image deployment/api "api=$IMAGE-api:$TAG" "updates=$IMAGE-api:$TAG"
  changed+=(api)
fi
if unchanged "$(running web web)" apps/web "${COMMON[@]}"; then
  echo "web: nothing changed, left as it is"
else
  kubectl -n "$NS" set image deployment/web "web=$IMAGE-web:$TAG"
  changed+=(web)
fi

for part in "${changed[@]}"; do
  if ! kubectl -n "$NS" rollout status "deployment/$part" --timeout=300s; then
    echo "::error::$part didn't come up; going back to what ran before"
    for p in "${changed[@]}"; do kubectl -n "$NS" rollout undo "deployment/$p"; done
    exit 1
  fi
done
echo "deployed: ${changed[*]:-nothing}"
