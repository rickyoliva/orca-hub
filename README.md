# Orca Hub

Bespoke password + WebAuthn passkey authenticated launcher and optional subpath reverse proxy for `https://ai.oliva.au`.

Orca Hub gates access to your Orca Web hosts (`Plex`, `Mac`, `S23U`, and any additional hosts) behind a dark-first control-plane UI, syncs host modules two-way with `config/hosts.json`, and launches every host using fragment-only `#pairing=<code>` URLs (never `?pairing=` query strings) with automatic trailing-slash subpath safety.

---

## Features

- **Password + WebAuthn Passkeys (`@simplewebauthn/server` + `@simplewebauthn/browser`)**
  - Password hashing with `node:crypto` `scrypt` (`N=32768, r=8, p=1`, random salt) + `timingSafeEqual`.
  - Safe first-run bootstrap gated by a random one-time token in `data/bootstrap-token.txt` (`0600`), or via CLI (`npm run set-password`).
  - Passwordless passkey sign-in on the login screen + passkey management (register with custom labels like *"MacBook Touch ID"* / *"S23 Ultra"*, view created/last-used timestamps, revoke).
  - Dynamic Relying Party: defaults to `RP_ID=ai.oliva.au` / `RP_ORIGIN=https://ai.oliva.au`, and automatically allows `localhost` when accessed via `http://localhost:<port>` (`ALLOW_LOCALHOST_RP=true`).
  - Server-side opaque sessions (`data/sessions.json`, `0600`, SHA-256 hashed tokens on disk), `HttpOnly; SameSite=Lax` cookies (`Secure` auto-enabled on HTTPS / `X-Forwarded-Proto: https`), CSRF tokens + `Origin` checks, per-IP rate limiting, and *Revoke other sessions*.
- **Zero-Leak Unauthenticated Surface**
  - Unauthenticated HTML, JS, CSS, and `/api/auth/status` contain zero host names, host URLs, Tailscale IPs, or pairing codes.
  - All `/api/hosts*`, `/api/passkeys*`, and `/api/sessions*` routes return `401` when unauthenticated.
- **Fragment-Only `#pairing=` Launch**
  - Accepts `orca://pair?code=...`, full URLs with `#pairing=` or `?pairing=`, or raw base64/base64url tokens in the dashboard form and normalizes them cleanly.
  - Always launches as `<targetUrl>#pairing=<encoded>` with a guaranteed trailing slash before `#` (e.g. `https://ai.oliva.au/plex/#pairing=...`) so Orca Web's relative `./assets/...` bundles resolve under `/plex/` and Orca Web's `hr()` strips the hash immediately after pairing.
  - Existing pairing codes are masked in the UI (`••••••••xxxx`) with explicit on-demand reveal.
- **Two-Way `config/hosts.json` Sync (`0600`)**
  - **Dashboard → Disk:** Validated atomic writes (`tmp` + `fsync` + `rename`, `0600`).
  - **Disk → Dashboard:** External edits via SSH reload automatically on the next request without restarting; malformed JSON keeps the last valid config in memory and displays a clear warning banner.
- **Built-In Subpath Reverse Proxy (HTTP + WebSocket)**
  - Any host with `"upstream"` configured (e.g. `plex` → `http://127.0.0.1:6768`) is automatically proxied under `/<slug>/*` (with `/<slug>` → `/<slug>/` 308 redirect and full WebSocket `Upgrade` support), matching Caddy's `handle_path` behavior.

---

## Quick Start (Local Testing)

Requires **Node.js >= 20.11** (tested on Node `v24.19.0`).

```bash
cd /home/ubuntu/orca-hub
npm install
npm run set-password
PORT=6769 npm start
```

Open `http://localhost:6769` in your browser (using `localhost` enables WebAuthn passkeys locally without HTTPS).

> **Note:** Do **not** bind Orca Hub to port `6768` while `orca-serve.service` is listening on `0.0.0.0:6768`. The default Orca Hub port is `6769`.

