# Tabdoor

Low-latency remote desktop for your own computers and servers, in the browser.
Install an agent on the machine, open it from the dashboard or with a link, and
get the desktop over WebRTC. The machine needs **no open ports**: the agent only
connects outward.

> Status: early, and in daily use. The agent runs on Linux (X11) and Windows;
> macOS (Apple silicon) and Android are first versions. Wayland isn't supported
> yet. There are no numbered releases so far, only a rolling `nightly` build.

What it does: accounts, teams and invite links; several people on one desktop,
one in control at a time; sound, clipboard and file transfer; GPU encoding;
agents that update themselves. You can run all of it on your own server.

```
browser ──WebRTC (UDP, DTLS-SRTP)── direct or via TURN ──► agent on your server
   │                                                          │ X11: ximagesrc → H.264 → webrtcbin
   └──── WSS ────► signal server ◄──── WSS (outbound) ────────┘      XTEST input, RandR resize
                  (routes setup messages; never sees the key)
```

## Layout

| Path | What |
|---|---|
| `agent/` | Rust agent: GStreamer pipeline, WebRTC, clipboard, file transfer; OS-specific parts in `agent/src/platform/` |
| `apps/server/` | NestJS service: signaling for agents and browsers, accounts and dashboard API, TURN credentials, serves the web app; PostgreSQL via Prisma |
| `apps/web/` | React web app (Vite, Tailwind, shadcn/ui): login, dashboard, the remote-desktop page (`src/remote/`: WebRTC, input, cursor, files as plain TS) |
| `packages/protocol/` | The end-to-end auth handshake, shared by the web app and the server tests; `test-vector.txt` and `pass-vector.json` (from `scripts/pass-vector.mjs`) are checked by every agent's tests |
| `android/` | Android app that shares the phone's screen (Kotlin, libwebrtc, accessibility-service input) |
| `deploy/agent/` | End-user side: agent installer, systemd units, headless Xorg config |
| `deploy/server/` | Hosted-service side: server installer, Caddy, coturn, PostgreSQL, service unit + env template |
| `deploy/turn/` | A TURN relay on its own server, for viewers in another region |
| `scripts/dev.sh` | Whole stack locally in one command |
| `bench/` | Latency tools: `netem.sh` link simulator, `clock.html` glass-to-glass clock |

## Security model

- Each agent has a public **device id** and a 32-byte **secret key**.
- The connect link is `https://<host>/c/<deviceId>#k=<key>`. Browsers never send
  the `#fragment` to servers, so the signaling server never learns the key, and
  the client strips it from the address bar after reading it.
- Browser and agent authenticate **each other** with HMAC-SHA256 challenges, and
  the SDP offer/answer (which carry the DTLS fingerprints) are MACed. A
  compromised signaling server can drop connections but can't impersonate either
  side or intercept media. Spec: [`packages/protocol`](packages/protocol/src/index.ts), mirrored
  in [`agent/src/auth.rs`](agent/src/auth.rs).
- After 5 failed auths in 10 minutes the agent refuses new attempts for 5 minutes.
- `tabdoor-agent reset-key` invalidates every old link (the device id stays).
- A device id belongs to the first agent that registers it: agents also hold a
  separate **registration secret**, and the server keeps its SHA-256 (in the
  database), so nobody who learns a device id can
  register in its place and knock the real agent offline. Claims unused for
  180 days are released.

## Environments

Development and production never share configuration:

| | Development | Production (hosted service) |
|---|---|---|
| Where | Developer machine, localhost only | Dedicated server with its own domain |
| Signal server | `127.0.0.1:8080`, no TLS, no TURN | systemd `rdesk-signal`, behind Caddy (TLS) + coturn |
| Settings | Built-in defaults | `/etc/rdesk/signal.env`, generated on the server |
| Agent build | `cargo build` (debug) | `RDESK_PROD_SIGNAL_URL=wss://<domain> cargo build --release` |
| Agent profile | `dev` → `~/.config/tabdoor/dev.json` | `prod` → `~/.config/tabdoor/prod.json` |

Debug builds default to the `dev` profile and release builds to `prod`
(override with `--profile` or `RDESK_PROFILE`). Each profile has its own device
id, key and service URL. A release build without `RDESK_PROD_SIGNAL_URL`
refuses to `init` instead of guessing. Real `*.env` files and `deploy/local/`
are git-ignored; commit only templates with `example.com` placeholders.

## Develop locally

Requirements: Rust (rustup), Node 20+, PostgreSQL, GStreamer, and for the virtual desktop Xvfb + XFCE:

```bash
sudo apt install build-essential pkg-config libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev \
  libgstreamer-plugins-bad1.0-dev gstreamer1.0-plugins-{base,good,bad,ugly} gstreamer1.0-x \
  gstreamer1.0-nice x11-xserver-utils xvfb xfce4 postgresql
sudo -u postgres createuser -s "$USER" && createdb rdesk_dev && createdb rdesk_test
```

```bash
export DATABASE_URL=postgresql:///rdesk_dev
scripts/dev.sh      # signal server + virtual desktop on :20 + dev agent; prints the link
```

Open the printed `http://127.0.0.1:8080/...` link (localhost counts as a secure
origin, so no TLS is needed). Ctrl+C stops everything the script started.
`PORT`, `DISPLAY_NUM`, `SIZE` and `PROFILE` run a second stack side by side.

To test browser-driven resizing, use a resizable X server instead of Xvfb.
Xorg with the dummy driver runs as a normal user when started directly
(not through the setuid wrapper):

```bash
/usr/lib/xorg/Xorg :23 -config "$PWD/deploy/agent/xorg-dummy.conf" -logfile /tmp/xorg23.log -noreset -nolisten tcp &
RESIZE=1 DISPLAY_NUM=23 scripts/dev.sh
```

The service and web app are a pnpm workspace (`pnpm install`, `pnpm -r build`).
For working on the web app, `pnpm dev:web` runs Vite with hot reload and proxies
`/api` and `/ws` to the service on :8080.

