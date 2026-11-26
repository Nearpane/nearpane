#!/usr/bin/env bash
# Bootstrap script for rdesk production on DOKS.
# This creates the namespace, ServiceAccount, RBAC, and placeholder secrets.
# See ../BOOTSTRAP.md for complete instructions and manual steps.
set -euo pipefail

NAMESPACE="${NAMESPACE:-rdesk}"
SA_NAME="${SA_NAME:-rdesk-deploy}"
NODE_NAME="${NODE_NAME:-}"

echo "==> Bootstrapping rdesk staging on cluster: $(kubectl config current-context)"
echo

# 1. Create namespace, ServiceAccount, and RBAC
echo "==> Creating namespace and ServiceAccount..."
kubectl apply -f - <<EOF
---
apiVersion: v1
kind: Namespace
metadata:
  name: ${NAMESPACE}
---
apiVersion: v1
kind: ServiceAccount
metadata:
  name: ${SA_NAME}
  namespace: ${NAMESPACE}
---
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: ${SA_NAME}
  namespace: ${NAMESPACE}
rules:
  - apiGroups: ["", "apps", "networking.k8s.io"]
    resources: ["*"]
    verbs: ["*"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: ${SA_NAME}
  namespace: ${NAMESPACE}
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: Role
  name: ${SA_NAME}
subjects:
  - kind: ServiceAccount
    name: ${SA_NAME}
    namespace: ${NAMESPACE}
EOF

# 2. Create ServiceAccount token secret
echo "==> Creating ServiceAccount token secret..."
kubectl apply -f - <<EOF
apiVersion: v1
kind: Secret
metadata:
  name: ${SA_NAME}-token
  namespace: ${NAMESPACE}
  annotations:
    kubernetes.io/service-account.name: ${SA_NAME}
type: kubernetes.io/service-account-token
EOF

echo "==> Waiting for token to be generated..."
sleep 3

# 3. Generate and create application secrets
echo "==> Generating application secrets..."
TURN_SECRET=$(openssl rand -hex 32)

cat > /tmp/secrets.env <<EOF
TURN_SECRET=$TURN_SECRET
GITHUB_TOKEN=
EOF

kubectl create configmap rdesk-secrets-source \
  --from-file=secrets.env=/tmp/secrets.env \
  --namespace=${NAMESPACE} \
  --dry-run=client -o yaml | kubectl apply -f -

rm /tmp/secrets.env
unset TURN_SECRET

echo "✓ Application secrets created in ConfigMap: rdesk-secrets-source"

# 3b. Create database secret placeholder (must be filled with actual Neon URL)
echo "==> Creating database secret placeholder..."
echo "⚠ WARNING: You must update rdesk-db-secret with your actual Neon Postgres URLs!"
kubectl create secret generic rdesk-db-secret \
  --from-literal=DATABASE_URL="postgresql://user:pass@ep-xxx-pooler.aws-ap-southeast-1.aws.neon.tech/main?sslmode=require&channel_binding=require" \
  --from-literal=DIRECT_URL="postgresql://user:pass@ep-xxx.aws-ap-southeast-1.aws.neon.tech/main?sslmode=require&channel_binding=require" \
  --namespace=${NAMESPACE} \
  --dry-run=client -o yaml | kubectl apply -f -

echo "✓ Database secret created (PLACEHOLDER - update with real values!)"

# 4. Label node for TURN (optional, if NODE_NAME is provided)
if [[ -n "$NODE_NAME" ]]; then
  echo "==> Labeling node '$NODE_NAME' for TURN..."
  kubectl label node "$NODE_NAME" rdesk/turn=true --overwrite
  echo "✓ Node labeled: $NODE_NAME (rdesk/turn=true)"
else
  echo "⚠ NODE_NAME not set. Skipping node label for TURN."
  echo "  To label a node manually: kubectl label node <node-name> rdesk/turn=true"
fi

# 5. Generate kubeconfig for CI
echo
echo "==> Generating kubeconfig for CI..."
KUBECONFIG_FILE="/tmp/${SA_NAME}-kubeconfig.yaml"
./deploy/k8s/scripts/create-kubeconfig.sh "${NAMESPACE}" "${SA_NAME}" "${SA_NAME}-token" > "$KUBECONFIG_FILE"
echo "✓ Kubeconfig saved to: $KUBECONFIG_FILE"
echo

# Summary
echo "======================================"
echo "Bootstrap complete!"
echo "======================================"
echo
echo "Next steps:"
echo "1. Update the database secret with your actual Neon Postgres URLs:"
echo "   kubectl create secret generic rdesk-db-secret \\"
echo "     --from-literal=DATABASE_URL='<neon-pooled-url>' \\"
echo "     --from-literal=DIRECT_URL='<neon-direct-url>' \\"
echo "     --namespace=${NAMESPACE} \\"
echo "     --dry-run=client -o yaml | kubectl apply -f -"
echo "   (Get URLs from Neon dashboard; see BOOTSTRAP.md for format)"
echo
echo "2. Add GitHub repository secrets (see BOOTSTRAP.md step 7):"
echo "   - KUBE_CONFIG: (paste contents of $KUBECONFIG_FILE)"
echo "   - DATABASE_URL: Neon pooled connection URL"
echo "   - DIRECT_URL: Neon direct connection URL (optional)"
echo
echo "3. If GHCR packages are private, create a pull secret:"
echo "   kubectl create secret docker-registry ghcr \\"
echo "     --docker-server=ghcr.io \\"
echo "     --docker-username=<your-github-username> \\"
echo "     --docker-password=<your-github-pat> \\"
echo "     --namespace=${NAMESPACE}"
echo
echo "4. Configure DigitalOcean firewall rules (see BOOTSTRAP.md step 2)"
echo
echo "5. Add Cloudflare DNS records (see BOOTSTRAP.md step 3):"
echo "   - rdesk.askbeam.app A -> 144.126.242.42 (DO LB)"
echo "   - turn.askbeam.app A -> <node-public-ip> (get with: kubectl get nodes -o wide)"
echo
echo "6. Deploy manually once to verify:"
echo "   cd deploy/k8s/overlays/staging"
echo "   kubectl get configmap rdesk-secrets-source -n ${NAMESPACE} -o jsonpath='{.data.secrets\.env}' > secrets.env"
echo "   kubectl apply -k ."
echo "   rm secrets.env"
echo
echo "7. Push to 'main' branch to trigger CI/CD"
echo
echo "⚠ Remember to delete the kubeconfig file after adding it to GitHub:"
echo "   rm $KUBECONFIG_FILE"
