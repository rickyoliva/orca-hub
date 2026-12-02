# Orca Hub

A self-hosted, password + WebAuthn passkey gated launcher that puts every one of your [Orca](https://onorca.dev) Web hosts behind a single HTTPS domain — plus an optional built-in HTTP/WebSocket subpath proxy so one domain can serve every host.

Orca Web pairs with a runtime using fragment-only `#pairing=...` links (one per browser, per host), and each host normally needs its own port or domain. Orca Hub solves both: one sign-in (password **or** passkey), pairing codes kept strictly server-side, and one-click launch cards for each host.

```mermaid
flowchart LR
  B["Browser<br/>(phone, laptop, anywhere)"] -->|HTTPS| CF["Cloudflare / DNS"]
  CF --> NG["Hub host<br/>nginx or Caddy (TLS)"]
  NG --> HUB["orca-hub :6769<br/>auth + dashboard + proxy"]
  HUB -->|"http://127.0.0.1:6768"| L["Local Orca runtime"]
  HUB -->|"Tailscale"| M["Remote Orca runtime<br/>100.64.0.2:6768"]
  HUB -->|"Tailscale"| P["Mobile Orca runtime<br/>100.64.0.3:6768"]
```

The browser only ever talks to your public domain. The hub makes the Tailscale hop for you, so **connecting devices do not need Tailscale** — only the hub host and the runtime hosts do.

---

## Features

- **Password + WebAuthn passkeys** (`@simplewebauthn/server` + `@simplewebauthn/browser`)
  - `scrypt` password hashing (`N=32768, r=8, p=1`, random salt) + `timingSafeEqual`.
  - First-run bootstrap gated by a one-time token in `data/bootstrap-token.txt` (`0600`), or set the password over SSH with `npm run set-password`.
  - Passkey registration/sign-in, custom labels, created/last-used timestamps, revocation.
  - Dynamic Relying Party: defaults to `localhost` for local dev, configure `RP_ID` / `RP_ORIGIN` for your production domain.
  - Opaque server-side sessions (`0600`, hashed tokens on disk), `HttpOnly; SameSite=Lax` cookies, CSRF tokens + `Origin` checks, per-IP rate limiting, revoke-other-sessions.
- **Zero-leak unauthenticated surface** — public HTML/JS/CSS and `/api/auth/status` contain no host names, URLs, IPs, or pairing codes; every host/passkey/session API returns `401` before login.
- **Fragment-only `#pairing=` launch** — accepts `orca://pair?code=...`, URLs with `#pairing=`/`?pairing=`, or raw base64; always launches as `<targetUrl>#pairing=<encoded>` with a guaranteed trailing slash so Orca Web's relative `./assets/...` bundles resolve under `/<slug>/`.
- **Two-way `config/hosts.json` sync (`0600`)** — dashboard edits write atomically; external edits over SSH are picked up on the next request; malformed JSON falls back to the last valid config with a warning banner.
- **Built-in subpath reverse proxy (HTTP + WebSocket)** — any host with an `upstream` is proxied under `/<slug>/*` with a `/<slug>` → `/<slug>/` 308 redirect and full WebSocket upgrade support.

---

## Requirements

- **Node.js >= 20.11** (tested on Node 24).
- **Orca on each host**, serving Web on port `6768` (`orca serve`, the desktop app's remote server, or a server-only install).
- **Optional Tailscale** between the hub and any remote Orca hosts.
- **A domain + TLS** (nginx/Caddy on the hub, or a Cloudflare Tunnel/proxy). WebAuthn requires HTTPS or `localhost`.

---

## Quick start (local)

```bash
git clone https://github.com/rickyoliva/orca-hub.git
cd orca-hub
npm install
npm run set-password
PORT=6769 npm start
```

Open `http://localhost:6769` — passkeys work on `localhost` without HTTPS.

> Keep port `6768` free for `orca serve`; the hub defaults to `6769`.

Alternative first run: start without `set-password` and paste the generated one-time token from `data/bootstrap-token.txt` into the web setup screen. The file is deleted once initialization completes.

---

## Configuration

Copy `.env.example` to `.env`, or set the variables in your systemd unit:

| Variable | Default | Description |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Bind address |
| `PORT` | `6769` | Listen port |
| `RP_NAME` | `Orca Hub` | WebAuthn Relying Party display name |
| `RP_ID` | `localhost` | Production: your domain, e.g. `hub.example.com` |
| `RP_ORIGIN` | `http://localhost:6769` | Production: `https://hub.example.com` (comma-separated allowed origins) |
| `ALLOW_LOCALHOST_RP` | `true` | Allow `localhost` RP for local testing |
| `TRUST_PROXY` | `true` | Trust `X-Forwarded-Proto`/`-For`/`-Host` from loopback/Tailscale peers |
| `SESSION_TTL_DAYS` | `30` | Session lifetime |
| `PROXY_REQUIRE_AUTH` | `false` | Require a hub session for proxied `/<slug>/*` (leave `false` so native Orca clients still work) |

---

## `config/hosts.json`

Created automatically on first start (`0600`). Minimum per-host fields:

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
      "pairingCode": "",
      "icon": "server",
      "accent": "#38bdf8",
      "enabled": true,
      "requireAuth": false
    },
    {
      "id": "remote",
      "name": "Remote",
      "slug": "remote",
      "url": "/remote/",
      "description": "Remote Orca runtime via Tailscale (100.64.0.2)",
      "upstream": "http://100.64.0.2:6768",
      "pairingCode": "",
      "icon": "laptop",
      "accent": "#a78bfa",
      "enabled": true,
      "requireAuth": false
    }
  ]
}
```

Leave `upstream` empty to let an edge proxy (Caddy/Nginx) handle `/<slug>/*` instead.

### Minting pairing codes

On **each Orca host**, point the offer at its public subpath:

```bash
# On the hub's local runtime
orca pair --address wss://hub.example.com/local

# On a remote host
orca pair --address wss://hub.example.com/remote
```

Paste the resulting `orca://pair?code=...` into that host's card in the dashboard (or the extracted token into `pairingCode`).

**Rotation:** an unused offer is reused until `orca pair --rotate`; restarting a runtime does not invalidate an existing link, and already-paired clients keep access. Store codes server-side only — never commit `config/hosts.json`.

---

## Replicate the workflow (production)

1. **Install the hub** on an always-on Linux host that can reach every Orca runtime (directly or over Tailscale):

   ```bash
   sudo mkdir -p /opt/orca-hub
   sudo git clone https://github.com/rickyoliva/orca-hub.git /opt/orca-hub
   cd /opt/orca-hub && npm install --omit=dev
   ```

2. **Point DNS** for `hub.example.com` at that host (Cloudflare proxied or direct `A`/`AAAA`).

3. **Set WebAuthn env** in the service (`RP_ID=hub.example.com`, `RP_ORIGIN=https://hub.example.com`).

4. **Add hosts** in the dashboard — one card per Orca runtime, each with its own slug and upstream.

5. **Mint pairing codes** on each runtime (above) and paste them into the cards. Tokens never reach the browser until you sign in.

6. **TLS + reverse proxy** in front of the hub. Example systemd unit:

   ```ini
   [Unit]
   Description=Orca Hub
   After=network.target

   [Service]
   User=orcaserve
   WorkingDirectory=/opt/orca-hub
   Environment=HOST=0.0.0.0
   Environment=PORT=6769
   Environment=RP_ID=hub.example.com
   Environment=RP_ORIGIN=https://hub.example.com
   ExecStart=/usr/bin/node src/server.js
   Restart=on-failure

   [Install]
   WantedBy=multi-user.target
   ```

   Example nginx vhost:

   ```nginx
   server {
       listen 443 ssl;
       server_name hub.example.com;
       # ssl_certificate ... ; ssl_certificate_key ... ;

       location / {
           proxy_pass http://127.0.0.1:6769;
           proxy_http_version 1.1;
           proxy_set_header Host $host;
           proxy_set_header X-Forwarded-Proto $scheme;
           proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
           proxy_set_header Upgrade $http_upgrade;
           proxy_set_header Connection "upgrade";
       }
   }
   ```

   The `Upgrade`/`Connection` lines are required — Orca Web connects over WebSockets.

7. **First sign-in:** open `https://hub.example.com`, use the bootstrap token or `npm run set-password`, then register a passkey.

8. **Verify:** unauthenticated `/api/hosts` returns `401`; each `/<slug>/` loads Orca Web and completes a `101 Switching Protocols` upgrade.

### Optional: edge-routed subpaths

Instead of the hub's proxy, Caddy can route subpaths directly (`handle_path` keeps WebSocket upgrades):

```caddy
hub.example.com {
    handle_path /local/* {
        reverse_proxy 127.0.0.1:6768
    }
    handle_path /remote/* {
        reverse_proxy 100.64.0.2:6768
    }
    handle {
        reverse_proxy 127.0.0.1:6769
    }
}
```

Leave those hosts' `upstream` empty so the hub doesn't double-proxy.

---

## Security notes

- `config/hosts.json`, `data/`, `.env`, and TLS keys are gitignored; generated files are `0600`.
- Pairing codes never appear in unauthenticated responses or HTTP logs (fragment-only links).
- Don't publish port `6768` directly — pair browsers through the hub or a private network.
- Rotate a pairing code if it was ever exposed: `orca pair --rotate` on that host, then update the card.

---

## Testing

```bash
npm test
```

Covers pairing normalization and launch URLs, the unauthenticated wall and zero-leak responses, bootstrap/password/rate-limit/CSRF/session flows, full cryptographic WebAuthn registration and login, two-way `hosts.json` sync, and subpath HTTP/WebSocket proxying (live-runtime checks are skipped when nothing is listening on `127.0.0.1:6768`).

---

## License

MIT — see [LICENSE](LICENSE).
