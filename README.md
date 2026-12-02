```
Note: This repository, its code, and documentation were generated and developed with the assistance of AI agents.
```

# Orca Hub

Orca Hub is a secure, WebAuthn-protected launcher and reverse proxy designed to expose private services (like Orca Runtimes) over **Tailscale** to the public internet.

The primary mission of Orca Hub is to simplify the access and authentication of your remote fleet, specifically addressing the "pairing code fatigue" common in Orca environments.

## The "Killer Feature": Invisible Orca Pairing

The primary reason to use Orca Hub is to **eliminate the need to manually enter or copy-paste Orca pairing codes**. If you use Orca across multiple browsers, incognito windows, or devices, Orca Hub makes the authentication process completely invisible to you.

### The Problem: Pairing Code Fatigue
Orca Hosts require a unique pairing code for every new browser session or device. For users with multiple machines (laptops, phones, tablets) or those who frequently clear their cache, this becomes a repetitive and cumbersome barrier:
- You have to SSH into the host or find a previous terminal to retrieve the code.
- You have to manually copy and paste it into the Orca Web UI.
- This process repeats for every new device or browser you use.

### The Solution: Secure Persistence & Auto-Injection
Orca Hub stores your pairing codes securely. Once you authenticate with the Hub (via a secure Passkey or Password), your dashboard displays all your available Orca runtimes.

When you click a host:
1. The Hub retrieves the stored pairing code for that specific instance.
2. It automatically injects the code into the URL fragment (`#pairing=...`).
3. You are instantly authenticated into the Orca environment without ever seeing a pairing prompt.

## Multi-Machine Dashboard
Orca Hub acts as a central **Command Center** for your entire fleet. It provides a single-sign-on (SSO) entry point to launch and manage services across all your machines—whether it's a home Plex server, a remote MacBook, or a cloud-based development environment.

## Features

- **Invisible Pairing:** Auto-injects `#pairing=` codes into Orca Web URLs.
- **WebAuthn + Password Security:** Sign in with a password or a hardware passkey (TouchID, FaceID, YubiKey).
- **Tailscale Native:** Built to proxy traffic to Tailscale IPs (e.g., `100.64.x.y`) seamlessly.
- **Subpath Proxying:** Serves multiple services under a single domain using subpaths:
  - `ai.oliva.au/plex/` → Proxies to your Plex server's Tailscale IP.
  - `ai.oliva.au/mac/` → Proxies to your MacBook's Tailscale IP.
- **WebSocket Support:** Full support for real-time applications (like Orca Web) over proxied connections.
- **Zero-Leak Surface:** No hostnames, IPs, or pairing codes are leaked to unauthenticated users.

## Quick Start

### 1. Installation
```bash
git clone https://github.com/rickyoliva/orca-hub.git
cd orca-hub
npm install
```

### 2. Initial Setup
Set your admin password via SSH:
```bash
npm run set-password
```

### 3. Run
```bash
PORT=6769 npm start
```

## Configuration

Orca Hub uses environment variables for core settings. Copy `.env.example` to `.env` to configure:

- `RP_ID`: Your public domain (e.g., `ai.oliva.au`).
- `RP_ORIGIN`: The full HTTPS URL (e.g., `https://ai.oliva.au`).
- `PORT`: The port the Hub listens on (defaults to `6769`).

Host definitions are managed in `config/hosts.json`. You can edit this file directly or use the Hub's web dashboard to add and manage your services.

---

## For Agents

This section provides technical details for automated agents interacting with Orca Hub.

### File System Layout
- **Root Directory:** `/opt/orca-hub` (recommended)
- **Configuration:** `config/hosts.json` (Mode `0600`). Stores host definitions, including `upstream` (Tailscale IP/URL), `slug`, and `pairingCode`.
- **Authentication:** `data/auth.json` (Mode `0600`). Stores the admin password hash and registered WebAuthn credentials.
- **Sessions:** `data/sessions.json` (Mode `0600`). Stores active session tokens.
- **Devices:** `data/devices.json` (Mode `0600`). Tracks per-browser `orca_hub_device` UUIDs and which hosts each device has already paired with.

### Service Management
- **Entry Point:** `src/server.js`
- **Build/Install:** `npm install --omit=dev`
- **Health Check:** `GET /api/auth/status` returns a `200 OK` (and authentication state) if the server is healthy.

### Proxy Technicals
- **Subpath Logic:** Requests to `/<slug>/*` are stripped of the slug and forwarded to the configured `upstream`.
- **WebSocket Upgrades:** Handled automatically for any `upstream` that supports them.
- **Pairing Injection:** The Hub UI facilitates launching hosts by appending `#pairing=<base64_token>` to the URL. This token is parsed client-side by Orca Web to bypass the manual pairing screen.
- **Normalization:** The Hub accepts `orca://pair?code=...` links and extracts the raw token for storage, ensuring it is always delivered via the fragment to keep the pairing code out of server logs and query strings.

### Host Schema (`config/hosts.json`)
```json
{
  "id": "unique-id",
  "name": "Display Name",
  "slug": "url-path",
  "upstream": "http://100.64.x.y:port",
  "orcaEnvironment": "local",
  "pairingCode": "optional-fallback-base64-token",
  "enabled": true,
  "requireAuth": false
}
```

### Deployment Commands
- **Check Status:** `systemctl status orca-hub`
- **Restart:** `systemctl restart orca-hub`
- **Update:** `git pull && npm install && systemctl restart orca-hub`

---

## License

MIT — see [LICENSE](LICENSE).