### First-Run Bootstrap Alternative (Web UI)

If you start `npm start` without running `npm run set-password` first, Orca Hub generates a one-time setup token at `data/bootstrap-token.txt` (`0600`):

```bash
cat /home/ubuntu/orca-hub/data/bootstrap-token.txt
```

Paste that token into the web setup screen to set your master password. The token file is automatically deleted once initialization completes.

---

## Configuration

Copy `.env.example` to `.env` (optional) or set environment variables in systemd:

| Variable | Default | Description |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Bind address |
| `PORT` | `6769` | Listen port (keep `6768` free for `orca-serve.service`) |
| `RP_NAME` | `Orca Hub` | WebAuthn Relying Party display name |
| `RP_ID` | `ai.oliva.au` | Production WebAuthn Relying Party ID |
| `RP_ORIGIN` | `https://ai.oliva.au` | Allowed WebAuthn origin(s), comma-separated |
| `ALLOW_LOCALHOST_RP` | `true` | Allow `localhost` RP when accessed locally (`false` in strict prod if desired) |
| `TRUST_PROXY` | `true` | Trust `X-Forwarded-Proto` / `X-Forwarded-For` / `X-Forwarded-Host` from loopback proxies |
| `SESSION_TTL_DAYS` | `30` | Session lifetime in days |
| `PROXY_REQUIRE_AUTH` | `false` | Set `true` to require an `orca-hub` session cookie on all proxied `/<slug>/*` requests |

---

## `config/hosts.json` Schema

Created automatically on first start (`0600` permissions) if absent. See `config/hosts.example.json` for a reference copy:

```json
{
  "version": 1,
  "hosts": [
    {
      "id": "plex",
      "name": "Plex",
      "slug": "plex",
      "url": "/plex/",
      "description": "Primary Linux host (100.87.123.126)",
      "upstream": "http://127.0.0.1:6768",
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
      "description": "MacBook Air via Tailscale (100.98.63.83)",
      "upstream": "",
      "pairingCode": "",
      "icon": "laptop",
      "accent": "#a78bfa",
      "enabled": true,
      "requireAuth": false
    },
    {
      "id": "s23u",
      "name": "S23U",
      "slug": "s23u",
      "url": "/s23u/",
      "description": "Galaxy S23 Ultra via Tailscale (100.109.117.10)",
      "upstream": "",
      "pairingCode": "",
      "icon": "smartphone",
      "accent": "#34d399",
      "enabled": true,
      "requireAuth": false
    }
  ]
}
```

### Generating Subpath Pairing Codes for Each Orca Host

To generate a pairing link whose WebSocket endpoint targets the HTTPS subpath on `ai.oliva.au`:

```bash
# On Plex (this host):
orca pair --address wss://ai.oliva.au/plex

# On Mac (100.98.63.83):
orca pair --address wss://ai.oliva.au/mac

# On S23U (100.109.117.10):
orca pair --address wss://ai.oliva.au/s23u
```

Paste the resulting `orca://pair?code=...` link directly into the **Edit** modal for that host in Orca Hub (or put the extracted token into `pairingCode` in `config/hosts.json`).

---

## Production Operations & Final External Cutover

Orca Hub is deployed as a systemd service on `plex` (`100.87.123.126`):

- **Service:** `/etc/systemd/system/orca-hub.service` listening on `0.0.0.0:6769` (`orca-serve.service` stays untouched on `6768`).
- **Local Nginx vhost:** `/etc/nginx/sites-available/ai.oliva.au` (symlinked in `/etc/nginx/sites-enabled/ai.oliva.au`) proxying `ai.oliva.au` → `http://127.0.0.1:6769` with WebSocket upgrade headers and a placeholder self-signed TLS cert in `/etc/nginx/ssl/ai.oliva.au/`.
- **Runtime config & secrets (gitignored, `0600`):**
  - `config/hosts.json` — pre-configured for `/plex/` (`http://127.0.0.1:6768`), `/mac/` (`http://100.98.63.83:6768`), and `/s23u/` (`http://100.109.117.10:6768`).
  - `data/bootstrap-token.txt` — one-time setup token for first-run web initialization (or run `npm run set-password` over SSH).

