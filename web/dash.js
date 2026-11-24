// rdesk dashboard: log in, see your desktops and their status, add desktops
// with a one-time token, change their settings. Talks to the JSON API in
// signal/accounts.js.

const $ = (id) => document.getElementById(id);
const REFRESH_MS = 5000;

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status });
  return data;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function ago(iso) {
  const s = Math.max(0, (Date.now() - new Date(iso)) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

// --- login ------------------------------------------------------------------

let signingUp = false;

function showAuth() {
  $('app').hidden = true;
  $('auth').hidden = false;
  if (location.pathname !== '/login') history.replaceState(null, '', `/login${location.search}`);
  $('auth-email').focus();
}

function setAuthMode(signup) {
  signingUp = signup;
  $('auth-sub').textContent = signup ? 'Create an account to manage your desktops.' : 'Log in to see your desktops.';
  $('auth-submit').textContent = signup ? 'Create account' : 'Log in';
  $('auth-switch-text').textContent = signup ? 'Have an account?' : 'No account yet?';
  $('auth-switch').textContent = signup ? 'Log in' : 'Create one';
  $('auth-password').autocomplete = signup ? 'new-password' : 'current-password';
  $('auth-error').hidden = true;
}

$('auth-switch').onclick = (e) => {
  e.preventDefault();
  setAuthMode(!signingUp);
};

$('auth-form').onsubmit = async (e) => {
  e.preventDefault();
  const email = $('auth-email').value.trim();
  const password = $('auth-password').value;
  $('auth-submit').disabled = true;
  try {
    await api('POST', signingUp ? '/api/signup' : '/api/login', { email, password });
    // Back to where a connect link sent us, if it was one of ours.
    const next = new URLSearchParams(location.search).get('next');
    if (next && /^\/c\/[A-Za-z0-9_-]{8,64}$/.test(next)) return location.assign(next);
    history.replaceState(null, '', '/');
    await start();
  } catch (err) {
    $('auth-error').textContent = err.message;
    $('auth-error').hidden = false;
  } finally {
    $('auth-submit').disabled = false;
  }
};

$('logout').onclick = async () => {
  await api('POST', '/api/logout', {}).catch(() => {});
  location.assign('/login');
};

// --- desktops ---------------------------------------------------------------

let devices = [];
let timer;

function statusOf(d) {
  if (!d.online) return { cls: '', text: `Offline · seen ${ago(d.lastSeen)}` };
  if (d.active) return { cls: 'active', text: 'In use' };
  return { cls: 'online', text: 'Online' };
}

function render() {
  $('empty').hidden = devices.length > 0;
  $('devices').innerHTML = devices
    .map((d) => {
      const st = statusOf(d);
      const i = d.info || {};
      const meta = [
        st.text,
        i.hostname && i.hostname !== d.name ? i.hostname : null,
        i.desktop || i.os,
        i.screen ? `${i.screen[0]}×${i.screen[1]}` : null,
        i.version ? `v${i.version}` : null,
      ].filter(Boolean);
      const linkOnly = i.access === 'link';
      const canConnect = d.online && !linkOnly;
      return `<li class="device" data-id="${esc(d.id)}">
        <div class="name"><span class="dot ${st.cls}" aria-hidden="true"></span><span>${esc(d.name)}</span>
          ${linkOnly ? '<em class="badge" title="Set to link only on that machine: only its connect link works">Link only</em>' : ''}</div>
        <div class="meta">${meta.map((m) => `<span>${esc(m)}</span>`).join('')}</div>
        <div class="act">
          <button class="ghost small" data-act="settings">Settings</button>
          <button class="primary small" data-act="connect" ${canConnect ? '' : 'disabled'}
            title="${linkOnly ? 'Link only: open it with its connect link' : d.online ? '' : 'Offline'}">Connect</button>
        </div>
      </li>`;
    })
    .join('');
}

async function refresh() {
  try {
    devices = (await api('GET', '/api/devices')).devices;
    $('list-error').hidden = true;
    render();
    watchForNew();
  } catch (e) {
    if (e.status === 401) return showAuth();
    $('list-error').textContent = `Couldn't load desktops: ${e.message}`;
    $('list-error').hidden = false;
  }
}

$('devices').onclick = (e) => {
  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  const id = btn.closest('.device').dataset.id;
  if (btn.dataset.act === 'connect') window.open(`/c/${id}`, `rdesk-${id}`);
  else openSettings(devices.find((d) => d.id === id));
};

// --- add desktop ------------------------------------------------------------

let waitingFor = null; // ids known when the dialog opened

function command(os, token) {
  const signal = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}`;
  return os === 'linux'
    ? `sudo ./rdesk-agent-linux-x86_64 install --desktop --signal ${signal} --token ${token}`
    : `.\\rdesk-agent.exe install --signal ${signal} --token ${token}`;
}

$('add').onclick = async () => {
  $('add').disabled = true;
  try {
    const { token } = await api('POST', '/api/enroll-tokens', {});
    $('cmd-linux').textContent = command('linux', token);
    $('cmd-windows').textContent = command('windows', token);
    $('add-wait').hidden = false;
    $('add-done').hidden = true;
    waitingFor = new Set(devices.map((d) => d.id));
    $('add-dialog').showModal();
  } catch (e) {
    $('list-error').textContent = e.message;
    $('list-error').hidden = false;
  } finally {
    $('add').disabled = false;
  }
};

$('add-dialog').addEventListener('close', () => (waitingFor = null));

function watchForNew() {
  if (!waitingFor) return;
  const fresh = devices.find((d) => !waitingFor.has(d.id));
  if (!fresh) return;
  waitingFor = null;
  $('add-wait').hidden = true;
  $('add-done').textContent = `✓ ${fresh.name} joined your account.`;
  $('add-done').hidden = false;
}

document.querySelectorAll('.tabs [role=tab]').forEach((tab) => {
  tab.onclick = () => {
    document.querySelectorAll('.tabs [role=tab]').forEach((t) => t.setAttribute('aria-selected', t === tab));
    document.querySelectorAll('[data-pane]').forEach((p) => (p.hidden = p.dataset.pane !== tab.dataset.os));
  };
});

document.querySelectorAll('[data-copy]').forEach((btn) => {
  btn.onclick = async () => {
    await navigator.clipboard.writeText($(btn.dataset.copy).textContent).catch(() => {});
    btn.textContent = 'Copied';
    setTimeout(() => (btn.textContent = 'Copy'), 1500);
  };
});

// --- settings ---------------------------------------------------------------

const NUMBERS = ['fps', 'bitrateKbps', 'fastFps', 'fastBitrateKbps'];
const FLAGS = { allowResize: true, clipboard: true, fileTransfer: true }; // defaults
let editing = null;

function openSettings(d) {
  editing = d;
  const s = d.settings || {};
  $('settings-title').textContent = `Settings · ${d.name}`;
  $('s-name').value = d.name;
  for (const k of NUMBERS) $(`s-${k}`).value = s[k] ?? '';
  for (const [k, def] of Object.entries(FLAGS)) $(`s-${k}`).checked = s[k] ?? def;
  $('s-access').textContent =
    d.info?.access === 'link'
      ? 'Access: link only (set on that machine). The dashboard shows its status but cannot connect.'
      : 'Access: members of this account can connect from the dashboard; its connect link works too. To allow only the link, run `rdesk-agent access link-only` on that machine.';
  $('settings-error').hidden = true;
  $('settings-dialog').showModal();
}

$('s-cancel').onclick = () => $('settings-dialog').close();

$('settings-form').onsubmit = async (e) => {
  e.preventDefault();
  const settings = {};
  for (const k of NUMBERS) {
    const v = $(`s-${k}`).value;
    // Empty = back to the agent's default: send nothing, and drop the stored value.
    if (v !== '') settings[k] = Number(v);
  }
  for (const k of Object.keys(FLAGS)) settings[k] = $(`s-${k}`).checked;
  const cleared = NUMBERS.filter((k) => $(`s-${k}`).value === '' && editing.settings?.[k] !== undefined);
  try {
    await api('PATCH', `/api/devices/${editing.id}`, { name: $('s-name').value, settings, clear: cleared });
    $('settings-dialog').close();
    refresh();
  } catch (err) {
    $('settings-error').textContent = err.message;
    $('settings-error').hidden = false;
  }
};

$('s-remove').onclick = async () => {
  if (!confirm(`Remove ${editing.name} from your account?\n\nThe agent keeps running and its connect link keeps working; the dashboard just won't list it.`)) return;
  try {
    await api('DELETE', `/api/devices/${editing.id}`, {});
    $('settings-dialog').close();
    refresh();
  } catch (err) {
    $('settings-error').textContent = err.message;
    $('settings-error').hidden = false;
  }
};

// --- start ------------------------------------------------------------------

async function start() {
  try {
    const me = await api('GET', '/api/me');
    $('me').textContent = me.user.email;
  } catch (e) {
    if (e.status === 401) return showAuth();
    throw e;
  }
  $('auth').hidden = true;
  $('app').hidden = false;
  await refresh();
  clearInterval(timer);
  timer = setInterval(refresh, REFRESH_MS);
}

setAuthMode(false);
start();
