#!/usr/bin/env bash
# Creates a kubeconfig for a ServiceAccount, using its token from a Secret.
# Usage: ./create-kubeconfig.sh <namespace> <serviceaccount> <token-secret-name>
set -euo pipefail

NAMESPACE="${1:?namespace required}"
SA_NAME="${2:?serviceaccount name required}"
TOKEN_SECRET="${3:?token secret name required}"

# Get the current cluster info from your kubeconfig
CLUSTER_NAME=$(kubectl config view --minify -o jsonpath='{.clusters[0].name}')
CLUSTER_SERVER=$(kubectl config view --minify -o jsonpath='{.clusters[0].cluster.server}')
CLUSTER_CA=$(kubectl config view --minify --raw -o jsonpath='{.clusters[0].cluster.certificate-authority-data}')

# Get the ServiceAccount token
SA_TOKEN=$(kubectl -n "$NAMESPACE" get secret "$TOKEN_SECRET" -o jsonpath='{.data.token}' | base64 -d)

# Create the kubeconfig
cat <<EOF
apiVersion: v1
kind: Config
clusters:
  - name: ${CLUSTER_NAME}
    cluster:
      certificate-authority-data: ${CLUSTER_CA}
      server: ${CLUSTER_SERVER}
contexts:
  - name: ${SA_NAME}@${CLUSTER_NAME}
    context:
      cluster: ${CLUSTER_NAME}
      namespace: ${NAMESPACE}
      user: ${SA_NAME}
current-context: ${SA_NAME}@${CLUSTER_NAME}
users:
  - name: ${SA_NAME}
    user:
      token: ${SA_TOKEN}
EOF
