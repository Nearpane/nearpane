# Staging Bootstrap for rdesk on DOKS

One-time setup for deploying rdesk to the **staging** environment on DigitalOcean Kubernetes cluster `nearpane` (SGP1). After this, CI deploys automatically **from pull requests** (not from `main`).

**Important deployment model:**
- **Staging** (this cluster, `rdesk.askbeam.app`): Deploys automatically from PRs when tests pass
- **Main branch**: Reserved for future production. Does NOT deploy to staging. Publishes `:latest` images for production use
- **Production**: Will use a separate overlay, cluster, and deploy job (see "Adding Production" section below)

## Prerequisites

- `kubectl` configured with admin access to the cluster
- `doctl` for DigitalOcean operations (optional, for firewall/DNS verification)
- Access to the GitHub repository settings (to add secrets)

## 1. Node Label for TURN

The TURN relay runs on `hostNetwork`, so it needs a node with a public IP. Label one node:

```bash
# List nodes and their public IPs
kubectl get nodes -o wide

# Label the node (replace <node-name> with the actual name)
kubectl label node <node-name> rdesk/turn=true
```

**Current node IP:** `201.79.120.215` (may change if the node is recycled; see "Node IP Changes" below).

## 2. DigitalOcean Firewall Rules

The TURN relay needs inbound access on the labeled node. Add these rules to the node's firewall (or the cluster's default firewall):

- **TCP 3478**: TURN signaling
- **UDP 3478**: TURN signaling
- **UDP 49152-65535**: TURN relay ports

```bash
# Example with doctl (adjust to your firewall name/ID)
FIREWALL_ID=$(doctl compute firewall list --format ID,Name | grep k8s-nearpane | awk '{print $1}')
doctl compute firewall add-rules $FIREWALL_ID \
  --inbound-rules "protocol:tcp,ports:3478,sources:addresses:0.0.0.0/0,addresses:::/0" \
  --inbound-rules "protocol:udp,ports:3478,sources:addresses:0.0.0.0/0,addresses:::/0" \
  --inbound-rules "protocol:udp,ports:49152-65535,sources:addresses:0.0.0.0/0,addresses:::/0"
```