Tests: `TEST_DATABASE_URL=postgresql:///rdesk_test pnpm --filter @rdesk/server test`
(it wipes that database), `pnpm --filter @rdesk/web test` (type check) and
`cargo test` in `agent/`.

Agent options (`tabdoor-agent run --help`): `--display`, `--encoder auto|software|openh264|x264|va|nvenc`,
`--fps` (default 30), `--bitrate-kbps` (default 4000), `--fast-fps` / `--fast-bitrate-kbps`
(on a LAN, default 60 / 20000), `--no-resize`. Dashboard settings override these.
`--transport str0m` tries the transport being built to replace GStreamer's `webrtcbin`
(the default); the dashboard can choose it per desktop.

## Deploy the hosted service

By default the web app is the plain open-source build: `/` opens the login
page, and there is no landing page, blog, pricing or legal text (the help
center, `/help/`, is in every build). A service
that sells plans builds it with `RDESK_OPERATOR_NAME`, `RDESK_OPERATOR_EMAIL`
and `RDESK_OPERATOR_COUNTRY` set (build arguments of `apps/web/Dockerfile`),
which adds the landing page, the pricing page, the blog and the terms, privacy and
refund pages, and runs the server with `PLAN_LIMITS=on`.

On a dedicated server (not a developer machine), with DNS records for the
domain **and** `turn.<domain>` pointing at it:

```bash
sudo deploy/server/install-server.sh --domain rdesk.example.com
```

Needs Node.js 22+. This builds the service and web app (pnpm, in
`/opt/rdesk/build`), installs them to `/opt/rdesk/server` and `/opt/rdesk/web`
(systemd `rdesk-signal`, user `rdesk`), sets up PostgreSQL (database and role
`rdesk` with a generated password) and applies the Prisma migrations, Caddy for
TLS, and coturn for TURN, and generates the secrets into `/etc/rdesk/signal.env`.
Re-run it to update; secrets are kept.
Open ports 80, 443, 3478 tcp/udp, 5349 tcp and 49152–65535/udp.

Viewers get TURN over UDP and TCP on 3478, and over TLS on 443 for networks
that let nothing else through (VPNs such as Cloudflare WARP mangle UDP; strict
firewalls only pass TLS on 443). nginx owns port 443 and routes by hostname
without decrypting: `turn.<domain>` goes to coturn, everything else to Caddy
(on 8443, with the PROXY protocol so the client address survives). Caddy also
keeps the TURN hostname's certificate, which `rdesk-turn-cert` copies to coturn daily.
The viewer's connection menu (the coloured dot in the toolbar, "More" on phones)
can force the relay, as can `?relay=1` on a connect link (before the `#`), or rule
it out ("Direct only": neither side is given a relay); the
stats overlay shows whether media goes direct or via the relay, and over which
protocol. On the automatic route, a direct path that loses 6% or more for 15
seconds is swapped for the relay, which stays only if it loses clearly fewer
packets (40% fewer, and at most 150 ms more delay); otherwise the viewer goes
back to direct and doesn't try again on that page.

#### Relays in more than one region

For viewers far from the service (mainland China to a server in Europe, say),
the lossy stretch is usually the long-haul one. A relay close to them puts
that stretch on the relay's connection instead (Hong Kong or Tokyo hosts with
good mainland routes, such as CN2 GIA, work well). Put a relay on its own small
server with the service's `TURN_SECRET`:

```bash
sudo TURN_SECRET=<the service's TURN_SECRET> deploy/turn/install-turn.sh --domain turn-hk.rdesk.example.com
```

and add the relay it prints to `TURN_RELAYS`, under a name people recognise
(`Singapore=turn:…,turn:…;Hong Kong=turn:…`). Each person picks a relay in
their account (Account → Relay), or leaves it at *Nearest*: the browser then
measures every relay (the time to get a relay address) while connecting, and
uses the nearest; the names of one relay (say `rdesk.example.com` for UDP and
`turn.rdesk.example.com` for TLS) are grouped by the address they lead to.
Remote machines get the same relays as the browser, and check the certificate
of a `turns:` relay as they do the service's (public CAs, plus the one given
with `--ca-file`). `TURN_URLS`, the older
setting without names, still works: each host in it is a relay named after it.

Relays can also announce themselves, so adding or removing one needs no change
to the service: set `RELAY_TOKEN`, and have each relay send a heartbeat every
~30 seconds,

```bash
curl -fsS -H "Authorization: Bearer $RELAY_TOKEN" -H 'content-type: application/json' \
  --data '{"id":"ap-tokyo-1","name":"Tokyo","region":"ap-tokyo","urls":["turn:203.0.113.7:3478?transport=udp","turn:203.0.113.7:3478?transport=tcp"]}' \
  https://rdesk.example.com/api/relays/heartbeat
```

and `{"id":"ap-tokyo-1","leaving":true}` when it shuts down. A relay is offered
until `RELAY_TTL` seconds (90) after its last heartbeat; one with the id of a
relay in `TURN_RELAYS` is ignored.

**Server on a private network** (DNS pointing at a LAN address): Let's Encrypt
can't reach it, so install with `--lan`. Caddy then issues the certificates from
its own CA (12-hour certificates, renewed automatically; coturn's copy is
refreshed hourly), and TURN may relay to private addresses. Everything that
connects must trust that CA, whose root certificate is served over plain HTTP:

```bash
sudo deploy/server/install-server.sh --domain rdesk.example.com --lan
curl -o rdesk-ca.crt http://rdesk.example.com/rdesk-ca.crt   # compare the SHA-256 the installer printed
```

- Browser machine: add it to the system trust store (macOS: `sudo security
  add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain
  rdesk-ca.crt`; Chrome uses the system store), then restart the browser.
- Agents: `install.sh --ca-file rdesk-ca.crt`, or `tabdoor-agent --profile prod
  trust-ca rdesk-ca.crt` and restart. The agent keeps it in its config and trusts
  it next to the public CAs.

Then build the agent that end users install:

