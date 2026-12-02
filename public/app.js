(() => {
  'use strict';

  const ACCENTS = ['#38bdf8', '#a78bfa', '#34d399', '#fbbf24', '#fb7185', '#60a5fa', '#2dd4bf', '#f97316'];
  const ICONS = {
    server: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="7" rx="2"/><rect x="2" y="14" width="20" height="7" rx="2"/><line x1="6" y1="6.5" x2="6.01" y2="6.5"/><line x1="6" y1="17.5" x2="6.01" y2="17.5"/></svg>',
    laptop: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="12" rx="2"/><line x1="2" y1="20" x2="22" y2="20"/></svg>',
    smartphone: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="2" width="12" height="20" rx="2.5"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>',
    terminal: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>',
    cpu: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 1v3m6-3v3M9 20v3m6-3v3M20 9h3m-3 6h3M1 9h3m-3 6h3"/></svg>',
    globe: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>',
    cloud: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M17.5 19H7a5 5 0 0 1-.5-9.98A6 6 0 0 1 18.2 10 4.5 4.5 0 0 1 17.5 19Z"/></svg>',
    box: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>',
  };

  const BRAND_SVG = '<svg width="20" height="20" viewBox="0 0 64 64" fill="none"><path d="M12 42c0-13 8.5-22 20-22 6.8 0 12.5 3.1 14.8 8.2-4.2-1.5-8.9-.9-12.8 1.5 5.2 1.8 9.1 6 10.3 11.6-4.4 4.8-10.8 7.5-17.8 7.5-8.6 0-14.5-2.6-14.5-6.8z" fill="currentColor"/><circle cx="38" cy="28" r="3" fill="#080b10"/></svg>';

  const state = {
    status: null,
    device: null,
    hosts: [],
    hostsMeta: { configPath: '', lastUpdatedAt: null, warning: null },
    passkeys: [],
    sessions: [],
    inlinePrompt: null,
    launchingHostId: null,
    modal: null,
    authError: '',
    authBusy: false,
  };

  const appEl = document.getElementById('app');
  const modalRoot = document.getElementById('modal-root');
  const toastRoot = document.getElementById('toast-root');

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatRelativeTime(iso) {
    if (!iso) return 'Never';
    const ts = Date.parse(iso);
    if (!Number.isFinite(ts)) return 'Unknown';
    const diffSec = Math.round((Date.now() - ts) / 1000);
    if (diffSec < 60) return 'Just now';
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
    return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function formatDisplayUrl(rawUrl) {
    if (!rawUrl) return '';
    if (rawUrl.startsWith('/')) {
      const cleaned = rawUrl.replace(/\/+$/, '') || '/';
      return `${window.location.host}${cleaned}`;
    }
    try {
      const parsed = new URL(rawUrl);
      const path = parsed.pathname.replace(/\/+$/, '');
      return `${parsed.host}${path}`;
    } catch {
      return rawUrl;
    }
  }

  function showToast(message, type = 'info') {
    const el = document.createElement('div');
    el.className = `toast ${type === 'error' ? 'toast-error' : ''}`;
    el.textContent = message;
    toastRoot.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, 3800);
  }

  async function api(path, options = {}) {
    const method = (options.method || 'GET').toUpperCase();
    const headers = { ...(options.headers || {}) };
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (method !== 'GET' && method !== 'HEAD' && state.status?.csrfToken) {
      headers['X-CSRF-Token'] = state.status.csrfToken;
    }

    const res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `Request failed (${res.status})`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  function isWebAuthnSupported() {
    return Boolean(window.PublicKeyCredential && window.SimpleWebAuthnBrowser);
  }

  async function loadInitial() {
    try {
      state.status = await api('/api/auth/status');
      if (state.status.authenticated) {
        await refreshHosts();
      }
      render();
    } catch (err) {
      appEl.innerHTML = `<div class="auth-viewport"><div class="auth-card"><div class="alert alert-error">${escapeHtml(err.message)}</div></div></div>`;
    }
  }

  async function refreshHosts(notify = false) {
    const data = await api('/api/hosts');
    state.hosts = data.hosts || [];
    state.device = data.device || state.status?.device || null;
    state.hostsMeta = {
      configPath: data.configPath || '',
      lastUpdatedAt: data.lastUpdatedAt || null,
      warning: data.warning || null,
    };
    if (notify) {
      showToast(data.warning ? 'Config warning detected on disk' : 'Synced with config/hosts.json', data.warning ? 'error' : 'info');
    }
  }

  async function launchHost(hostId, { newTab = false, forceRepair = false, allowWithoutPairing = false } = {}) {
    const host = state.hosts.find((h) => h.id === hostId);
    if (!host || state.launchingHostId) return;

    state.inlinePrompt = null;
    state.launchingHostId = host.id;
    render();

    // Open blank tab synchronously before async fetch so mobile/desktop popup blockers never block it
    let popup = null;
    if (newTab) {
      popup = window.open('', '_blank');
      if (popup) {
        try {
          popup.opener = null;
        } catch {
          // Ignore cross-origin opener restriction
        }
      }
    }

    try {
      const payload = await api(`/api/hosts/${encodeURIComponent(hostId)}/launch`, {
        method: 'POST',
        body: {
          forceRepair: Boolean(forceRepair),
          allowWithoutPairing: Boolean(allowWithoutPairing),
        },
      });
      state.launchingHostId = null;
      if (payload.paired) {
        host.pairedOnThisDevice = true;
      }
      render();
      const destination = payload.url || payload.launchUrl || payload.targetUrl;
      if (newTab) {
        if (popup && !popup.closed) {
          popup.location.replace(destination);
        } else {
          window.open(destination, '_blank', 'noopener');
        }
      } else {
        window.location.assign(destination);
      }
    } catch (err) {
      if (popup && !popup.closed) popup.close();
      state.launchingHostId = null;
      if (err.data?.code === 'AUTO_MINT_UNAVAILABLE' || err.data?.code === 'MINT_FAILED') {
        state.inlinePrompt = {
          hostId: host.id,
          message: err.message,
          code: err.data.code,
        };
        render();
      } else {
        render();
        showToast(err.message, 'error');
      }
    }
  }

  async function moveHost(index, delta) {
    const targetIndex = index + delta;
    if (targetIndex < 0 || targetIndex >= state.hosts.length) return;
    const ordered = state.hosts.map((h) => h.id);
    const [moved] = ordered.splice(index, 1);
    ordered.splice(targetIndex, 0, moved);
    try {
      const data = await api('/api/hosts/reorder', { method: 'POST', body: { orderedIds: ordered } });
      state.hosts = data.hosts || [];
      state.hostsMeta.lastUpdatedAt = data.lastUpdatedAt;
      state.hostsMeta.warning = data.warning;
      render();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function handlePasskeySignIn() {
    if (!isWebAuthnSupported()) {
      state.authError = 'This browser does not support WebAuthn passkeys.';
      render();
      return;
    }
    state.authError = '';
    state.authBusy = true;
    render();
    try {
      const { challengeId, options } = await api('/api/webauthn/auth/options', { method: 'POST' });
      const assertion = await window.SimpleWebAuthnBrowser.startAuthentication({ optionsJSON: options });
      await api('/api/webauthn/auth/verify', {
        method: 'POST',
        body: { challengeId, response: assertion },
      });
      state.authBusy = false;
      await loadInitial();
      showToast('Signed in with passkey');
    } catch (err) {
      state.authBusy = false;
      state.authError = err.name === 'NotAllowedError'
        ? 'Passkey prompt was cancelled or timed out.'
        : (err.message || 'Passkey sign-in failed');
      render();
    }
  }

  function renderBootstrapView() {
    const rpId = escapeHtml(state.status?.rpId || window.location.hostname);
    appEl.innerHTML = `
      <div class="auth-viewport">
        <div class="auth-card">
          <div class="brand-lockup">
            <div class="brand-icon">${BRAND_SVG}</div>
            <div>
              <h1 class="brand-title">Orca Hub</h1>
              <p class="brand-subtitle">${rpId}</p>
            </div>
          </div>
          <h2 class="auth-heading">Initialize Hub</h2>
          <p class="auth-copy">
            Enter the one-time token from <code>data/bootstrap-token.txt</code> on your server and choose a master password.
          </p>
          ${state.authError ? `<div class="alert alert-error">${escapeHtml(state.authError)}</div>` : ''}
          <form id="bootstrap-form">
            <div class="field">
              <label for="bootstrap-token">One-time bootstrap token</label>
              <input id="bootstrap-token" class="input input-mono" type="password" autocomplete="off" required placeholder="Paste token from data/bootstrap-token.txt" />
            </div>
            <div class="field">
              <label for="bootstrap-password">Master password</label>
              <input id="bootstrap-password" class="input" type="password" autocomplete="new-password" minlength="10" required placeholder="At least 10 characters" />
            </div>
            <div class="field">
              <label for="bootstrap-confirm">Confirm password</label>
              <input id="bootstrap-confirm" class="input" type="password" autocomplete="new-password" minlength="10" required placeholder="Re-enter password" />
            </div>
            <button type="submit" class="btn btn-primary btn-full" ${state.authBusy ? 'disabled' : ''}>
              ${state.authBusy ? 'Initializing…' : 'Complete Setup'}
            </button>
          </form>
        </div>
      </div>
    `;

    document.getElementById('bootstrap-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const bootstrapToken = document.getElementById('bootstrap-token').value.trim();
      const password = document.getElementById('bootstrap-password').value;
      const confirm = document.getElementById('bootstrap-confirm').value;
      if (password !== confirm) {
        state.authError = 'Passwords do not match.';
        render();
        return;
      }
      state.authError = '';
      state.authBusy = true;
      render();
      try {
        await api('/api/auth/bootstrap', { method: 'POST', body: { bootstrapToken, password } });
        state.authBusy = false;
        await loadInitial();
        showToast('Orca Hub initialized');
      } catch (err) {
        state.authBusy = false;
        state.authError = err.message;
        render();
      }
    });
  }

  function renderLoginView() {
    const rpId = escapeHtml(state.status?.rpId || window.location.hostname);
    const canPasskey = Boolean(state.status?.hasPasskeys && isWebAuthnSupported());

    appEl.innerHTML = `
      <div class="auth-viewport">
        <div class="auth-card">
          <div class="brand-lockup">
            <div class="brand-icon">${BRAND_SVG}</div>
            <div>
              <h1 class="brand-title">Orca Hub</h1>
              <p class="brand-subtitle">${rpId}</p>
            </div>
          </div>
          <h2 class="auth-heading">Sign in</h2>
          <p class="auth-copy">Authenticate to access your Orca Web hosts and pairing launchers.</p>
          ${state.authError ? `<div class="alert alert-error">${escapeHtml(state.authError)}</div>` : ''}
          ${canPasskey ? `
            <button id="passkey-login-btn" type="button" class="btn btn-primary btn-full" ${state.authBusy ? 'disabled' : ''}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 10a4 4 0 1 0 0-8 4 4 0 0 0 0 8z"/><path d="M6 21v-2a4 4 0 0 1 4-4h2"/><circle cx="17.5" cy="17.5" r="2.5"/><path d="M22 22l-2.5-2.5"/></svg>
              ${state.authBusy ? 'Waiting for passkey…' : 'Sign in with Passkey'}
            </button>
            <div class="divider">or password</div>
          ` : ''}
          <form id="login-form">
            <div class="field">
              <label for="login-password">Password</label>
              <input id="login-password" class="input" type="password" autocomplete="current-password" required placeholder="Enter master password" ${canPasskey ? '' : 'autofocus'} />
            </div>
            <button type="submit" class="btn ${canPasskey ? 'btn-secondary' : 'btn-primary'} btn-full" ${state.authBusy ? 'disabled' : ''}>
              ${state.authBusy ? 'Signing in…' : 'Sign in with Password'}
            </button>
          </form>
        </div>
      </div>
    `;

    const passkeyBtn = document.getElementById('passkey-login-btn');
    if (passkeyBtn) {
      passkeyBtn.addEventListener('click', handlePasskeySignIn);
    }

    document.getElementById('login-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const password = document.getElementById('login-password').value;
      state.authError = '';
      state.authBusy = true;
      render();
      try {
        await api('/api/auth/login', { method: 'POST', body: { password } });
        state.authBusy = false;
        await loadInitial();
      } catch (err) {
        state.authBusy = false;
        state.authError = err.message;
        render();
      }
    });
  }

  function renderDashboard() {
    const passkeyCount = state.status?.passkeyCount ?? 0;
    const hostCardsHtml = state.hosts.length === 0
      ? `<div class="empty-state">No Orca hosts configured yet. Click <strong>Add Host</strong> or edit <code>config/hosts.json</code>.</div>`
      : state.hosts.map((host, idx) => {
          const iconSvg = ICONS[host.icon] || ICONS.server;
          const shortcut = idx < 9 ? `<span class="kbd" title="Press ${idx + 1} to launch">${idx + 1}</span>` : '';
          const displayUrl = formatDisplayUrl(host.url);
          const showPrompt = state.inlinePrompt?.hostId === host.id;
          const isLaunching = state.launchingHostId === host.id;
          const anyLaunching = Boolean(state.launchingHostId);
          let pairingPillHtml;
          if (host.pairedOnThisDevice) {
            pairingPillHtml = `<span class="pill pill-ready"><span class="pill-dot"></span>Paired on this device</span>`;
          } else if (host.canAutoMint) {
            pairingPillHtml = `<span class="pill pill-mint"><span class="pill-dot"></span>Auto-pair ready</span>`;
          } else if (host.hasPairingCode) {
            pairingPillHtml = `<span class="pill pill-ready"><span class="pill-dot"></span>Static pairing code</span>`;
          } else {
            pairingPillHtml = `<span class="pill pill-missing"><span class="pill-dot"></span>Auto-pair not configured</span>`;
          }
          return `
            <article class="host-card ${host.enabled ? '' : 'is-disabled'}" style="--card-accent: ${escapeHtml(host.accent || '#38bdf8')}">
              <div class="host-card-top">
                <div class="host-identity">
                  <div class="host-icon">${iconSvg}</div>
                  <div style="min-width:0">
                    <div class="host-name-row">
                      <h3 class="host-name">${escapeHtml(host.name)}</h3>
                      ${shortcut}
                    </div>
                    <div class="host-url-badge" title="${escapeHtml(host.url)}">${escapeHtml(displayUrl)}</div>
                  </div>
                </div>
                <div class="reorder-group">
                  <button type="button" class="btn btn-ghost btn-icon" data-action="move-up" data-idx="${idx}" title="Move earlier" ${idx === 0 ? 'disabled' : ''}>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="18 15 12 9 6 15"/></svg>
                  </button>
                  <button type="button" class="btn btn-ghost btn-icon" data-action="move-down" data-idx="${idx}" title="Move later" ${idx === state.hosts.length - 1 ? 'disabled' : ''}>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 12 15 18 9"/></svg>
                  </button>
                </div>
              </div>

              <p class="host-desc">${escapeHtml(host.description || 'Orca Web runtime host')}</p>

              <div class="host-pills">
                ${pairingPillHtml}
                ${host.orcaEnvironment ? `<span class="pill pill-proxy">Env: ${escapeHtml(host.orcaEnvironment)}</span>` : ''}
                ${host.upstream ? `<span class="pill pill-proxy">Proxied</span>` : ''}
                ${!host.enabled ? `<span class="pill pill-missing">Disabled</span>` : ''}
              </div>

              ${showPrompt ? `
                <div class="inline-prompt">
                  <div>${escapeHtml(state.inlinePrompt.message)}</div>
                  <div class="inline-prompt-actions">
                    <button type="button" class="btn btn-primary btn-sm" data-action="edit-pairing" data-id="${escapeHtml(host.id)}">Configure / Add code</button>
                    <button type="button" class="btn btn-secondary btn-sm" data-action="launch-bare" data-id="${escapeHtml(host.id)}">Launch directly</button>
                    <button type="button" class="btn btn-ghost btn-sm" data-action="dismiss-prompt">Cancel</button>
                  </div>
                </div>
              ` : ''}

              <div class="host-actions">
                <button type="button" class="btn btn-primary" data-action="launch" data-id="${escapeHtml(host.id)}" ${anyLaunching ? 'disabled' : ''}>
                  ${isLaunching
                    ? '<span class="spinner spinner-dark" aria-hidden="true"></span> Launching…'
                    : 'Launch <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>'}
                </button>
                <button type="button" class="btn btn-secondary btn-icon" data-action="launch-tab" data-id="${escapeHtml(host.id)}" title="Open in new tab" ${anyLaunching ? 'disabled' : ''}>
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
                </button>
                <button type="button" class="btn btn-secondary btn-sm" data-action="repair" data-id="${escapeHtml(host.id)}" title="Re-pair / Force fresh pairing code (use if browser cleared localStorage)" ${anyLaunching ? 'disabled' : ''}>
                  Re-pair
                </button>
                <button type="button" class="btn btn-secondary btn-sm" data-action="edit" data-id="${escapeHtml(host.id)}">Edit</button>
              </div>
            </article>
          `;
        }).join('');

    appEl.innerHTML = `
      <header class="topbar">
        <div class="topbar-inner">
          <div class="topbar-brand">
            <div class="brand-icon">${BRAND_SVG}</div>
            <div>
              <div class="brand-title">Orca Hub</div>
              <div class="brand-subtitle">${escapeHtml(window.location.host)}</div>
            </div>
          </div>
          <div class="topbar-actions">
            <button id="add-host-btn" type="button" class="btn btn-primary btn-sm">+ Add Host</button>
            <button id="security-btn" type="button" class="btn btn-secondary btn-sm">
              Passkeys &amp; Security ${passkeyCount > 0 ? `<span class="badge">${passkeyCount}</span>` : ''}
            </button>
            <button id="sync-btn" type="button" class="btn btn-ghost btn-sm" title="Reload config/hosts.json (shortcut: r)">Sync</button>
            <button id="logout-btn" type="button" class="btn btn-ghost btn-sm">Sign Out</button>
          </div>
        </div>
      </header>

      <main class="main-container">
        ${state.hostsMeta.warning ? `<div class="alert alert-warn">${escapeHtml(state.hostsMeta.warning)}</div>` : ''}

        <div class="section-header">
          <div>
            <h1 class="section-title">Orca Hosts</h1>
            <div class="section-meta">
              <span>${state.hosts.length} configured host${state.hosts.length === 1 ? '' : 's'}</span>
              <span>•</span>
              <span>Per-device pairing &amp; on-demand <code>#pairing=</code> minting</span>
              ${state.device?.label ? `<span>•</span><span>This device: ${escapeHtml(state.device.label)}</span>` : ''}
            </div>
          </div>
          <div class="shortcut-hint">
            Quick launch <span class="kbd">1</span>–<span class="kbd">9</span>
          </div>
        </div>

        <section class="hosts-grid" id="hosts-grid">
          ${hostCardsHtml}
        </section>

        <footer class="sync-bar">
          <div>Config synced two-way with <code>config/hosts.json</code></div>
          <div>Last updated: ${escapeHtml(formatRelativeTime(state.hostsMeta.lastUpdatedAt))}</div>
        </footer>
      </main>
    `;

    document.getElementById('add-host-btn').addEventListener('click', () => openHostModal(null));
    document.getElementById('security-btn').addEventListener('click', () => openSecurityModal('passkeys'));
    document.getElementById('sync-btn').addEventListener('click', async () => {
      try {
        await refreshHosts(true);
        render();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
    document.getElementById('logout-btn').addEventListener('click', async () => {
      try {
        await api('/api/auth/logout', { method: 'POST' });
        state.hosts = [];
        state.device = null;
        state.inlinePrompt = null;
        state.launchingHostId = null;
        state.passkeys = [];
        state.sessions = [];
        state.modal = null;
        await loadInitial();
        showToast('Signed out');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    const grid = document.getElementById('hosts-grid');
    grid.addEventListener('click', (ev) => {
      const btn = ev.target.closest('button[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;
      const id = btn.dataset.id;
      if (action === 'launch') launchHost(id, { newTab: false });
      else if (action === 'launch-tab') launchHost(id, { newTab: true });
      else if (action === 'repair') launchHost(id, { newTab: false, forceRepair: true });
      else if (action === 'launch-bare') launchHost(id, { newTab: false, allowWithoutPairing: true });
      else if (action === 'edit') openHostModal(state.hosts.find((h) => h.id === id) || null);
      else if (action === 'edit-pairing') openHostModal(state.hosts.find((h) => h.id === id) || null, { focusPairing: true });
      else if (action === 'dismiss-prompt') {
        state.inlinePrompt = null;
        render();
      } else if (action === 'move-up') moveHost(Number(btn.dataset.idx), -1);
      else if (action === 'move-down') moveHost(Number(btn.dataset.idx), 1);
    });
  }

  function openHostModal(host, { focusPairing = false } = {}) {
    state.modal = {
      kind: 'host',
      host,
      accent: host?.accent || '#38bdf8',
      revealedCode: null,
      clearPairing: false,
      focusPairing,
      error: '',
      saving: false,
    };
    renderModal();
  }

  async function openSecurityModal(tab = 'passkeys') {
    state.modal = {
      kind: 'security',
      tab,
      loading: true,
      error: '',
      busy: false,
    };
    renderModal();
    try {
      const [pkData, sessData] = await Promise.all([api('/api/passkeys'), api('/api/sessions')]);
      state.passkeys = pkData.passkeys || [];
      state.sessions = sessData.sessions || [];
      if (state.status) state.status.passkeyCount = state.passkeys.length;
      if (state.modal?.kind === 'security') {
        state.modal.loading = false;
        renderModal();
      }
    } catch (err) {
      if (state.modal?.kind === 'security') {
        state.modal.loading = false;
        state.modal.error = err.message;
        renderModal();
      }
    }
  }

  function closeModal() {
    state.modal = null;
    modalRoot.innerHTML = '';
  }

  function renderModal() {
    if (!state.modal) {
      modalRoot.innerHTML = '';
      return;
    }
    if (state.modal.kind === 'host') {
      renderHostModal();
    } else if (state.modal.kind === 'security') {
      renderSecurityModal();
    }
  }

  function renderHostModal() {
    const m = state.modal;
    const isEdit = Boolean(m.host);
    const host = m.host || {
      name: '',
      slug: '',
      url: '/',
      description: '',
      upstream: '',
      orcaEnvironment: '',
      icon: 'server',
      accent: '#38bdf8',
      hasPairingCode: false,
      pairingPreview: '',
    };

    const iconOptions = Object.keys(ICONS)
      .map((key) => `<option value="${key}" ${host.icon === key ? 'selected' : ''}>${key}</option>`)
      .join('');

    const swatches = ACCENTS.map(
      (hex) => `<button type="button" class="swatch ${m.accent === hex ? 'active' : ''}" data-accent="${hex}" style="background:${hex}" aria-label="Color ${hex}"></button>`
    ).join('');

    modalRoot.innerHTML = `
      <div class="modal-backdrop" id="modal-backdrop">
        <div class="modal-panel" role="dialog" aria-modal="true" aria-labelledby="host-modal-title">
          <div class="modal-header">
            <h2 class="modal-title" id="host-modal-title">${isEdit ? `Edit ${escapeHtml(host.name)}` : 'Add Orca Host'}</h2>
            <button type="button" class="btn btn-ghost btn-icon" id="modal-close-btn" aria-label="Close">✕</button>
          </div>
          <form id="host-form">
            <div class="modal-body">
              ${m.error ? `<div class="alert alert-error">${escapeHtml(m.error)}</div>` : ''}
              <div class="form-grid-2">
                <div class="field">
                  <label for="host-name">Host name</label>
                  <input id="host-name" class="input" required maxlength="64" value="${escapeHtml(host.name)}" placeholder="e.g. Workstation" />
                </div>
                <div class="field">
                  <label for="host-slug">Subpath slug</label>
                  <input id="host-slug" class="input input-mono" maxlength="48" value="${escapeHtml(host.slug || '')}" placeholder="e.g. workstation" />
                </div>
              </div>

              <div class="field">
                <label for="host-url">Target URL or subpath</label>
                <input id="host-url" class="input input-mono" required value="${escapeHtml(isEdit ? host.url : '')}" placeholder="/subpath/ or https://example.com/subpath/" />
                <div class="field-hint">Trailing slash is enforced automatically before <code>#pairing=</code> so Orca Web assets resolve cleanly.</div>
              </div>

              <div class="field">
                <label for="host-desc">Description / Host note</label>
                <input id="host-desc" class="input" maxlength="180" value="${escapeHtml(host.description || '')}" placeholder="Optional note about this host" />
              </div>

              <div class="pairing-box">
                <div class="pairing-box-header">
                  <strong style="font-size:13.5px">Dynamic Pairing &amp; Fallback Code</strong>
                  ${isEdit && host.hasPairingCode ? `
                    <div style="display:flex;gap:6px">
                      <button type="button" class="btn btn-ghost btn-sm" id="reveal-pairing-btn">${m.revealedCode !== null ? 'Hide' : 'Reveal'}</button>
                      <button type="button" class="btn btn-ghost btn-sm" id="clear-pairing-btn" style="color:var(--danger)">${m.clearPairing ? 'Undo Clear' : 'Clear'}</button>
                    </div>
                  ` : ''}
                </div>

                <div class="field">
                  <label for="host-orca-env">Orca environment for auto-minting (optional)</label>
                  <input id="host-orca-env" class="input input-mono" maxlength="64" value="${escapeHtml(host.orcaEnvironment || '')}" placeholder="e.g. local or saved orca environment name" />
                  <div class="field-hint">Local loopback hosts auto-mint via <code>orca pair</code> automatically. For remote hosts, set a saved <code>orca</code> environment name to mint fresh single-use codes per device.</div>
                </div>

                ${isEdit && host.hasPairingCode ? `
                  <div class="pairing-preview">
                    ${m.clearPairing
                      ? '<span style="color:var(--danger)">Pairing code will be cleared on save</span>'
                      : escapeHtml(m.revealedCode !== null ? m.revealedCode : (host.pairingPreview || '••••••••'))}
                  </div>
                ` : ''}

                <div class="field" style="margin-bottom:0">
                  <label for="host-pairing">${isEdit && host.hasPairingCode ? 'Replace manual fallback pairing link (leave blank to keep existing)' : 'Optional manual fallback pairing link or token'}</label>
                  <input id="host-pairing" class="input input-mono" type="password" autocomplete="off" placeholder="orca://pair?code=... or https://.../#pairing=... or raw code" />
                  <div class="field-hint">Used only if auto-minting is not configured for this host. Always launched via URL fragment <code>#pairing=</code>.</div>
                </div>
              </div>

              <div class="field">
                <label for="host-upstream">Optional built-in reverse proxy upstream</label>
                <input id="host-upstream" class="input input-mono" value="${escapeHtml(host.upstream || '')}" placeholder="http://127.0.0.1:6768 (leave blank if nginx/Caddy proxies directly)" />
              </div>

              <div class="form-grid-2">
                <div class="field">
                  <label for="host-icon">Icon</label>
                  <select id="host-icon" class="select">${iconOptions}</select>
                </div>
                <div class="field">
                  <label>Accent color</label>
                  <div class="swatch-row" id="swatch-row">${swatches}</div>
                </div>
              </div>
            </div>

            <div class="modal-footer">
              ${isEdit ? `<button type="button" class="btn btn-danger btn-sm" id="delete-host-btn">Delete</button>` : '<span></span>'}
              <div class="modal-footer-right">
                <button type="button" class="btn btn-secondary" id="modal-cancel-btn">Cancel</button>
                <button type="submit" class="btn btn-primary" ${m.saving ? 'disabled' : ''}>${m.saving ? 'Saving…' : 'Save to config'}</button>
              </div>
            </div>
          </form>
        </div>
      </div>
    `;

    const closeAll = () => closeModal();
    document.getElementById('modal-close-btn').addEventListener('click', closeAll);
    document.getElementById('modal-cancel-btn').addEventListener('click', closeAll);
    document.getElementById('modal-backdrop').addEventListener('click', (ev) => {
      if (ev.target.id === 'modal-backdrop') closeAll();
    });

    // Auto-fill url from slug when creating a new host
    if (!isEdit) {
      const slugInput = document.getElementById('host-slug');
      const urlInput = document.getElementById('host-url');
      slugInput.addEventListener('input', () => {
        const cleanSlug = slugInput.value.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
        if (cleanSlug && (!urlInput.value || urlInput.dataset.autofilled === '1')) {
          urlInput.value = `/${cleanSlug}/`;
          urlInput.dataset.autofilled = '1';
        }
      });
      urlInput.addEventListener('input', () => {
        urlInput.dataset.autofilled = '0';
      });
    }

    document.getElementById('swatch-row').addEventListener('click', (ev) => {
      const sw = ev.target.closest('.swatch');
      if (!sw) return;
      m.accent = sw.dataset.accent;
      document.querySelectorAll('#swatch-row .swatch').forEach((el) => el.classList.toggle('active', el === sw));
    });

    const revealBtn = document.getElementById('reveal-pairing-btn');
    if (revealBtn) {
      revealBtn.addEventListener('click', async () => {
        if (m.revealedCode !== null) {
          m.revealedCode = null;
          renderHostModal();
          return;
        }
        try {
          const data = await api(`/api/hosts/${encodeURIComponent(host.id)}/reveal`, { method: 'POST' });
          m.revealedCode = data.pairingCode || '';
          renderHostModal();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    }

    const clearBtn = document.getElementById('clear-pairing-btn');
    if (clearBtn) {
      clearBtn.addEventListener('click', () => {
        m.clearPairing = !m.clearPairing;
        renderHostModal();
      });
    }

    const deleteBtn = document.getElementById('delete-host-btn');
    if (deleteBtn) {
      deleteBtn.addEventListener('click', async () => {
        if (!window.confirm(`Remove "${host.name}" from config/hosts.json?`)) return;
        try {
          const data = await api(`/api/hosts/${encodeURIComponent(host.id)}`, { method: 'DELETE' });
          state.hosts = data.hosts || [];
          state.hostsMeta.lastUpdatedAt = data.lastUpdatedAt;
          closeModal();
          render();
          showToast(`Removed ${host.name}`);
        } catch (err) {
          m.error = err.message;
          renderHostModal();
        }
      });
    }

    document.getElementById('host-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const pairingRaw = document.getElementById('host-pairing').value.trim();
      const payload = {
        name: document.getElementById('host-name').value.trim(),
        slug: document.getElementById('host-slug').value.trim().toLowerCase(),
        url: document.getElementById('host-url').value.trim(),
        description: document.getElementById('host-desc').value.trim(),
        upstream: document.getElementById('host-upstream').value.trim(),
        orcaEnvironment: document.getElementById('host-orca-env').value.trim(),
        icon: document.getElementById('host-icon').value,
        accent: m.accent,
      };

      if (isEdit) {
        if (pairingRaw) {
          payload.pairingAction = 'replace';
          payload.pairingCode = pairingRaw;
        } else if (m.clearPairing) {
          payload.pairingAction = 'clear';
        } else {
          payload.pairingAction = 'keep';
        }
      } else if (pairingRaw) {
        payload.pairingCode = pairingRaw;
      }

      m.saving = true;
      m.error = '';
      renderHostModal();
      try {
        const data = isEdit
          ? await api(`/api/hosts/${encodeURIComponent(host.id)}`, { method: 'PUT', body: payload })
          : await api('/api/hosts', { method: 'POST', body: payload });
        state.hosts = data.hosts || [];
        state.hostsMeta.lastUpdatedAt = data.lastUpdatedAt;
        state.hostsMeta.warning = data.warning;
        state.inlinePrompt = null;
        closeModal();
        render();
        showToast(isEdit ? `Saved ${payload.name}` : `Added ${payload.name}`);
      } catch (err) {
        m.saving = false;
        m.error = err.message;
        renderHostModal();
      }
    });

    if (m.focusPairing) {
      const el = document.getElementById('host-pairing');
      if (el) el.focus();
      m.focusPairing = false;
    }
  }

  function renderSecurityModal() {
    const m = state.modal;
    const passkeysHtml = state.passkeys.length === 0
      ? `<div class="alert alert-info">No passkeys registered yet. Add Touch ID, Face ID, or Android biometrics below for one-tap sign-in.</div>`
      : `<div class="list-stack">${state.passkeys.map((pk) => `
          <div class="list-item">
            <div class="list-item-main">
              <div class="list-item-title">
                <span>${escapeHtml(pk.label)}</span>
                <span class="badge">${escapeHtml(pk.rpId)}</span>
                ${pk.backedUp ? `<span class="badge">synced</span>` : ''}
              </div>
              <div class="list-item-meta">
                Added ${escapeHtml(formatRelativeTime(pk.createdAt))} • Last used: ${escapeHtml(formatRelativeTime(pk.lastUsedAt))}
              </div>
            </div>
            <button type="button" class="btn btn-danger btn-sm" data-revoke-pk="${escapeHtml(pk.id)}">Revoke</button>
          </div>
        `).join('')}</div>`;

    const sessionsHtml = `<div class="list-stack">${state.sessions.map((s) => `
      <div class="list-item">
        <div class="list-item-main">
          <div class="list-item-title">
            <span>${escapeHtml(s.authMethod === 'passkey' ? 'Passkey session' : 'Password session')}</span>
            ${s.current ? `<span class="badge">current</span>` : ''}
          </div>
          <div class="list-item-meta">
            Created ${escapeHtml(formatRelativeTime(s.createdAt))} • Active ${escapeHtml(formatRelativeTime(s.lastSeenAt))}
          </div>
        </div>
      </div>
    `).join('')}</div>`;

    const otherSessionsCount = state.sessions.filter((s) => !s.current).length;

    modalRoot.innerHTML = `
      <div class="modal-backdrop" id="modal-backdrop">
        <div class="modal-panel" role="dialog" aria-modal="true" aria-labelledby="security-modal-title">
          <div class="modal-header">
            <h2 class="modal-title" id="security-modal-title">Passkeys &amp; Security</h2>
            <button type="button" class="btn btn-ghost btn-icon" id="modal-close-btn" aria-label="Close">✕</button>
          </div>
          <div class="modal-body">
            <div class="tabs">
              <button type="button" class="tab-btn ${m.tab === 'passkeys' ? 'active' : ''}" data-tab="passkeys">Passkeys (${state.passkeys.length})</button>
              <button type="button" class="tab-btn ${m.tab === 'sessions' ? 'active' : ''}" data-tab="sessions">Sessions &amp; Password</button>
            </div>

            ${m.error ? `<div class="alert alert-error">${escapeHtml(m.error)}</div>` : ''}

            ${m.loading ? `<div class="loading-state" style="padding:28px 0"><div class="spinner"></div><span>Loading…</span></div>` : (
              m.tab === 'passkeys' ? `
                <form id="register-passkey-form" style="margin-bottom:20px">
                  <div class="field">
                    <label for="passkey-label">Register a new passkey (RP: <code>${escapeHtml(state.status?.rpId || '')}</code>)</label>
                    <div style="display:flex;gap:8px">
                      <input id="passkey-label" class="input" maxlength="80" placeholder="e.g. MacBook Touch ID, S23 Ultra" required />
                      <button type="submit" class="btn btn-primary" ${m.busy || !isWebAuthnSupported() ? 'disabled' : ''}>
                        ${m.busy ? 'Prompting…' : 'Register'}
                      </button>
                    </div>
                    ${!isWebAuthnSupported() ? `<div class="field-hint">WebAuthn requires HTTPS (or localhost) in a supported browser.</div>` : ''}
                  </div>
                </form>
                ${passkeysHtml}
              ` : `
                <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;gap:10px;flex-wrap:wrap">
                  <strong style="font-size:14px">Active Sessions (${state.sessions.length})</strong>
                  <button type="button" class="btn btn-danger btn-sm" id="revoke-others-btn" ${otherSessionsCount === 0 ? 'disabled' : ''}>
                    Revoke other sessions (${otherSessionsCount})
                  </button>
                </div>
                ${sessionsHtml}

                <div class="divider">Master password</div>
                <form id="change-password-form">
                  <div class="field">
                    <label for="cur-pass">Current password</label>
                    <input id="cur-pass" class="input" type="password" autocomplete="current-password" required />
                  </div>
                  <div class="form-grid-2">
                    <div class="field">
                      <label for="new-pass">New password</label>
                      <input id="new-pass" class="input" type="password" autocomplete="new-password" minlength="10" required />
                    </div>
                    <div class="field">
                      <label for="new-pass-confirm">Confirm new password</label>
                      <input id="new-pass-confirm" class="input" type="password" autocomplete="new-password" minlength="10" required />
                    </div>
                  </div>
                  <button type="submit" class="btn btn-secondary">Update Password</button>
                </form>
              `
            )}
          </div>
        </div>
      </div>
    `;

    document.getElementById('modal-close-btn').addEventListener('click', closeModal);
    document.getElementById('modal-backdrop').addEventListener('click', (ev) => {
      if (ev.target.id === 'modal-backdrop') closeModal();
    });

    modalRoot.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        m.tab = btn.dataset.tab;
        m.error = '';
        renderSecurityModal();
      });
    });

    const regForm = document.getElementById('register-passkey-form');
    if (regForm) {
      regForm.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const label = document.getElementById('passkey-label').value.trim();
        if (!label) return;
        m.busy = true;
        m.error = '';
        renderSecurityModal();
        try {
          const { challengeId, options } = await api('/api/webauthn/register/options', { method: 'POST' });
          const attestation = await window.SimpleWebAuthnBrowser.startRegistration({ optionsJSON: options });
          const { passkey } = await api('/api/webauthn/register/verify', {
            method: 'POST',
            body: { challengeId, response: attestation, label },
          });
          state.passkeys.push(passkey);
          if (state.status) state.status.passkeyCount = state.passkeys.length;
          m.busy = false;
          render();
          renderSecurityModal();
          showToast(`Registered passkey "${passkey.label}"`);
        } catch (err) {
          m.busy = false;
          m.error = err.name === 'NotAllowedError'
            ? 'Passkey registration was cancelled or timed out.'
            : (err.message || 'Failed to register passkey');
          renderSecurityModal();
        }
      });
    }

    modalRoot.querySelectorAll('button[data-revoke-pk]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.revokePk;
        if (!window.confirm('Revoke this passkey? You will no longer be able to sign in with it.')) return;
        try {
          await api(`/api/passkeys/${encodeURIComponent(id)}`, { method: 'DELETE' });
          state.passkeys = state.passkeys.filter((p) => p.id !== id);
          if (state.status) state.status.passkeyCount = state.passkeys.length;
          render();
          renderSecurityModal();
          showToast('Passkey revoked');
        } catch (err) {
          m.error = err.message;
          renderSecurityModal();
        }
      });
    });

    const revokeOthersBtn = document.getElementById('revoke-others-btn');
    if (revokeOthersBtn) {
      revokeOthersBtn.addEventListener('click', async () => {
        try {
          const res = await api('/api/sessions/revoke-others', { method: 'POST' });
          state.sessions = state.sessions.filter((s) => s.current);
          renderSecurityModal();
          showToast(`Revoked ${res.revoked} other session${res.revoked === 1 ? '' : 's'}`);
        } catch (err) {
          m.error = err.message;
          renderSecurityModal();
        }
      });
    }

    const changePassForm = document.getElementById('change-password-form');
    if (changePassForm) {
      changePassForm.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const currentPassword = document.getElementById('cur-pass').value;
        const newPassword = document.getElementById('new-pass').value;
        const confirm = document.getElementById('new-pass-confirm').value;
        if (newPassword !== confirm) {
          m.error = 'New passwords do not match.';
          renderSecurityModal();
          return;
        }
        try {
          await api('/api/auth/password', {
            method: 'POST',
            body: { currentPassword, newPassword },
          });
          m.error = '';
          state.sessions = state.sessions.filter((s) => s.current);
          renderSecurityModal();
          showToast('Password updated and other sessions revoked');
        } catch (err) {
          m.error = err.message;
          renderSecurityModal();
        }
      });
    }
  }

  function render() {
    if (!state.status) return;
    if (!state.status.initialized) {
      renderBootstrapView();
    } else if (!state.status.authenticated) {
      renderLoginView();
    } else {
      renderDashboard();
    }
  }

  // Global keyboard shortcuts (1-9 launch, Esc closes modal, r syncs disk config)
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && state.modal) {
      closeModal();
      return;
    }
    if (!state.status?.authenticated || state.modal) return;
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
    const tag = (ev.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || ev.target?.isContentEditable) {
      return;
    }
    if (ev.key >= '1' && ev.key <= '9') {
      const idx = Number(ev.key) - 1;
      const target = state.hosts[idx];
      if (target && target.enabled) {
        ev.preventDefault();
        launchHost(target.id, { newTab: ev.shiftKey });
      }
    } else if (ev.key === 'r') {
      ev.preventDefault();
      refreshHosts(true).then(render).catch((err) => showToast(err.message, 'error'));
    }
  });

  loadInitial();
})();