### Service Management

```bash
sudo systemctl status orca-hub.service
sudo systemctl restart orca-hub.service
journalctl -u orca-hub.service -f
```

### Final External Cutover for `https://ai.oliva.au`

Choose **one** of the two cutover paths below:

#### Path 1: Keep External Caddy Fronting `ai.oliva.au` (Fastest — Zero DNS Changes)

Update your external Caddyfile for `ai.oliva.au` to proxy to `plex` over Tailscale on port `6769`:

```caddy
ai.oliva.au {
    reverse_proxy 100.87.123.126:6769
}
```

Orca Hub trusts `X-Forwarded-Proto` / `X-Forwarded-For` / `X-Forwarded-Host` from Tailscale (`100.64.0.0/10`) and loopback peers when `TRUST_PROXY=true`, and proxies `/plex/*`, `/mac/*`, and `/s23u/*` (HTTP + WebSocket) directly from port `6769`.

#### Path 2: Point `ai.oliva.au` DNS Directly to `plex` Nginx + Let's Encrypt

1. Update the `ai.oliva.au` DNS record in Cloudflare to point to `plex` (same origin IP as `chat.oliva.au` / `dash.oliva.au`).
2. Replace the placeholder self-signed cert in `/etc/nginx/sites-available/ai.oliva.au` with a Let's Encrypt certificate:
   ```bash
   sudo certbot --nginx -d ai.oliva.au
   ```
3. Verify `https://ai.oliva.au/` loads Orca Hub and complete first-run setup using `data/bootstrap-token.txt` (or `npm run set-password`), then register your Passkeys and paste pairing links for `mac` (`orca pair --address wss://ai.oliva.au/mac`) and `s23u` (`orca pair --address wss://ai.oliva.au/s23u`).

### Alternative: Edge-Routed Subpath Topology (Optional)

If you later prefer Caddy or Nginx to proxy `/plex/*`, `/mac/*`, and `/s23u/*` directly instead of through Orca Hub, leave `"upstream": ""` in `config/hosts.json`:

**Caddy (`handle_path`):**

```caddy
ai.oliva.au {
    redir /plex /plex/ 308
    handle_path /plex/* {
        reverse_proxy 100.87.123.126:6768
    }

    redir /mac /mac/ 308
    handle_path /mac/* {
        reverse_proxy 100.98.63.83:6768
    }

    redir /s23u /s23u/ 308
    handle_path /s23u/* {
        reverse_proxy 100.109.117.10:6768
    }

    handle {
        reverse_proxy 100.87.123.126:6769
    }
}
```

---

## Testing

```bash
cd /home/ubuntu/orca-hub
npm test
```

The test suite verifies:
1. Pairing code normalization (`orca://pair?code=...`, `#pairing=`, `?pairing=`, raw base64) and trailing-slash `#pairing=` launch URL construction.
2. Unauthenticated `401` enforcement and zero leakage in public HTML/JS/API responses.
3. Bootstrap token setup, `scrypt` password login, CLI `set-password.mjs`, per-IP rate limiting (`429`), CSRF & `Origin` protection, and session revocation.
4. Full cryptographic WebAuthn passkey registration, passwordless login, replay rejection, and revocation (`@simplewebauthn/server`).
5. Two-way `config/hosts.json` sync (atomic `0600` writes, live external reload, malformed JSON fallback banner).
6. Subpath reverse proxy (`/plex` → `/plex/`, relative `./assets/...` JS bundle loading, and WebSocket `101` upgrade) against both a mock upstream and the live local `127.0.0.1:6768` Orca Web server.