```bash
cd agent && RDESK_PROD_SIGNAL_URL=wss://rdesk.example.com cargo build --release
```

### With Docker

Another way to run the hosted service, with Docker Compose:
- PostgreSQL;
- the **API** (`apps/server/Dockerfile`: accounts, signaling, updates);
- the **web app** (`apps/web/Dockerfile`: static files served by nginx);
- Caddy in front for HTTPS. It sends `/api`, `/ws`, `/updates`, `/download`
  and `/healthz` to the API and everything else to the web app
  (`deploy/docker/routes.caddy`). Both stay on one domain, so the session
  cookie and same-origin checks need no changes.

```bash
cd deploy/docker
cp .env.example .env        # set DOMAIN and DB_PASSWORD (and the TURN/updates lines if used)
docker compose up -d --build
docker compose --profile turn --profile updates up -d --build   # plus TURN and agent updates
```

- **Ports:** 80 and 443, plus 3478 tcp/udp and 49152–65535/udp for TURN.
- **Migrations:** the image applies database migrations every time it starts.
- **Data:** kept in the `db`, `updates` and `caddy-data` volumes.
- **Updating:** `git pull`, then `docker compose up -d --build` again.
- **Private network** (DNS points at a LAN address, so Let's Encrypt can't
  reach it): in `.env`, set `CADDYFILE=Caddyfile.lan` and
  `CA_URL=http://caddy:8099/`, and use the `turn-lan` profile instead of
  `turn`, so TURN may relay to LAN addresses. Caddy then issues certificates
  from its own CA:
  - Browsers need to trust that CA; its certificate is at
    `http://<domain>/rdesk-ca.crt`.
  - Agents get it from the dashboard's install command.

The two images can also be run separately, for example on a container
platform. Build both from the repository root (the pnpm workspace):

```bash
docker build -f apps/server/Dockerfile -t rdesk-api .
docker build -f apps/web/Dockerfile -t rdesk-web .
```

- **`rdesk-api`:** needs only `DATABASE_URL`, applies migrations on start,
  and serves plain HTTP on 8080.
- **`rdesk-web`:** serves the app with nginx on 8080. The app's own
  paths get `app.html`, and unknown ones the same page with a 404 status;
  hashed assets are cached for good.
- **In front:** a proxy that routes like `routes.caddy` and terminates TLS,
  with `TRUST_PROXY` on the API set to that proxy's address range
  (`uniquelocal` for a private network).
- **TURN over TLS on 443** is only part of the `install-server.sh` setup.

### On Kubernetes (Traefik)

`deploy/k8s` is a kustomize folder:
- **`api`:** one replica, since signaling keeps who is online in
  memory. It has a sidecar that fetches agent updates. An update starts the
  new one before stopping the old, and CI pulls the new image before it
  changes anything (`deploy-images.sh`). Sessions already connected run peer
  to peer: they carry on while the API restarts or is down, and only new
  connections wait for it.
- **`web`:** two replicas.
- **`postgres`:** a StatefulSet.
- **An Ingress for Traefik:** API paths go to `api`, everything else to
  `web`, on one domain.
- **`turn.yaml`:** optional. A DaemonSet: coturn on the host network of every
  node labelled `rdesk/turn=true`, because TURN needs a large UDP port range
  that a Service can't expose. List each of those nodes in `TURN_RELAYS`.
  Replacing the earlier single-relay Deployment: delete it first
  (`kubectl -n rdesk delete deployment turn`), or both bind port 3478.

```bash
cd deploy/k8s
cp secrets.env.example secrets.env     # DB_PASSWORD, TURN_SECRET, GITHUB_TOKEN
# your domain in ingress.yaml; settings in config.properties
kubectl apply -k .
```

- **Images:** CI publishes `ghcr.io/<owner>/rdesk-api` and `rdesk-web`
  (`:latest` and `:<commit>`) on every push to `main`. While those
  packages are private on GitHub, the cluster needs a pull secret:
  - `kubectl -n rdesk create secret docker-registry ghcr
    --docker-server=ghcr.io --docker-username=<user>
    --docker-password=<token with read:packages>`;
  - the pods already refer to a secret named `ghcr`. Or push the images to
    your own registry and set it under `images:` in `kustomization.yaml`.
- **HTTPS:** cert-manager (the annotation in `ingress.yaml`, certificate in
  the `rdesk-tls` Secret), or Traefik's own ACME resolver.
- **Deploying from CI** (optional): after publishing, CI can point the
  cluster at the new images. Once, with `kubectl` on your cluster:
  ```bash
  deploy/k8s/deploy-access.sh   # a deploy-only account and its kubeconfig
  gh secret set KUBE_CONFIG < rdesk-deploy.kubeconfig && rm rdesk-deploy.kubeconfig
  ```
  The account can only change and watch Deployments in `rdesk`. A push then
  updates whatever changed (the API only when its sources did, since restarting
  it drops sessions) and undoes a rollout that doesn't come up. A build older
  than what runs is skipped; to go back, revert the commit. Manifest changes
  still need `kubectl apply -k`, which puts the images back to `:latest`.
  The cluster's API must be reachable from GitHub; delete the `deployer-token`
  Secret to revoke.
- **Database:** a managed one works too. Drop `postgres.yaml` and set
  `DATABASE_URL` in `api.yaml`.
- **Client addresses:** the API trusts forwarded headers from private
  addresses (`TRUST_PROXY=uniquelocal`, where the ingress pods are). For real
  client addresses, Traefik's Service needs `externalTrafficPolicy: Local` (or
  the PROXY protocol from your load balancer).
- **Tested:** CI deploys this folder on a kind cluster behind Traefik and
  checks it end to end, with the same checks as the Compose setup
  (`.github/scripts/check-deploy.sh`).

## Accounts and the dashboard

