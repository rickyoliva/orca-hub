> [!NOTE]
> This repository, its code, and its documentation were generated and developed with the assistance of AI agents.

<div align="center">

<img src="public/favicon.svg" width="64" height="64" alt="Orca Hub icon" />

# Orca Hub

*Self-hosted WebAuthn launcher, per-device pairing manager, and subpath reverse proxy for [Orca](https://onorca.dev) Web hosts*

![Node.js >=20.11](https://img.shields.io/badge/Node.js-%3E%3D20.11-3c873a?style=flat-square&logo=node.js&logoColor=white)
![WebAuthn Passkeys](https://img.shields.io/badge/Auth-Password%20%2B%20Passkeys-38bdf8?style=flat-square)
![License: MIT](https://img.shields.io/badge/License-MIT-blue?style=flat-square)

[Overview](#overview) • [Features](#features) • [Quick Start](#quick-start) • [Configuration](#configuration) • [Deployment](#deployment) • [Testing](#testing)

</div>

## Overview

Orca Hub places your entire fleet of Orca Web runtimes behind a single HTTPS domain with one password or passkey sign-in, eliminating manual pairing code copy-pasting across browsers and devices.

```mermaid
flowchart LR
  B["Browser<br/>(phone, laptop, anywhere)"] -->|HTTPS / WSS| RP["Reverse Proxy<br/>(nginx or Caddy TLS)"]
  RP --> HUB["orca-hub :6769<br/>auth + dashboard + proxy"]
  HUB -->|"http://127.0.0.1:6768"| L["Local Orca runtime"]
  HUB -->|"Tailscale"| M["Remote Orca runtime<br/>100.64.0.2:6768"]
  HUB -->|"Tailscale"| P["Mobile Orca runtime<br/>100.64.0.3:6768"]
```

Connecting browsers only talk to your public domain. Because Orca Hub proxies traffic to your private or Tailscale network, client devices do not need Tailscale installed—only the hub host and your Orca runtimes do.

## Features

- **Password + WebAuthn passkeys** — Powered by `@simplewebauthn/server` and a locally bundled `@simplewebauthn/browser` (no external CDN calls). Passwords use `scrypt` (`N=32768, r=8, p=1`, random salt) with constant-time verification; passkeys support custom labels, usage timestamps, revocation, and passwordless sign-in.
- **Per-device tracking & on-demand pairing** — Identifies each browser via a persistent `HttpOnly` cookie (`orca_hub_device`) tracked in `data/devices.json`. New devices automatically receive a freshly minted pairing code on first launch, while already-paired devices open directly without minting extra codes.
- **Fragment-only `#pairing=` launches** — Normalizes `orca://pair?code=...`, full URLs, `#pairing=` fragments, or raw tokens and always launches as `<targetUrl>#pairing=<encoded>` with a guaranteed trailing slash before `#` so Orca Web's relative `./assets/...` paths resolve under `/<slug>/`.
- **Two-way `config/hosts.json` sync** — Dashboard edits, host creation, deletion, and reordering write atomically (`0600`). External edits made over SSH reload automatically on the next request without restarting; malformed JSON retains the last valid state in memory and surfaces a warning banner.
- **Built-in HTTP & WebSocket subpath proxy** — Any enabled host with an `upstream` is reverse-proxied under `/<slug>/*` with automatic `/<slug>` → `/<slug>/` `308` redirects, root-relative `Location` header rewriting, full WebSocket `Upgrade` proxying, and optional global or per-host auth gating.
- **Zero-leak unauthenticated surface** — Static assets and `GET /api/auth/status` expose no host names, URLs, Tailscale IPs, or pairing codes. All `/api/hosts*`, `/api/passkeys*`, `/api/sessions*`, and `/api/devices` endpoints return `401` before sign-in, backed by CSRF tokens, `Origin` validation, per-IP rate limiting, and strict CSP headers.

### How Per-Device Pairing Works

When you launch a host from the dashboard (`POST /api/hosts/:id/launch` or keyboard shortcuts `1`–`9`), Orca Hub selects the safest path for the current browser:

1. **Already paired on this device** — Opens `/<slug>/` directly without minting or injecting a code, updating `lastLaunchedAt`.
2. **First launch on a new device (or clicking Re-pair)** — If the host has `orcaEnvironment` set or targets a loopback `upstream` (`127.0.0.1`, `localhost`, `::1`), Orca Hub runs `orca pair [--environment <env>] [--address wss://<origin>/<slug>] [--rotate] --json` on demand, launches with `#pairing=<token>`, and records the device as paired.
3. **Remote host without auto-minting** — Uses a manually configured single-use `pairingCode` if not yet consumed by another device (tracked by SHA-256 hash), or prompts to configure an environment, paste a fresh code, or launch directly.

> [!IMPORTANT]
> Pairing tokens are always delivered in the URL fragment (`#pairing=...`), never in query strings, so secrets are never sent in HTTP requests or written to reverse-proxy access logs. Orca Web strips the hash immediately after pairing.

> [!TIP]
> If you clear browser storage or revoke a client in Orca, click **Re-pair** on that host card to force a fresh pairing code (`orca pair --rotate` for auto-minted hosts).

## Quick Start

### Prerequisites

- **Node.js `>= 20.11.0`**
- **Orca** running on each target host (serving Web on port `6768`, e.g., `orca serve`)
- **Optional Tailscale** between the hub host and remote Orca runtimes
- **Domain + HTTPS** for production WebAuthn (local testing works over `http://localhost`)

### Run Locally

```bash
git clone https://github.com/rickyoliva/orca-hub.git
cd orca-hub
npm install
npm run set-password
npm start
```

Open `http://localhost:6769` in your browser. Passkeys work on `localhost` without HTTPS when `ALLOW_LOCALHOST_RP=true` (the default).

> [!WARNING]
> Keep port `6768` free for `orca serve`. Orca Hub defaults to `127.0.0.1:6769`.

Alternatively, start `npm start` without running `npm run set-password` first. Orca Hub generates a one-time setup token at `data/bootstrap-token.txt` (`0600`) that you can paste into the web UI to set your master password (min 10 characters). The token file is automatically deleted once setup completes.

## Configuration

Copy `.env.example` to `.env` or pass environment variables via your service manager:

| Variable | Default | Description |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Bind address |
| `PORT` | `6769` | Listen port |
| `RP_NAME` | `Orca Hub` | WebAuthn Relying Party display name |
| `RP_ID` | `localhost` | Production domain for WebAuthn (e.g., `hub.example.com`) |
| `RP_ORIGIN` | `http://localhost:6769` | Allowed WebAuthn origin(s), comma-separated (e.g., `https://hub.example.com`) |
| `ALLOW_LOCALHOST_RP` | `true` | Allow `localhost` WebAuthn RP during local development |
| `TRUST_PROXY` | `true` | Trust `X-Forwarded-Proto`, `X-Forwarded-For`, and `X-Forwarded-Host` from loopback, RFC1918, and Tailscale (`100.64.0.0/10`) peers |
| `FORCE_SECURE_COOKIE` | `false` | Always set the `Secure` attribute on session and device cookies |
| `SESSION_TTL_DAYS` | `30` | Server-side session lifetime in days |
| `DEVICE_COOKIE_MAX_AGE_DAYS` | `365` | Lifetime of the `orca_hub_device` cookie in days |
| `PROXY_REQUIRE_AUTH` | `false` | Require an active hub session on all proxied `/<slug>/*` requests (leave `false` so native Orca clients work) |
| `DATA_DIR` | `./data` | Directory for auth, session, device, and bootstrap state |
| `CONFIG_DIR` | `./config` | Directory containing `hosts.json` |
| `ORCA_BIN` | *(auto-detected)* | Explicit path to the `orca` CLI binary for on-demand pairing code minting |
| `ORCA_PAIR_TIMEOUT_MS` | `20000` | Timeout in milliseconds for `orca pair` invocations |

### `config/hosts.json`

Created automatically on first start (`0600`) if missing. See [`config/hosts.example.json`](config/hosts.example.json) for a starter template:

```json
{
  "version": 1,
  "hosts": [
    {
      "id": "local",
      "name": "Local",
      "slug": "local",
      "url": "/local/",
      "description": "Local Orca runtime (127.0.0.1)",
      "upstream": "http://127.0.0.1:6768",
      "orcaEnvironment": "local",
      "pairingCode": "",
      "icon": "server",
      "accent": "#38bdf8",
      "enabled": true,
      "requireAuth": false
    },
    {
      "id": "mac",
      "name": "Mac",
      "slug": "mac",
      "url": "/mac/",
      "description": "Remote Orca runtime via Tailscale (100.64.0.2)",
      "upstream": "http://100.64.0.2:6768",
      "orcaEnvironment": "",
      "pairingCode": "",
      "icon": "laptop",
      "accent": "#a78bfa",
      "enabled": true,
      "requireAuth": false
    }
  ]
}
```

- **`upstream`**: Set to `http://<host>:6768` to proxy `/<slug>/*` through Orca Hub, or leave empty if an edge proxy (such as Caddy `handle_path`) routes the subpath directly.
- **`orcaEnvironment`**: Set to `"local"` or a named Orca environment to enable on-demand pairing code minting via `orca pair`. Loopback upstreams (`127.0.0.1`, `localhost`, `::1`) auto-mint even when `orcaEnvironment` is empty.
- **`pairingCode`**: Optional static fallback token (accepts raw tokens or `orca://pair?code=...`) for hosts without auto-minting. To mint one manually on a remote host, run `orca pair --address wss://hub.example.com/<slug>` and paste it into the host card.
- **`icon` / `accent`**: Card appearance (`server`, `laptop`, `smartphone`, `terminal`, `cpu`, `globe`, `cloud`, `box`; hex color `#rrggbb`).
- **`enabled` / `requireAuth`**: Toggle proxy routing and optional per-host hub-session gating.

## Deployment

1. Install on an always-on host that can reach every Orca runtime (directly or over Tailscale):

   ```bash
   sudo mkdir -p /opt/orca-hub
   sudo git clone https://github.com/rickyoliva/orca-hub.git /opt/orca-hub
   cd /opt/orca-hub && npm install --omit=dev
   ```

2. Point DNS for your domain (e.g., `hub.example.com`) at the host and terminate TLS in front of port `6769`.
3. Configure `RP_ID=hub.example.com` and `RP_ORIGIN=https://hub.example.com` (set `ORCA_BIN` if the service user's `PATH` does not include `orca`).
4. Sign in at `https://hub.example.com`, complete setup via `npm run set-password` or `data/bootstrap-token.txt`, register a passkey, and add your hosts.

### `systemd` Service

Create `/etc/systemd/system/orca-hub.service`:

```ini
[Unit]
Description=Orca Hub
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=orcaserve
WorkingDirectory=/opt/orca-hub
Environment=HOST=127.0.0.1
Environment=PORT=6769
Environment=RP_ID=hub.example.com
Environment=RP_ORIGIN=https://hub.example.com
Environment=ALLOW_LOCALHOST_RP=false
ExecStart=/usr/bin/node src/server.js
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
```

Enable and start the service:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now orca-hub
```

### Reverse Proxy

<details open>
<summary><strong>nginx</strong></summary>

```nginx
server {
    listen 443 ssl;
    server_name hub.example.com;
    # ssl_certificate ...;
    # ssl_certificate_key ...;

    location / {
        proxy_pass http://127.0.0.1:6769;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
    }
}
```

`Upgrade` and `Connection` headers are required for Orca Web WebSocket connections.

</details>

<details>
<summary><strong>Caddy (hub-proxied or edge-routed subpaths)</strong></summary>

Forward everything to Orca Hub (hub handles subpath proxying):

```caddy
hub.example.com {
    reverse_proxy 127.0.0.1:6769
}
```

Or route subpaths directly at the edge with `handle_path` (leave `upstream` empty for those hosts in `config/hosts.json` to avoid double-proxying):

```caddy
hub.example.com {
    handle_path /local/* {
        reverse_proxy 127.0.0.1:6768
    }
    handle_path /mac/* {
        reverse_proxy 100.64.0.2:6768
    }
    handle {
        reverse_proxy 127.0.0.1:6769
    }
}
```

</details>

### State Files & Health Checks

All runtime state is gitignored and written atomically with `0600` permissions (parent directories `0700`):

| Path | Purpose |
| --- | --- |
| `config/hosts.json` | Host cards, subpath proxy upstreams, `orcaEnvironment`, and optional fallback pairing codes |
| `data/auth.json` | Master `scrypt` password hash and registered WebAuthn passkey public keys |
| `data/sessions.json` | Active sessions (SHA-256 hashed tokens + CSRF tokens) |
| `data/devices.json` | Per-browser `orca_hub_device` UUIDs and paired-host records |
| `data/bootstrap-token.txt` | Temporary one-time first-run setup token (deleted automatically after initialization) |

- **Health check:** `GET /healthz` returns `200 {"ok":true}`.
- **Auth status:** `GET /api/auth/status` returns unauthenticated initialization/passkey metadata without leaking host data.

> [!CAUTION]
> Never expose Orca port `6768` directly to the public internet, and never commit `config/hosts.json`, `data/`, or `.env`. If a pairing code is ever exposed, rotate it immediately via **Re-pair** or `orca pair --rotate`.

## Testing

```bash
npm test
```

Runs Node's built-in test runner across `test/*.test.js`, covering pairing input normalization, unauthenticated zero-leak checks, bootstrap/password/CSRF/rate-limit/session flows, cryptographic WebAuthn registration and login, per-device tracking and on-demand minting, two-way `config/hosts.json` sync, and HTTP/WebSocket subpath proxying.
