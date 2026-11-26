# rdesk on Kubernetes

Deploy rdesk (API + web app) on Kubernetes with Traefik ingress.

## Quick Start (Development/Testing)

For local testing on [kind](https://kind.sigs.k8s.io/) or any Kubernetes cluster:

```bash
# Create secrets
cp secrets.env.example secrets.env
# Edit secrets.env: generate DB_PASSWORD and TURN_SECRET with openssl rand -hex 24/32

# Edit config.properties and ingress.yaml (set your domain)

# Apply
kubectl apply -k deploy/k8s

# Wait for rollout
kubectl -n rdesk rollout status statefulset/postgres --timeout=300s
kubectl -n rdesk rollout status deployment/api --timeout=300s
kubectl -n rdesk rollout status deployment/web --timeout=300s
```

## Staging on DigitalOcean Kubernetes

The staging overlay at `overlays/staging/` is designed for the DOKS cluster `nearpane` (SGP1) with:

- **Host:** `rdesk.askbeam.app`
- **TLS:** cert-manager with Let's Encrypt
- **Database:** External Neon Postgres (aws ap-southeast-1, pooled endpoint)
- **TURN:** Enabled on `hostNetwork` (node labeled `rdesk/turn=true`)
- **CD:** Automated deployment on every push to `main` via GitHub Actions

### Setup

See **[BOOTSTRAP.md](./BOOTSTRAP.md)** for complete setup instructions:

1. Node label for TURN
2. DigitalOcean firewall rules (3478 tcp/udp, 49152-65535 udp)
3. Cloudflare DNS records (rdesk.askbeam.app, turn.askbeam.app)
4. ServiceAccount + kubeconfig for CI
5. Application secrets in the cluster
6. Database secret (Neon Postgres connection URLs)
7. GitHub repository secrets (KUBE_CONFIG, DATABASE_URL, DIRECT_URL, optionally GHCR_PAT)
8. GHCR pull secret (if packages are private)
9. Initial manual deployment
10. Verify CI/CD

After bootstrap, every push to `main` deploys automatically.

## What Runs

- **API** (`apps/server/Dockerfile`): Accounts, dashboard, signaling WebSockets, agent updates. One replica (signaling state is in-process).
- **Web** (`apps/web/Dockerfile`): Static frontend from nginx. Can scale horizontally (production: 1 replica on small node).
- **Database**: External Neon Postgres (production) or in-cluster PostgreSQL (dev/testing). Production uses `DATABASE_URL` from a Kubernetes Secret.
- **TURN** (optional): coturn relay for viewers behind restrictive NATs. Runs on `hostNetwork` with node selector `rdesk/turn=true`.

## Ingress Routing

One domain, all paths behind Traefik:

- `/api`, `/ws`, `/updates`, `/download`, `/healthz` → API service
- Everything else → Web service

HTTPS via cert-manager (annotation `cert-manager.io/cluster-issuer`) or Traefik's own ACME resolver.

## Images

CI publishes images to GHCR on every push to `main`:

- `ghcr.io/nearpane/rdesk-api:latest` and `:$SHA`
- `ghcr.io/nearpane/rdesk-web:latest` and `:$SHA`

The base `kustomization.yaml` pulls `:latest`. The production overlay pins to the commit SHA.

If the repository is private, create a pull secret named `ghcr` (see BOOTSTRAP.md).

## Configuration

- **secrets.env**: `TURN_SECRET`, `GITHUB_TOKEN` (never committed; see `secrets.env.example`)
- **config.properties**: `SIGNUP`, `TRUST_PROXY`, `STUN_URLS`, `TURN_URLS`, `UPDATES_REPO`, `CA_URL`
- **Database** (production): `DATABASE_URL` and optional `DIRECT_URL` from Kubernetes Secret `rdesk-db-secret`

## Overlays

- **Base** (`deploy/k8s/`): Generic setup with `:latest` images, in-cluster PostgreSQL, and local secrets
- **Staging** (`overlays/staging/`): DOKS-specific with SHA-pinned images, cert-manager TLS, external Neon Postgres, TURN enabled
- **Production** (future): Copy staging overlay and customize for production cluster (see BOOTSTRAP.md)

## Troubleshooting

```bash
# Pod status
kubectl -n rdesk get pods

# Logs
kubectl -n rdesk logs deployment/api -c api
kubectl -n rdesk logs deployment/web

# Ingress and certificate
kubectl -n rdesk describe ingress rdesk
kubectl -n rdesk get certificate

# Database access
kubectl -n rdesk exec -it postgres-0 -- psql -U rdesk
```

## CI/CD

`.github/workflows/docker.yml` runs on every push to `main`:

1. **compose** and **kubernetes** jobs: Build images, test on compose and kind
2. **publish** job: Push images to GHCR as `:latest` and `:$SHA`
3. **deploy** job: Apply staging overlay with SHA-pinned images, wait for rollout, run health checks (GitHub Environment: `staging`)

Secrets required:
- `KUBE_CONFIG`: ServiceAccount kubeconfig for the cluster (see BOOTSTRAP.md)
- `DATABASE_URL`: Neon Postgres pooled connection URL (created in cluster from GitHub secret)
- `DIRECT_URL`: Neon Postgres direct connection URL for migrations (optional)
- `GHCR_PAT` (optional): For refreshing the GHCR pull secret if packages are private