The server has accounts (email + password) and a dashboard at `/`: each user
sees their desktops with live status (online / in use / last seen, hostname,
OS, resolution, agent version), connects with one click, and changes
settings (frame rate and bitrate caps, LAN caps, resizing, clipboard, file
transfer) that the agent applies without a restart (video settings from the
next connection). Data lives in PostgreSQL (`DATABASE_URL`;
`install-server.sh` sets up a local one). `SIGNUP=closed` stops new sign-ups.

**Workspaces and teams.** Desktops belong to a workspace: everyone has a
personal one, and can create teams (the switcher at the top of the
dashboard). Roles: *owner* (everything, including deleting the team and
changing owners), *admin* (members except owners; adding, configuring, moving
and removing desktops), *member* (see and connect to the team's desktops).
People join through an invite link the dashboard creates for an email address
(valid 7 days, once, only for the account with that email; you pass the link
on. Where the server sends mail, the account must have confirmed that address
first). A team keeps at least one owner.
Deleting a team takes its desktops out of the account; their connect links keep
working.

Adding a desktop: **Add desktop** shows an install command with a one-time
token (valid an hour); `tabdoor-agent install --token …` (or `tabdoor-agent
enroll <token>` on an existing install) joins the desktop to the account.

Who can connect is chosen per desktop, on that machine:

- `tabdoor-agent access account` (default once in an account): members of the
  workspace connect from the dashboard. The server signs a short-lived pass
  (Ed25519; the agent pinned the server's key when it joined) carrying a fresh
  session key, and the handshake runs with that key (`apps/server/src/signaling/passes.ts`). The
  server can therefore let people in, like most hosted remote-desktop services.
- `tabdoor-agent access link-only`: only the connect link's key works; the
  dashboard still shows the status but can't connect, and neither can anyone
  who controls the server. Only changeable on the machine itself.

The connect link works in both modes, and desktops in no account work exactly
as before (link only).

**The dashboard**:
- **Overview:** online, in-use and offline counts; search by name, host,
  address or tag; filters; tags; and a grid view with a small screen preview
  per desktop. Previews are off by default. With "Screen preview" on in a
  desktop's settings, the agent sends a 320-pixel PNG every minute while
  nobody is connected.
- **Desktop page** (`/desktops/<id>`):
  - *Overview:* OS, CPU, memory, disk, uptime, local and public addresses,
    and who is signed in, reported by the agent.
  - *Sessions:* who is connected now, with **Disconnect** for admins, and
    the history: who (account, connect link or share link), from which
    browser and address, when and how long.
  - *Sharing:* share links.
  - *Actions:* send a message to the person at the desktop, lock the
    screen, restart the agent, or restart the computer (Windows only; the
    Linux agent runs without those rights). The agent reports which of these
    it can do.
- **Share links** (`/s/<token>`): let someone without an account view one
  desktop for 1 hour to 7 days. Only for desktops that accept passes; revoking
  a link ends its sessions at once.
- **Activity** (`/activity/<workspace>`): everything changed in a workspace
  (desktops added, renamed, moved, set up or removed; members; share links;
  actions). It and the session history are kept for 180 days.
- **Account** (`/account`): signed-in browsers (sign out one or all others),
  change password (signs out the others), change email, delete the account.
  Deleting is refused while you are the last owner of a team others are in.
  Also the personal workspace's plan and usage.

**Email.** With `SMTP_URL` (`smtp://user:password@host:587` or `smtps://…:465`),
`MAIL_FROM` and `PUBLIC_URL` (the address links point to) set, the server
sends mail in the language each person uses the app in (English, Chinese or
Russian; `apps/server/src/mail/templates.ts`). It emails a confirmation link after sign-up and email changes (the old address is
told about the change), and "Can't log in?" offers a password reset link
(valid an hour, single use; it signs out every browser). Links carry their
token after `#`, like connect links. Without `SMTP_URL`, emails are only
written to the log, password reset by email is off, and nothing waits for a
confirmed address.

**Plans and the relay.** Your own server has no limits. A service that sells
plans sets `PLAN_LIMITS=on`, which holds each workspace to its plan
(`apps/server/src/plans/plans.ts`):

| | Desktops | People per team | Share links per desktop | Relay |
|---|---|---|---|---|
| free | 2 | 3 | 3 | no |
| pro | 10 | 5 | 20 | 20 GB/month |
| team | 50 | 50 | 50 | 100 GB/month |

The limits are checked when adding, enrolling and moving desktops, inviting
people (pending invites count) and creating share links; the API answers 402
with a message the dashboard shows. The team page and the account page show
the plan and usage.

There is no billing yet. Until `PLANS_FREE_UNTIL` (a day, UTC, that day
included; `2027-03-31` unless set, empty for no offer) the owner of a
workspace can pick any plan there for nothing. Those plans end with that day:
the workspace is on `free` again and keeps what it has. Moving the date moves
it for everyone. With `SMTP_URL` set, owners get an email 14 and 3 days
before. The public pages have the date in `apps/web/src/lib/offer.ts`. An
operator can also set a plan, which then stays, where the service runs:

```bash
node dist/cli.js plans
node dist/cli.js workspaces someone@example.com
node dist/cli.js set-plan someone@example.com pro      # their personal workspace
node dist/cli.js set-plan <workspace-id> team
# on Kubernetes: kubectl -n rdesk exec deploy/api -c api -- node dist/cli.js …
```

`RELAY_POLICY` decides who gets TURN credentials: `all` (every session; the
default), `plan` (only workspaces that have relay switched on and, with
`PLAN_LIMITS=on`, whose plan includes it and that haven't used up the month's
allowance; desktops in no workspace never do), or `off` (direct connections only). Browsers report how
media flows (direct or relay) and how many bytes went over it every 10
seconds; relay bytes count against the workspace's month (UTC), and each
session's path shows in the desktop's history. The count trusts the browser,
so it is an allowance, not billing-grade metering.


## Single-file agent (Linux)

```bash
RDESK_PROD_SIGNAL_URL=wss://rdesk.example.com packaging/linux/build-bundle.sh
# -> dist/tabdoor-agent-linux-x86_64 (~20 MB)
```

One file that runs without GStreamer installed: a small launcher
(`packaging/linux/launcher`, libc only) with the release agent, the 13
GStreamer plugins it uses and their ~70 libraries appended as a .tar.gz. On
first run it unpacks to `~/.cache/tabdoor/runtime/<build id>/` (~47 MB, ~0.3 s),
then runs the agent with library and plugin paths pointing only there; later
starts reuse it, and runtimes of other builds unused for a week are removed.
System tools the agent starts (xrandr, cvt) get the normal environment back.
The build fails if any element the pipeline or webrtcbin creates is missing.

glibc isn't bundled, so the file runs on systems with the build machine's glibc
or newer. CI (`.github/workflows/linux.yml`) builds it on Debian 12, so it
runs on glibc 2.36+ (Debian 12+, Ubuntu 23.04+, Fedora 37+, RHEL/Alma/Rocky
10), checks it with `tabdoor-agent check` on clean Debian, Ubuntu and Fedora
images without GStreamer, and uploads it as the workflow artifact
`tabdoor-agent-linux-x86_64`. Ubuntu 22.04 (glibc 2.35) would need a build on
an older base with GStreamer 1.22+ from source. Resizing still needs `xrandr`
and `cvt` on the machine (install.sh installs them).

`tabdoor-agent check` loads GStreamer and reports any element the stream needs
that is missing, on any install (bundle, apt GStreamer, Windows package).

## Install the agent (end user's machine)

The easy way: **Add desktop** in the dashboard shows one command per OS that
does everything:
- downloads the agent from your Tabdoor server
  (`/download/linux-x86_64` or `/download/windows-x86_64`, the same files
  agents update from);
- checks the file's SHA-256, which the dashboard got over HTTPS;
- installs it with a one-time token.

On a server with its own CA, the command also writes that CA's certificate
for the agent, and downloads over plain HTTP, which the SHA-256 check keeps
safe. The server must offer agent builds for this to work:
`install-server.sh --updates-from`, or the Docker `updates` profile.

Without an account: `curl -fsSL https://<your domain>/install.sh | sudo bash`
(the home page's command; `apps/server/src/updates/install-script.ts`) does the
same without a token and prints the connect link. Options go after `bash -s --`,
such as `--user alice` or `--token …`. A machine without a screen gets the
virtual desktop too, unless you add `--no-desktop`.

By hand: every successful build of `main` is published to the **nightly** release
(GitHub Releases, tag `nightly`). The agent installs itself, so one file is
all a machine needs:

```bash
gh release download nightly -R Nearpane/nearpane -p tabdoor-agent-linux-x86_64   # or the release page
chmod +x tabdoor-agent-linux-x86_64
sudo ./tabdoor-agent-linux-x86_64 install --desktop
```

It installs the service for the user who ran sudo (or `--user alice`), creates
the device id and key, and prints the connect link. `--desktop` adds a
headless Xorg (dummy driver, resizable) + XFCE; leave it off to share an
existing X session. Add `--signal wss://…` if the build has no service URL
built in (repository variable `RDESK_PROD_SIGNAL_URL` unset), and `--ca-file
rdesk-ca.crt` for a server installed with `--lan`. The agent runs with the
`prod` profile.

On Windows: unzip `tabdoor-agent-windows-x86_64.zip` and run
`tabdoor-agent.exe install` (same `--signal` / `--ca-file`) in an Administrator
PowerShell; see "Windows agent".

The installer the agent runs is `deploy/agent/install.sh` (built in), which
also works on its own with `--binary`: a single-file build, or a plain
`cargo build --release` binary, in which case GStreamer comes from apt.

### Is it working?

```bash
tabdoor-agent status
```

```
● Tabdoor agent: Online, being viewed
  Viewer     Alice, for 12 min
  Service    https://rdesk.example.com
  Account    Acme (its members can connect from the dashboard)
  Desktop id …
  Version    0.1.0
  At startup starts by itself

  Link       tabdoor-agent link   (prints it; keep it secret)
  Restart    sudo systemctl restart tabdoor-agent@alice
  Logs       journalctl -u tabdoor-agent@alice -e
  Uninstall  sudo tabdoor-agent uninstall
```

The first line is one of: online, connecting, offline (with the reason),
paused from the tray icon, starting, failing, stopped, or not installed. Run it
as the user the agent is installed for, or with `sudo` (`--user` if there are
several). `--json` is for scripts, and the exit code is 0 only when the agent
is online. It never prints the connect link, so the output is safe to paste
into an issue once you've checked the names in it. On Windows and macOS the
agent isn't on the PATH:

- Windows: `& "$env:ProgramFiles\tabdoor\tabdoor-agent.exe" status`
- macOS: `"$HOME/Library/Application Support/tabdoor/agent/tabdoor-agent" status`

An agent installed before this command existed gets it by running the install
command again with a current download; its device id stays.

Before the rename to Tabdoor (2026-12-28) the agent was called `rdesk-agent`,
and its service, folders and packages accordingly. Those installs keep updating
themselves under their old names. Installing again moves one over to the new
names, with its device id, key and account. The Android app has a new package
name (`com.tabdoor.agent`), so it installs next to the old one: set it up as a
new desktop, then uninstall the old app.

### Uninstall

```bash
sudo tabdoor-agent uninstall           # keeps the device id and key
sudo tabdoor-agent uninstall --purge   # deletes them too
```

This stops and removes the service, the program, the tray icon, caches and
downloaded updates. Without `--purge`, installing again brings the same desktop
back with the same links; with it, the old links never work again. On Windows
run the same (path above) in an Administrator PowerShell; on macOS without
`sudo`. Left in place: files you transferred, and the packages `--desktop`
installed (Xorg, XFCE). The desktop stays in the dashboard, offline, until you
remove it there.

## Windows agent

Built on Windows (or by `.github/workflows/windows.yml`, which uploads the zip
as a workflow artifact and takes the service URL from the repository variable
`RDESK_PROD_SIGNAL_URL`):

```powershell
$env:RDESK_PROD_SIGNAL_URL = "wss://rdesk.example.com"
packaging\windows\build-package.ps1
# -> dist\tabdoor-agent-windows-x86_64.zip: tabdoor-agent.exe, GStreamer DLLs + plugins, install.ps1
```

Needs Rust (MSVC), the GStreamer 1.22+ MSVC x86_64 runtime and devel installers
(complete), and pkg-config. On the Windows machine, unzip and run in an
Administrator PowerShell:

```powershell
.\tabdoor-agent.exe install --token rdt_…   # runs install.ps1 next to it; uninstall to remove
```

It installs to `%ProgramFiles%\tabdoor` and registers the **service**
`tabdoor-agent` (starts with Windows). Services can't see any desktop, so the
service runs the agent as SYSTEM inside the console session, on whichever
desktop has the input, and restarts it when that changes: the login and lock
screens, UAC prompts, switching users, and RDP taking the session away (the
console then shows the login screen) are all reachable, and the toolbar's
Ctrl+Alt+Del button sends the real secure attention sequence (the installer
sets the `SoftwareSASGeneration` policy). Each desktop switch reconnects the
browser (a second or two). Settings: `%ProgramData%\tabdoor\prod.json`, readable by
SYSTEM and Administrators only (an earlier per-user install's device id and key
are taken over). Uploads go to the signed-in user's Downloads. Logs:
`%ProgramData%\tabdoor\agent.log` and `service.log`. Windows 10 1703+ / Server 2019+.

## Phones and tablets (Android, iPhone)

The web app works in mobile browsers. It can be added to the home screen as
an app (it has a web app manifest). On a touch screen the remote session
works like a trackpad:
- One finger moves the pointer; a tap clicks.
- Press and hold, then move, to drag.
- Two fingers: drag to scroll, tap to right-click, pinch to zoom the view.
  While zoomed, the view follows the pointer.

**Keys** opens the phone's keyboard with a row of keys phones lack: Esc,
Tab, arrows, Del, Home/End, PgUp/PgDn and F1–F12. Its Ctrl/Alt/Shift/Super
modifiers apply to the next key, so Ctrl then C sends Ctrl+C. Typed text
reaches the remote in any language, Chinese from an IME and emoji included:
current agents type it themselves (`{t:'text'}`). Older agents get it as
key presses (US layout) and a clipboard paste for the rest.

## Android (share a phone's screen)

`android/` is a native app (Kotlin) that makes an Android phone or tablet a
desktop like the others: it speaks the agent protocol (register, status,
challenge/MAC handshake, MACed offer, connect passes, enrollment), captures the
screen with MediaProjection into Google's libwebrtc
(`io.getstream:stream-webrtc-android`, hardware H.264 preferred, VP8 when the
phone has no H.264 encoder) and takes input through an accessibility service.
Viewing it works from any browser, desktop or phone.

**Install (sideload).** `.github/workflows/android.yml` runs the unit tests,
starts the app on an emulator and publishes `tabdoor-agent-android.apk` to the
`nightly` release. Copy it to the phone and open it (allow "Install unknown
apps" for the browser or file manager when asked). Android 8.0+.
Without a signing-key secret (see the workflow) the APK is a debug build with
a throwaway key: uninstall the old one before installing a newer build.
Building locally needs JDK 17, the Android SDK (platform 35) and Gradle 8.10+:
`cd android && gradle testDebugUnitTest assembleDebug`.

**Set up.** Enter the server (`https://rdesk.example.com`, or
`http://10.0.2.2:8080` for a local dev server from the emulator) and,
optionally, a dashboard token (`rdt_…`) to add the phone to an account; Save.
The app creates the device id and key on the phone. "Copy link" / "Send link…"
gives the connect link (`<web>/c/<id>#k=<key>`); "New key" replaces it.

**Permissions.**
- *Screen capture*: asked each time you tap Start sharing (Android lets the
  consent be used only once). Sharing runs as a foreground service with a
  notification and a Stop button; Android's own screen-sharing indicator shows
  too.
- *Remote control* (optional): turn on "Tabdoor remote control" under Settings >
  Accessibility. Without it, viewers can only watch. Android 13+ may first make
  you allow "restricted settings" for sideloaded apps (App info > ⋮).
- *Notifications* (Android 13+): for the sharing notification and dashboard
  messages.

**Input.** A click is a tap; holding is a long press; a drag is a swipe (sent
when the button is released, with any pause before moving kept, so
long-press-and-drag works); the wheel scrolls by swiping. Right click or
Escape = Back, middle click or the Windows/Meta key = Home, Alt+Tab or the
Menu key = Recents, F1 = notifications. Text from the web viewer's phone keyboard (any language, `{t:'text'}`),
keys typed on a US layout and pasted text go into the focused field with
ACTION_SET_TEXT; Backspace,
Delete, Enter, ←/→ and Ctrl+A work too. Dashboard actions: message (a
notification) and lock (Android 9+, with remote control on).

**Limits.** No clipboard sync back to the browser, file transfer, audio,
cursor overlay or screen resize from the browser (the video is the phone's
screen, at most 1920 px on the long side; rotation changes the stream size).
Input is gesture injection, so games and apps that block accessibility input,
and secure screens (lock screen PIN pad, some banking apps, which also show
black in the capture), can't be controlled. No auto-update yet. Android may
stop the service under heavy battery saving; it does not start on boot.

## Agent updates

Agents update themselves from builds CI signed:

- **Signing:** with the `TABDOOR_UPDATE_KEY` repository secret, the linux and
  windows workflows write a manifest next to each build (`linux-x86_64.json`,
  `windows-x86_64.json`: version, build number = commit time, file, size,
  SHA-256) and sign it. They publish both to the `nightly` release. Agents
  accept only manifests signed by a key in `agent/release-keys.txt`, which is
  compiled in. A compromised Tabdoor server can hold updates back but can't push
  code. Make a key pair with
  `tabdoor-agent release-keygen --out <file>` (the public key goes into
  `release-keys.txt`, the private key into the secret; keep a backup of it).
- **Serving:** the server serves `UPDATES_DIR` (default `/opt/rdesk/updates`)
  at `/updates/`. `install-server.sh --updates-from owner/repo` fills it from
  that repository's `nightly` release every 15 minutes (`rdesk-updates-sync`;
  for a private repository, set `GITHUB_TOKEN` in `/etc/rdesk/updates.env`).
- **Agents** check 2 minutes after starting and then every 30–45 minutes, unless
  "Install updates automatically" is off in the desktop's settings.
  "Update now" (dashboard, desktop settings) checks right away. A newer build
  is downloaded, checked and staged:
  - Linux: in `~/.local/share/tabdoor/updates`. Once nobody is connected, the
    agent exits, systemd restarts it, and it hands over to the staged build.
  - Windows: in `%ProgramData%\tabdoor\updates`. The service restarts the agent
    from there and switches itself to it.

  A staged build that keeps failing to start is set aside. Local builds (no
  `RDESK_BUILD`) never update. Re-running the installer replaces any staged
  updates with the installed build.

## Measuring latency

The viewer times every video frame from capture on the remote to its display
here. Once a second the agent says when the frame it last sent was captured,
on the page's clock (matched to the agent's through the data-channel RTT
probes, `"at"` in the pong), and the page dates the other frames from their
RTP timestamps (`requestVideoFrameCallback`; Chromium and Safari). The stats
overlay (ⓘ, or Ctrl+Alt+Shift+S) shows it as
`latency 48 ms (p95 70) = net 30 + decode 12 + display 6`: *net* is capture,
encoding, sending and the network, *decode* the jitter buffer and decoder,
*display* the compositor. It counts only frames that change: move something
on the remote. The clocks are matched assuming the path is as slow one way as
the other, so on an asymmetric path the figure is off by half the difference.
The overlay also shows RTT, fps, bitrate, loss and jitter-buffer delay (and
the sound's bitrate and level).

To compare changes, `bench/latency.mjs` runs a headless Chrome viewer through
a list of network conditions (netem on `lo` when everything runs on this
machine, via sudo) and prints a table:

```bash
node bench/latency.mjs --link "$(RDESK_PROFILE=dev agent/target/debug/tabdoor-agent link)" --animate :20 --out bench/run.json
```

`--animate :20` opens `bench/clock.html` on the remote display so every frame
changes; `--scenarios off,25ms/0%,75ms/1%,75ms/2%/3mbit` (the default) picks
the conditions; `--no-netem` measures the link as it is. Headless Chrome
decodes in software, so *decode* is higher than in a normal browser.

Glass to glass, including the screens, still needs a camera:

1. `sudo bench/netem.sh on eth0 75ms 1%` on both ends (≈150 ms RTT, 2% loss).
2. Open `bench/clock.html` on the remote desktop and locally, side by side.
3. Film both at 240 fps; the clock difference is glass-to-glass latency.
4. Compare against RDP / RustDesk under the same conditions.

**Connection menu.** The dot in the toolbar is green, amber or red for the round
trip and packet loss. The menu also picks the route (automatic, direct only or relay), a smaller
remote screen (75% or 50%, less data on a poor link), what to give up when
bandwidth is short ("Sharper picture": 15 frames a second, each with more of
the bitrate; "Less delay": 60% of the bitrate, so frames wait less), a fixed
frame rate (15, 30 or 60) and the remote machine's
sound: the agent records what the desktop plays (PulseAudio/PipeWire monitor on
Linux, WASAPI loopback on Windows; not yet on macOS) and sends Opus only while a
viewer has sound on. Opus carries in-band FEC sized to the measured loss: each
packet holds a low-rate copy of the one before, so a single lost packet
doesn't cut the sound.

## Known gaps (next steps)

- **Congestion control** is a simple loss/queueing-delay AIMD controller
  (`agent/src/rate.rs`); `--bitrate-kbps` is now the cap. RTT comes from a
  data-channel ping, since browsers' RTCP reports carry none we can use. Under a
  1.5 Mbps cap it settles around 1.0–1.5 Mbps in a sawtooth; Google congestion
  control (gst-plugins-rs `rtpgccbwe`) would track capacity more smoothly.
- **Cursor** is drawn locally from the remote shape (XFixes), so pointer motion has
  no network delay; programmatic pointer warps on the remote aren't mirrored yet.
- **Resize** happens in-session: the agent changes the X screen with xrandr and
  restarts only the capture element, and the browser decodes the size change in
  the stream (~0.1 s on the agent; the client waits 0.6 s for window drags to
  settle). Needs an X server with RandR mode changes, e.g. Xorg + dummy driver;
  Xvfb can't resize, so run it with `--no-resize`.
- **Frame rate and CPU**: frames identical to the previous one are dropped
  once the picture has been still for a second (x264 keeps sharpening a still
  picture until then), with one frame a second to keep the stream alive, so a
  still screen costs almost no CPU or bandwidth. The browser's `freezes`
  counter in the stats overlay counts those pauses too. Over the internet the
  agent streams at `--fps` (30) under `--bitrate-kbps` (4000); once the link
  proves to be a fast local network (RTT under 20 ms, no loss, for 5 s) it
  switches to `--fast-fps` (60) and `--fast-bitrate-kbps` (20000), and back
  if that stops being true; the overlay then shows "(LAN)". There x264 also
  switches to one slice per core (no delay added; over the internet it keeps
  one slice in one thread, as a lost slice of a keyframe would leave a
  garbled area). An internet path whose bitrate sits at the cap for 10 s with
  no loss and no queue gets twice the frame rate and bitrate (within the LAN
  values) until the first congestion, or three intervals with loss or a
  growing queue; the overlay shows "(more)". On Windows,
  colours are converted on the GPU (`d3d11convert` to NV12) when the GPU
  can, so only 12 bits per pixel are copied to system memory.
- **Encoders**: `--encoder auto` (the default) uses the GPU's H.264 encoder
  when one works: NVENC or VA-API (Intel/AMD) on Linux; NVENC, Quick Sync,
  AMD AMF or Media Foundation on Windows; VideoToolbox on macOS. Each is tried
  on a few frames when the agent starts (`tabdoor-agent check` shows the
  result); one that fails then, or later in a session, is dropped and the
  session reconnects with software. The stats overlay names the encoder.
  `--encoder software` keeps to x264. GPU encoders spare the CPU on big
  screens; x264 may still be sharper on still text (not yet compared).
- **Text sharpness**: x264 (the software default) converges to pixel-exact still text within
  ~0.4 s. openh264 (fallback) stays slightly soft on still text at any bitrate.
- **Files**: drop files on the page or use the ⇪ button to upload to
  `~/Downloads` on the remote. Cmd/Ctrl+V of files copied in Finder/Explorer
  pastes them as files on the remote (they're uploaded to
  `~/.cache/tabdoor/paste/`, kept a day, and put on the remote clipboard as
  `text/uri-list` + `x-special/gnome-copied-files`, so file managers paste
  them). Copying files on the remote offers them for download in the browser;
  only files the remote clipboard offers can be fetched. Transfers use their own
  data channel, so they don't hold up input. Folders aren't supported yet;
  downloads are assembled in browser memory, so very large ones (GBs) may fail.
- **Clipboard** syncs text and images both ways. Images travel as
  PNG in chunks over the data channel (up to 10 MB); the agent reads remote
  images only when the clipboard owner changes (XFixes), and text wins when a
  copy offers both. Pasting uses the browser's
  `paste` event, so Cmd/Ctrl+V needs no permission prompt; on a Mac, Command is
  sent as Ctrl so Cmd+C/V/X/Z work as expected (force with localStorage
  `rdesk.macKeys` = `1`/`0`; a side effect is that Mac users can't send the
  Super key). Browser-reserved shortcuts like Cmd+W/Q/T only reach the remote in
  fullscreen (keyboard lock, Chromium only). Clipboard polling can time out on
  some X servers (e.g. xrdp sessions).
- **Platforms**: the OS-specific parts (capture, input, cursor, resize,
  clipboard change events, files on the clipboard, config/cache folders) sit
  behind `platform::Desktop` in `agent/src/platform/`; everything else is
  shared. Backends: Linux/X11, Windows and macOS (first phase, below).
  Wayland (PipeWire + libei) would be a second Linux backend. To type-check
  for macOS on Linux: `CC_aarch64_apple_darwin=$PWD/../scripts/fakecc
  AR_aarch64_apple_darwin=ar PKG_CONFIG_ALLOW_CROSS=1 cargo check --target
  aarch64-apple-darwin` in `agent/` (`scripts/fakecc` stands in for a C
  compiler, since checking never links). The same with
  `CC_x86_64_pc_windows_gnu`/`AR_x86_64_pc_windows_gnu` and `--target
  x86_64-pc-windows-gnu` checks the Windows code.
- **macOS** (`agent/src/platform/macos/`), first phase, Apple silicon:
  - *How it works:*
    - captures the main display with `avfvideosrc`, with the pointer drawn
      into the video (no cursor shapes yet);
    - injects input with CGEvent, posted in points (Retina scaling),
      double-clicks included;
    - watches the clipboard through `NSPasteboard`'s change count;
    - actions: message (a dialog) and lock (Ctrl+Cmd+Q).
  - *Setup:* the agent uses Homebrew's GStreamer (`brew install gstreamer
    libnice-gstreamer`),
    and CI publishes `tabdoor-agent-macos-arm64` to the nightly release.
    `tabdoor-agent install` (no sudo) copies it to
    `~/Library/Application Support/tabdoor/agent` and adds a LaunchAgent
    (`com.tabdoor.agent`).
  - *Permissions:* the first start asks for Screen Recording and
    Accessibility. `tabdoor-agent check` shows whether they are granted.
    Restart the agent after granting:
    `launchctl kickstart -k gui/$UID/com.tabdoor.agent`.
  - *Not yet:* a package with GStreamer inside, code signing (without a
    Developer ID, macOS may ask for the permissions again after each update;
    auto-update is off on macOS for now), cursor shapes, resizing, files on
    the clipboard, the login window, Intel Macs.
- **Windows** (`agent/src/platform/windows/`): Desktop Duplication capture of
  the primary monitor (`d3d11screencapturesrc`), `SendInput` with scan codes,
  cursor shapes polled from `GetCursorInfo` (monochrome "invert" pixels, e.g. the
  I-beam, drawn black with a white outline), clipboard changes from the
  sequence number, files on the clipboard as `CF_HDROP` (arboard). Resizing picks
  the largest display mode the driver offers that fits the browser window (VMs
  offer many, physical monitors few); it isn't saved, so signing out restores
  the configured resolution. The secure desktop (UAC, lock and login screens,
  Ctrl+Alt+Del) is reached through the service (see "Windows agent"); whether
  Desktop Duplication captures the Winlogon desktop on every GPU/driver is
  still to be confirmed on real machines. Not covered yet: multiple monitors.
  Built and tested on Windows by CI; the service mode is not yet tried on a
  real machine.
- X errors inside GStreamer's Xlib-based capture are logged instead of
  exiting the agent (Xlib's default), so a hiccup while capture restarts on a
  resize can't end every session.
- The production deploy (nginx 443 sharing, TURN over TLS) is written but not yet
  run on a real server; TURN over TCP is tested locally.
- Crate versions are pinned to known APIs (gstreamer 0.23, hmac 0.12, …); bump later.

## License

Tabdoor is free software under the GNU Affero General Public License, version 3
or (at your option) any later version: see [LICENSE](LICENSE). If you run a
modified version as a service for others, you must offer them its source.

Contributions are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Contributors
sign the [CLA](CLA.md) once. Report security problems privately, as
[SECURITY.md](SECURITY.md) describes.

The virtual display driver bundled with the Windows agent has its own license,
in [`packaging/windows/vdd/LICENSE.txt`](packaging/windows/vdd/LICENSE.txt).