Or add via the DigitalOcean dashboard: Networking → Firewalls → (your cluster's firewall).

## 3. Cloudflare DNS Records

Add these DNS records in Cloudflare for `askbeam.app`:

| Type | Name               | Content          | Proxy | TTL  |
|------|-------------------|------------------|-------|------|
| A    | `rdesk`           | `144.126.242.42` | DNS   | Auto |
| A    | `turn`            | `201.79.120.215` | DNS   | Auto |

- **`rdesk.askbeam.app`** → DigitalOcean LoadBalancer (Traefik)
- **`turn.askbeam.app`** → Node public IP (for TURN)

**Important:** If the node IP changes, update the `turn.askbeam.app` A record and the `TURN_URLS` in `deploy/k8s/overlays/prod/kustomization.yaml`.

## 4. Namespace and ServiceAccount for CI

Create the namespace and a ServiceAccount with deployment permissions:

```bash
kubectl apply -f - <<'EOF'
---
apiVersion: v1
kind: Namespace
metadata:
  name: rdesk
---
apiVersion: v1
kind: ServiceAccount
metadata:
  name: rdesk-deploy
  namespace: rdesk
---
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: rdesk-deploy
  namespace: rdesk
rules:
  - apiGroups: ["", "apps", "networking.k8s.io"]
    resources: ["*"]
    verbs: ["*"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: rdesk-deploy
  namespace: rdesk
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: Role
  name: rdesk-deploy
subjects:
  - kind: ServiceAccount
    name: rdesk-deploy
    namespace: rdesk
EOF
```

## 5. Long-Lived ServiceAccount Token

DigitalOcean's downloaded kubeconfig tokens expire. Create a long-lived token for CI:

```bash
kubectl apply -f - <<'EOF'
apiVersion: v1
kind: Secret
metadata:
  name: rdesk-deploy-token
  namespace: rdesk
  annotations:
    kubernetes.io/service-account.name: rdesk-deploy
type: kubernetes.io/service-account-token
EOF

# Wait a moment for the token to be created
sleep 2

# Extract and save the kubeconfig
./deploy/k8s/scripts/create-kubeconfig.sh rdesk rdesk-deploy rdesk-deploy-token > /tmp/rdesk-kubeconfig.yaml
```

**Save `/tmp/rdesk-kubeconfig.yaml`** — you'll add it as a GitHub secret next. Then delete the local copy:

```bash
rm /tmp/rdesk-kubeconfig.yaml
```

## 6. Application Secrets in the Cluster

Generate and create the production secrets in the cluster (never committed to git):

```bash
# Generate TURN secret
TURN_SECRET=$(openssl rand -hex 32)

# Create Secret (not ConfigMap) for sensitive data
kubectl create secret generic rdesk-secrets \
  --from-literal=TURN_SECRET="$TURN_SECRET" \
  --from-literal=GITHUB_TOKEN="" \
  --namespace=rdesk \
  --dry-run=client -o yaml | kubectl apply -f -

unset TURN_SECRET
```

**Note:** Secrets are created directly in the cluster (not via kustomization secretGenerator), so CI doesn't need to extract them.

### Database Connection (Neon Postgres)

Staging uses an external **Neon Postgres** database (region: `aws ap-southeast-1`, pooled endpoint). Create the database secret from the GitHub Actions secret `DATABASE_URL`:

```bash
# Get DATABASE_URL from GitHub Actions secrets or your Neon dashboard
# Format: postgresql://user:password@ep-xxx-pooler.aws-ap-southeast-1.aws.neon.tech/dbname?sslmode=require&channel_binding=require

# DIRECT_URL (optional, for migrations): Replace '-pooler' with direct endpoint
# Format: postgresql://user:password@ep-xxx.aws-ap-southeast-1.aws.neon.tech/dbname?sslmode=require&channel_binding=require

kubectl create secret generic rdesk-db-secret \
  --from-literal=DATABASE_URL="<your-neon-pooled-url>" \
  --from-literal=DIRECT_URL="<your-neon-direct-url>" \
  --namespace=rdesk \
  --dry-run=client -o yaml | kubectl apply -f -
```

**Neon Pooled vs Direct Endpoints:**

- **Pooled endpoint** (with `-pooler` in hostname): Used by the API for application queries. Faster connection pooling via PgBouncer, but limited transaction mode.
- **Direct endpoint** (without `-pooler`): Used by Prisma for `migrate deploy`. Full transaction support required for migrations.

**Example:**
- Pooled: `postgresql://user:pass@ep-abc123-pooler.aws-ap-southeast-1.aws.neon.tech/main?sslmode=require&channel_binding=require`
- Direct: `postgresql://user:pass@ep-abc123.aws-ap-southeast-1.aws.neon.tech/main?sslmode=require&channel_binding=require`

**DIRECT_URL is optional:** If not provided, migrations will use DATABASE_URL (which works if you're using the direct endpoint there). The separate DIRECT_URL is only needed when DATABASE_URL points at the pooled endpoint.

**Prisma 7 configuration:** The API uses Prisma 7, which reads connection URLs from `prisma.config.ts`:

```typescript
datasource: {
  url: process.env.DATABASE_URL ?? '',
  directUrl: process.env.DIRECT_URL ?? process.env.DATABASE_URL ?? '',
}
```

The `directUrl` falls back to `url` if `DIRECT_URL` is not set, so migrations work with either configuration.

## 7. GitHub Repository Secrets

Add these secrets in GitHub: **Settings** → **Secrets and variables** → **Actions** → **New repository secret**:

| Name           | Value                                           | How to Obtain                                      |
|----------------|-------------------------------------------------|---------------------------------------------------|
| `KUBE_CONFIG`  | Contents of `/tmp/rdesk-deploy-kubeconfig.yaml` (step 5) | The kubeconfig with ServiceAccount token          |
| `DATABASE_URL` | Neon Postgres pooled connection URL             | From Neon dashboard: Connection string with `-pooler` host, add `?sslmode=require&channel_binding=require` |
| `DIRECT_URL`   | Neon Postgres direct connection URL (optional)  | Same as DATABASE_URL but without `-pooler` in hostname |
| `GHCR_PAT`     | GitHub Personal Access Token with `read:packages` (optional) | Only if packages are private; create at [github.com/settings/tokens](https://github.com/settings/tokens) |

**Note:** 
- `github.token` (automatic) already has write access to this repository's packages for publishing.
- `DATABASE_URL` and `DIRECT_URL` are created in the cluster from these GitHub secrets during bootstrap (step 6).
- `GHCR_PAT` is only needed if you want CI to refresh the in-cluster pull secret for private packages.

## 8. GHCR Pull Secret (if packages are private)

If `ghcr.io/nearpane/rdesk-api` and `rdesk-web` are private packages, create a pull secret:

```bash
# Create a GitHub Personal Access Token (classic) with `read:packages` scope at:
# https://github.com/settings/tokens
# Save it as GHCR_PAT environment variable, then:

kubectl create secret docker-registry ghcr \
  --docker-server=ghcr.io \
  --docker-username=<your-github-username> \
  --docker-password="$GHCR_PAT" \
  --namespace=rdesk

unset GHCR_PAT
```

**OR** use a repository secret and have CI refresh it (see the CD workflow).

## 8. GitHub Repository Secrets

Add these secrets in GitHub: **Settings** → **Secrets and variables** → **Actions** → **New repository secret**:

| Name           | Value                                           | How to Obtain                                      |
|----------------|-------------------------------------------------|---------------------------------------------------|
| `KUBE_CONFIG`  | Contents of `/tmp/rdesk-kubeconfig.yaml` (step 5) | The kubeconfig with ServiceAccount token          |
| `GHCR_PAT`     | GitHub Personal Access Token with `read:packages` (optional) | Only if packages are private; create at [github.com/settings/tokens](https://github.com/settings/tokens) |

**Note:** `github.token` (automatic) already has write access to this repository's packages, so the CD job uses it for publishing. `GHCR_PAT` is only needed if you want CI to refresh the in-cluster pull secret for private packages.

## 9. Initial Deployment (Manual)

Before CI takes over, manually deploy once to verify everything works:

```bash
# Ensure you're using the correct context
kubectl config use-context <your-doks-context>

# Apply the staging overlay with current images
cd deploy/k8s/overlays/staging

kubectl kustomize edit set image \
  rdesk-api=ghcr.io/nearpane/rdesk-api:latest \
  rdesk-web=ghcr.io/nearpane/rdesk-web:latest

kubectl apply -k .

# Wait for rollout
kubectl -n rdesk rollout status deployment/api --timeout=300s
kubectl -n rdesk rollout status deployment/web --timeout=300s
kubectl -n rdesk rollout status deployment/turn --timeout=300s

# Check health
curl -f https://rdesk.askbeam.app/healthz

# Verify database connection
kubectl -n rdesk logs deployment/api -c api | grep -i "database\|migration"
```

## 10. Verify CI/CD

**Staging deploys from PRs, not from main.** Open a pull request and watch the `deploy-staging` job in GitHub Actions. It should:

1. Run after `compose` tests pass (and `publish-pr` completes)
2. Publish SHA-tagged images to GHCR (`:<sha>` and `:pr-<number>`)
3. Apply the staging overlay with SHA-pinned images
4. Wait for rollout
5. Run health checks against `https://rdesk.askbeam.app`

**Main branch behavior:** Pushing to `main` publishes `:latest` images but does NOT deploy to staging. The `deploy-production` job is disabled until a production cluster exists

## Adding Production Later

To add a production overlay:

1. **Create the overlay:**
   ```bash
   cp -r deploy/k8s/overlays/staging deploy/k8s/overlays/production
   cd deploy/k8s/overlays/production
   ```

2. **Update the overlay:**
   - Change host in `kustomization.yaml` (e.g. `rdesk-prod.askbeam.app`)
   - Adjust resources if production cluster is larger
   - Update namespace if using a different one
   - Update comments to reference "production"

3. **Set up production cluster:**
   - Run bootstrap script on production cluster
   - Create production database secret with production Neon URL
   - Set up firewall rules, DNS, and certificates

4. **Add GitHub secrets** (production-specific):
   - `KUBE_CONFIG_PROD`: Production cluster kubeconfig
   - `DATABASE_URL_PROD`: Production Neon database URL
   - `DIRECT_URL_PROD`: Production Neon direct URL (optional)

5. **Enable production deploy job** in `.github/workflows/docker.yml`:
   - Find the `deploy-production` job (currently `if: false`)
   - Remove `if: false` to enable it
   - Update to use `KUBE_CONFIG_PROD`, `DATABASE_URL_PROD`, etc.
   - Apply `deploy/k8s/overlays/production`
   - Decide trigger: `push` to `main`, manual workflow_dispatch, or PR-based with environment protection
   - Optionally add manual approval via GitHub Environment protection rules

6. **Configure GitHub Environment:**
   - Go to Settings → Environments → New environment → `production`
   - Add required reviewers for manual approval before deployment
   - Set deployment branch rules (e.g. only `main`)

## Node IP Changes

If the node is recycled and gets a new public IP:

1. **Update Cloudflare DNS:** Change `turn.askbeam.app` A record to the new IP
2. **Update TURN_URLS:** Edit `deploy/k8s/overlays/prod/kustomization.yaml`, find the `TURN_URLS` literal, and replace the IP
3. **Redeploy:** Push the change to `main`, or run `kubectl apply -k deploy/k8s/overlays/prod` manually
4. **Re-label node:** If a new node was added, label it with `rdesk/turn=true` and ensure firewall rules apply

## Troubleshooting

```bash
# Check pod status
kubectl -n rdesk get pods

# Check logs
kubectl -n rdesk logs deployment/api -c api
kubectl -n rdesk logs deployment/web
kubectl -n rdesk logs deployment/turn

# Check ingress and certificate
kubectl -n rdesk get ingress
kubectl -n rdesk describe ingress rdesk
kubectl -n rdesk get certificate
kubectl -n rdesk describe certificate rdesk-tls

# Check TURN connectivity (from outside the cluster)
# This should respond with a "401 Unauthorized" (expected without credentials)
curl -v telnet://201.79.120.215:3478

# Verify database connection
kubectl -n rdesk logs deployment/api -c api | grep -i "database\|migration\|prisma"

# Check database secret
kubectl -n rdesk get secret rdesk-db-secret -o jsonpath='{.data.DATABASE_URL}' | base64 -d | head -c 50; echo "..."
```

## Backup and Recovery

**Database backup:**

Neon provides automatic backups and point-in-time recovery. See the Neon dashboard for backup settings and restore options.

**Manual backup via pg_dump:**

```bash
# Install a pod with psql client
kubectl run -it --rm psql --image=postgres:17-alpine --restart=Never -- sh

# Inside the pod:
DATABASE_URL="<your-neon-direct-url>"
pg_dump "$DATABASE_URL" > /tmp/rdesk-backup-$(date +%Y%m%d).sql
```

**Restore:**

```bash
# From the same psql pod:
psql "$DATABASE_URL" < /tmp/rdesk-backup-20261126.sql
```
