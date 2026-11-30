/* RideaseVX — demo mode + Supabase v2 integration */
'use strict';

// Browser-safe Supabase configuration for the deployed app.
const SUPABASE_URL = 'https://atucbucsqqtadfgzowiy.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_2ShhTVhq7BKaEezETih2jg_xbTa3ggf';
const AUTH_REDIRECT_URL = 'https://mir63059.github.io/voltsync-ev/';
const EASYPAISA_ACCOUNT_TITLE = 'Jahandad Dad';
const EASYPAISA_ACCOUNT_NUMBER = '03423715266';
const EASYPAISA_QR_IMAGE = './easypaisa-qr.png';
const OWNER_ADMIN_EMAIL = 'mir.63059@iqra.edu.pk';
const REALTIME_CHANNEL_NAME = 'rideasevx-live';
// Must match the 120-second rule in apply_stale_easypaisa_auto_approvals (supabase-easypaisa-migration.sql).
const EASYPAISA_AUTO_VERIFY_MS = 120000;
const EASYPAISA_AUTO_VERIFY_POLL_MS = 10000;

const isOwnerEmail = email => String(email || '').trim().toLowerCase() === OWNER_ADMIN_EMAIL.toLowerCase();
const hasOwnerAdminAccess = () => isOwnerEmail(state.session?.user?.email);
// Never place a Supabase secret/service-role key in this file.

const DEMO_USERS = [
  { id: 'demo-1', full_name: 'Ali Khan', initials: 'AK', paid_balance: 0, total_sessions: 0 },
  { id: 'demo-2', full_name: 'Sara Ahmed', initials: 'SA', paid_balance: 0, total_sessions: 0 },
  { id: 'demo-3', full_name: 'Usman Tariq', initials: 'UT', paid_balance: 0, total_sessions: 0 }
];

const REGISTERED_STATIONS = [
  { id: 'CHG-001', name: 'Gulshan-e-Iqbal Hub', location: 'Karachi, Gulshan-e-Iqbal', latitude: 24.9204, longitude: 67.0944 },
  { id: 'CHG-002', name: 'Shahrah-e-Faisal Express Point', location: 'Karachi, Shahrah-e-Faisal', latitude: 24.8615, longitude: 67.0642 },
  { id: 'CHG-003', name: 'Clifton Fast Dock', location: 'Karachi, Clifton', latitude: 24.8270, longitude: 67.0311 }
];

function withRegisteredStationDetails(station) {
  const registered = REGISTERED_STATIONS.find(item => item.id === station.id);
  return registered ? { ...station, ...registered } : station;
}

const state = {
  supabase: null,
  configured: false,
  activeUserId: 'demo-1',
  selectedChargerId: 'CHG-001',
  tariff: 65,
  users: structuredClone(DEMO_USERS),
  chargers: [],
  sessions: [],
  transactions: [],
  paymentRequests: [],
  charging: false,
  activeDbSession: null,
  startedAt: null,
  timer: null,
  tick: null,
  activeSessionId: null,
  settlingSessionId: null,
  autoStopSessionId: null,
  lastBilledAmount: 0,
  sessionBudget: 0,
  sessionUnitRate: 0,
  sessionStartingBatteryPct: 0,
  session: null,
  profile: null,
  authMode: 'login',
  isAdmin: false,
  viewMode: 'split',
  demoMode: false,
  qrScanner: null,
  currentQrId: null,
  realtimeChannel: null,
  authSubscription: null,
  sessionUserId: null,
  sessionLoad: null
};

const $ = (id) => document.getElementById(id);
const fmt = (n) => Number(n || 0).toLocaleString('en-PK', { maximumFractionDigits: 2 });
const fmtEnergy = (n) => Number(n || 0).toLocaleString('en-PK', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
const roundMoney = (amount) => Math.round((Number(amount) + Number.EPSILON) * 100) / 100;

function parseBatteryPct(raw) {
  if (raw === null || raw === undefined || raw === '') return 1;
  const num = Number(raw);
  return Number.isFinite(num) ? Math.max(0, Math.min(100, num)) : 1;
}

const DEMO_CHARGE_VOLTAGE_V = 63;
const DEMO_CHARGE_CURRENT_A = 1.25;
const DEMO_CHARGE_PEAK_A = 9.5;
const DEMO_CHARGE_TAPER_A = 6;
const VEHICLE_BATTERY_DISPLAY_PCT = 1;
const demoChargeSim = { sessionId: null, lastMs: 0, kwh: 0 };

function smoothstep(x) {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
}

// Voltage by seconds into the session: 63 V ramps to 70 V, eases down to 65 V, then holds with a gentle wave.
function demoChargeVoltage(t) {
  if (t < 60) return DEMO_CHARGE_VOLTAGE_V + 7 * smoothstep(t / 60);
  if (t < 120) return 70 - 5 * smoothstep((t - 60) / 60);
  const waveAmp = 0.4 * smoothstep((t - 120) / 20);
  return 65 + waveAmp * Math.sin((2 * Math.PI * t) / 41);
}

// Current by seconds into the session: ramps 1.25 A up to a 9.5 A peak, tapers to 6 A, then micro-fluctuates.
function demoChargeCurrent(t) {
  if (t < 90) return DEMO_CHARGE_CURRENT_A + (DEMO_CHARGE_PEAK_A - DEMO_CHARGE_CURRENT_A) * smoothstep(t / 90);
  if (t < 150) return DEMO_CHARGE_PEAK_A - (DEMO_CHARGE_PEAK_A - DEMO_CHARGE_TAPER_A) * smoothstep((t - 90) / 60);
  const fluctAmp = smoothstep((t - 150) / 20);
  return DEMO_CHARGE_TAPER_A
    + fluctAmp * (0.12 * Math.sin((2 * Math.PI * t) / 17) + 0.05 * Math.sin((2 * Math.PI * t) / 5.3));
}

// Integrates demo energy from wall-clock time so billing advances at the same rate as the displayed V x A.
function advanceDemoCharge(sessionId, elapsedSec) {
  const now = Date.now();
  if (demoChargeSim.sessionId !== sessionId) {
    Object.assign(demoChargeSim, { sessionId, lastMs: now, kwh: 0 });
  }
  const t = Math.max(0, elapsedSec);
  const voltage = demoChargeVoltage(t);
  const current = demoChargeCurrent(t);
  const powerKw = (voltage * current) / 1000;
  demoChargeSim.kwh += powerKw * Math.max(0, now - demoChargeSim.lastMs) / 3600000;
  demoChargeSim.lastMs = now;
  return { voltage, current, powerKw, kwh: demoChargeSim.kwh };
}

function parseTimestampMs(raw) {
  if (!raw) return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

function hideConfigUI() {
  const openBtn = $('open-config');
  const modal = $('config-modal');
  if (openBtn) {
    openBtn.classList.add('hidden');
    openBtn.style.display = 'none';
  }
  if (modal) {
    modal.classList.add('hidden');
    modal.classList.remove('grid');
    modal.style.display = 'none';
  }
}

let deferredInstallPrompt = null;

function toast(message, type = 'success', duration = 3500) {
  const container = $('toast');
  if (!container) return;
  const el = document.createElement('div');
  el.className = `fade-in px-4 py-3 rounded-xl text-xs font-semibold border shadow-xl ${
    type === 'error'
      ? 'bg-red-950 border-red-700 text-red-300'
      : type === 'info'
        ? 'bg-slate-900 border-sky-500/40 text-sky-300'
        : 'bg-slate-900 border-emerald-500/30 text-emerald-300'
  }`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => el.remove(), duration);
}

// Shows the right install hint: native prompt, iOS steps, already installed, or browser menu.
function renderInstallOptions() {
  const button = $('install-app');
  const help = $('install-help');
  if (!button || !help) return;
  const installed = window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
  button.classList.toggle('hidden', installed);
  if (installed) {
    help.textContent = 'RideaseVX is already installed. Open it from your home screen.';
  } else if (deferredInstallPrompt) {
    help.textContent = 'Add RideaseVX to your home screen for full-screen, faster access.';
  } else if (/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) {
    help.textContent = 'On iPhone or iPad, tap Share, then Add to Home Screen.';
  } else {
    help.textContent = 'Open your browser menu and choose Install app or Add to Home screen.';
  }
}

async function handleInstallClick() {
  if (!deferredInstallPrompt) return toast($('install-help')?.textContent || 'Use your browser menu to install.', 'info', 6000);
  const prompt = deferredInstallPrompt;
  deferredInstallPrompt = null;
  try {
    await prompt.prompt();
    await prompt.userChoice;
  } catch (error) {
    consoleLog({ install_error: error?.message || String(error) }, 'IN');
  }
  renderInstallOptions();
}

window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  deferredInstallPrompt = event;
  renderInstallOptions();
});

window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  renderInstallOptions();
});

$('install-app')?.addEventListener('click', handleInstallClick);
renderInstallOptions();

function consoleLog(packet, type = 'IN') {
  if (!hasOwnerAdminAccess()) return;
  const box = $('console');
  if (!box) return;
  const el = document.createElement('div');
  const time = new Date().toLocaleTimeString('en-PK');
  const body = typeof packet === 'string' ? escapeHtml(packet) : escapeHtml(JSON.stringify(packet));
  el.innerHTML = `<span class="text-slate-500">${escapeHtml(time)}</span> <span class="${
    type === 'OUT' ? 'text-amber-400' : 'text-emerald-400'
  }">${type}</span> <span class="text-slate-300">${body}</span>`;
  box.prepend(el);
}

function seedDemo() {
  state.chargers = REGISTERED_STATIONS.map(station => ({
    ...station, status: 'online', voltage: 0, current: 0, power_kw: 0,
    current_kwh: 0, battery_pct: 1, active_user_id: null
  }));
  state.sessions = [];
  state.paymentRequests = [];
}

function initials(name) {
  return String(name || 'EV')
    .split(/\s+/)
    .filter(Boolean)
    .map(s => s[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
}

function requireAdmin() {
  if (hasOwnerAdminAccess() && state.configured) return true;
  toast('Administrator access is required.', 'error');
  return false;
}

function removeAdminPanel() {
  $('admin-panel')?.classList.add('hidden');
}

function showAdminPanelIfOwner() {
  if (!hasOwnerAdminAccess() || !state.configured) {
    removeAdminPanel();
    return;
  }
  $('admin-panel')?.classList.remove('hidden');
  renderAdmin();
  applyViewMode();
}

const VIEW_MODES = ['mobile', 'split', 'admin'];

// Owner-only layout switcher. Non-owners always get the standard split layout with the admin panel hidden.
function applyViewMode(mode = state.viewMode) {
  const owner = Boolean(state.session && state.isAdmin);
  state.viewMode = owner && VIEW_MODES.includes(mode) ? mode : 'split';
  const switcher = $('view-switcher');
  switcher?.classList.toggle('hidden', !owner);
  switcher?.classList.toggle('flex', owner);
  $('mobile-panel')?.classList.toggle('hidden', owner && state.viewMode === 'admin');
  $('admin-panel')?.classList.toggle('hidden', !owner || state.viewMode === 'mobile');
  document.querySelectorAll('.view-mode-btn').forEach(btn => {
    const active = btn.dataset.mode === state.viewMode;
    btn.classList.toggle('bg-emerald-500/20', active);
    btn.classList.toggle('text-emerald-300', active);
  });
}

async function init() {
  seedDemo();
  initRouteGuide();
  bindUI();
  syncPillGroups();
  hideConfigUI();
  playSound('entry');
  if (audioCtx?.state !== 'running') armEntrySoundOnGesture();
  await renderEasypaisaDetails();
  const savedUrl = (localStorage.getItem('voltsync_url') || '').trim();
  const savedKey = (localStorage.getItem('voltsync_key') || '').trim();
  const hasSavedConfig = Boolean(savedUrl && savedKey);
  const url = hasSavedConfig ? savedUrl : SUPABASE_URL;
  const key = hasSavedConfig ? savedKey : SUPABASE_ANON_KEY;
  if ($('supabase-url')) $('supabase-url').value = url;
  if ($('supabase-key')) $('supabase-key').value = key;
  localStorage.setItem('voltsync_url', url);
  localStorage.setItem('voltsync_key', key);
  await connectSupabase(url, key, false);
  hideConfigUI();
  if (!state.tick) {
    state.tick = setInterval(updateChargingMeter, 1000);
  }
  if (!state.autoVerifyTimer) {
    state.autoVerifyTimer = setInterval(runAutoVerificationCheck, EASYPAISA_AUTO_VERIFY_POLL_MS);
  }
}

function setDemoMode() {
  if (state.realtimeChannel && state.supabase) {
    state.supabase.removeChannel(state.realtimeChannel);
  }
  state.authSubscription?.data?.subscription?.unsubscribe?.();
  state.authSubscription?.unsubscribe?.();
  state.configured = false;
  state.supabase = null;
  state.demoMode = true;
  state.session = null;
  state.sessionUserId = null;
  state.sessionLoad = null;
  state.authSubscription = null;
  state.realtimeChannel = null;
  state.profile = null;
  state.isAdmin = false;
  state.activeDbSession = null;
  state.charging = false;
  state.startedAt = null;
  state.settlingSessionId = null;
  state.autoStopSessionId = null;
  state.paymentRequests = [];
  state.sessions = [];
  state.users = structuredClone(DEMO_USERS);
  seedDemo();
  hideConfigUI();
  $('auth-screen')?.classList.remove('hidden');
  $('auth-screen')?.classList.add('grid');
  $('account-info')?.classList.add('hidden');
  $('logout-btn')?.classList.add('hidden');
  removeAdminPanel();
  $('role-badge')?.classList.add('hidden');
  if ($('workspace')) $('workspace').className = 'grid grid-cols-1 gap-6';
  if ($('mobile-panel')) $('mobile-panel').className = 'flex justify-center';
  applyViewMode();
  renderAll();
  consoleLog({ mode: 'demo', status: 'authentication-required; charging-disabled' }, 'IN');
}

async function applySessionState(session) {
  state.session = session || null;
  const user = state.session?.user || null;
  state.sessionUserId = user?.id || null;
  state.isAdmin = Boolean(user && isOwnerEmail(user.email));
  state.demoMode = false;
  hideConfigUI();

  if (user) {
    $('auth-screen')?.classList.add('hidden');
    $('auth-screen')?.classList.remove('grid');
    $('account-info')?.classList.remove('hidden');
    $('logout-btn')?.classList.remove('hidden');
    if ($('account-email')) $('account-email').textContent = user.email || '';
    
    // Set account name in header - use "Mir Hamid Khan" for owner, otherwise use profile full_name
    if ($('account-name')) {
      const displayName = state.isAdmin ? 'Mir Hamid Khan' : (state.profile?.full_name || user.email?.split('@')[0] || 'User');
      $('account-name').textContent = displayName;
    }
    
    if ($('role-badge')) {
      $('role-badge').classList.remove('hidden');
      $('role-badge').textContent = state.isAdmin ? 'ADMIN' : 'USER';
    }
    if ($('workspace')) {
      $('workspace').className = state.isAdmin
        ? 'grid grid-cols-1 lg:grid-cols-12 gap-6'
        : 'grid grid-cols-1 gap-6';
    }
    if ($('mobile-panel')) {
      $('mobile-panel').className = state.isAdmin
        ? 'lg:col-span-5 flex justify-center'
        : 'flex justify-center';
    }
    if (state.isAdmin) showAdminPanelIfOwner();
    else removeAdminPanel();
  } else {
    state.profile = null;
    state.activeDbSession = null;
    state.charging = false;
    state.startedAt = null;
    $('auth-screen')?.classList.remove('hidden');
    $('auth-screen')?.classList.add('grid');
    $('account-info')?.classList.add('hidden');
    $('logout-btn')?.classList.add('hidden');
    $('role-badge')?.classList.add('hidden');
    removeAdminPanel();
    if ($('workspace')) $('workspace').className = 'grid grid-cols-1 gap-6';
    if ($('mobile-panel')) $('mobile-panel').className = 'flex justify-center';
  }
  applyViewMode();

  await loadSupabaseData();
  hideConfigUI();
}

async function connectSupabase(url, key, notify = true) {
  try {
    if (!window.supabase) throw new Error('Supabase library failed to load');
    if (state.realtimeChannel && state.supabase) {
      state.supabase.removeChannel(state.realtimeChannel);
    }
    state.authSubscription?.data?.subscription?.unsubscribe?.();
    state.authSubscription?.unsubscribe?.();

    state.supabase = window.supabase.createClient(url, key, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true
      }
    });
    state.configured = true;
    routeGuide.loadedIds = null;
    renderRouteGuide();
    localStorage.setItem('voltsync_url', url);
    localStorage.setItem('voltsync_key', key);

    state.authSubscription = state.supabase.auth.onAuthStateChange((_event, session) => {
      state.sessionLoad = applySessionState(session);
    });

    const { data: { session } } = await state.supabase.auth.getSession();
    state.sessionLoad = applySessionState(session);
    await state.sessionLoad;

    subscribeRealtime();
    hideConfigUI();
    if (notify) toast('Connected to Supabase');
  } catch (error) {
    toast(error.message, 'error');
    setDemoMode();
  }
}

async function connectProductionSupabase(url, key) {
  await connectSupabase(url, key, true);
}

async function loadSupabaseData() {
  if (!state.configured || !state.supabase) return;
  const sb = state.supabase;
  const requestedUserId = state.session?.user?.id || null;
  const isAdmin = hasOwnerAdminAccess();

  const profilesRequest = state.session
    ? sb.from('profiles').select('id,email,full_name,phone,role,paid_balance,total_sessions,created_at').order('full_name')
    : Promise.resolve({ data: [], error: null });

  let sessionsQuery = state.session ? sb.from('sessions').select('*') : null;
  if (sessionsQuery && !isAdmin) {
    sessionsQuery = sessionsQuery.eq('user_id', state.session.user.id);
  }
  const sessionsRequest = sessionsQuery
    ? sessionsQuery.order('started_at', { ascending: false }).limit(isAdmin ? 500 : 100)
    : Promise.resolve({ data: [], error: null });

  const paymentsRequest = state.session
    ? sb.from('easypaisa_payment_requests').select('*').order('created_at', { ascending: false }).limit(isAdmin ? 200 : 20)
    : Promise.resolve({ data: [], error: null });

  const [chargers, settings, profiles, sessions, payments] = await Promise.all([
    sb.from('stations').select('*').order('id'),
    sb.from('system_settings').select('*').eq('id', 1).maybeSingle(),
    profilesRequest,
    sessionsRequest,
    paymentsRequest
  ]);

  if (requestedUserId !== (state.session?.user?.id || null)) return;

  if (chargers.error) {
    routeGuide.loadedIds = null;
    toast(`Stations could not be loaded: ${chargers.error.message}`, 'error');
  } else {
    routeGuide.loadedIds = new Set((chargers.data || []).map(station => station.id));
    if (chargers.data?.length) state.chargers = chargers.data.map(withRegisteredStationDetails);
  }

  if (settings.error) toast(`Tariff could not be loaded: ${settings.error.message}`, 'error');
  else if (settings.data?.unit_rate_pkr != null) state.tariff = Number(settings.data.unit_rate_pkr);

  if (profiles.error) {
    toast(`Profiles could not be loaded: ${profiles.error.message}`, 'error');
  } else if (profiles.data) {
    state.users = profiles.data;
    const ownProfile = profiles.data.find(profile => profile.id === requestedUserId);
    if (ownProfile) state.profile = ownProfile;
    updateHeaderDisplay();
  }

  if (sessions.error) toast(`Charging sessions could not be loaded: ${sessions.error.message}`, 'error');
  else if (sessions.data) state.sessions = sessions.data;

  if (payments.error) {
    state.paymentRequests = [];
    toast(`Payment history is unavailable: ${payments.error.message}`, 'error');
  } else if (payments.data) {
    state.paymentRequests = payments.data;
  }

  syncActiveSession();
  renderAll();
}

function subscribeRealtime() {
  if (!state.configured || !state.supabase) return;
  if (state.realtimeChannel) {
    state.supabase.removeChannel(state.realtimeChannel);
  }
  state.realtimeChannel = state.supabase
    .channel(REALTIME_CHANNEL_NAME)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'stations' }, payload => {
      upsertRealtime('stations', payload);
      consoleLog({ table: 'stations', event: payload.eventType, row: payload.new || payload.old }, 'IN');
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'sessions' }, payload => {
      upsertRealtime('sessions', payload);
      consoleLog({ table: 'sessions', event: payload.eventType, row: payload.new || payload.old }, 'IN');
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'profiles' }, payload => {
      upsertRealtime('profiles', payload);
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'easypaisa_payment_requests' }, payload => {
      upsertPaymentRequest(payload);
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'system_settings' }, payload => {
      if (payload.new?.unit_rate_pkr != null) state.tariff = Number(payload.new.unit_rate_pkr);
      renderAll();
      consoleLog({ table: 'system_settings', unit_rate_pkr: payload.new?.unit_rate_pkr }, 'IN');
    })
    .subscribe(status => consoleLog({ channel: REALTIME_CHANNEL_NAME, status }, 'IN'));
}

function upsertRealtime(table, payload) {
  if (table === 'stations') {
    if (payload.eventType === 'DELETE') {
      state.chargers = state.chargers.filter(x => x.id !== payload.old.id);
      routeGuide.loadedIds?.delete(payload.old.id);
    } else if (payload.new) {
      const i = state.chargers.findIndex(x => x.id === payload.new.id);
      if (i >= 0) state.chargers[i] = withRegisteredStationDetails({ ...state.chargers[i], ...payload.new });
      else state.chargers.push(withRegisteredStationDetails(payload.new));
      routeGuide.loadedIds?.add(payload.new.id);
    }
  }
  if (table === 'sessions') {
    if (payload.eventType === 'INSERT' && payload.new) {
      const exists = state.sessions.some(x => x.id === payload.new.id);
      if (!exists) state.sessions.unshift(payload.new);
    } else if (payload.eventType === 'DELETE' && payload.old) {
      state.sessions = state.sessions.filter(x => x.id !== payload.old.id);
    } else if (payload.new) {
      const i = state.sessions.findIndex(x => x.id === payload.new.id);
      if (i >= 0) state.sessions[i] = { ...state.sessions[i], ...payload.new };
      else state.sessions.unshift(payload.new);
    }
    syncActiveSession();
  }
  if (table === 'profiles' && payload.new?.id === state.session?.user?.id) {
    state.profile = payload.new;
    const idx = state.users.findIndex(u => u.id === payload.new.id);
    if (idx >= 0) state.users[idx] = payload.new;
    else state.users.push(payload.new);
  }
  renderAll();
}

function syncActiveSession() {
  const active = state.sessions.find(
    session => session.user_id === state.session?.user?.id && session.status === 'active'
  );
  state.activeDbSession = active || null;
  state.charging = Boolean(active);
  if (active) {
    state.selectedChargerId = active.station_id;
    state.sessionBudget = Number(active.budget_pkr || 0);
    state.sessionUnitRate = Number(active.unit_rate_pkr || 0);
    const parsedStart = parseTimestampMs(active.started_at);
    const serverDur = Math.max(0, Number(active.duration_seconds || 0));
    if (parsedStart !== null) {
      state.startedAt = parsedStart > Date.now() ? Date.now() - serverDur * 1000 : parsedStart;
    } else {
      state.startedAt = Date.now() - serverDur * 1000;
    }
    if (state.autoStopSessionId !== active.id) state.autoStopSessionId = null;
  } else {
    state.sessionBudget = 0;
    state.sessionUnitRate = 0;
    state.startedAt = null;
    state.autoStopSessionId = null;
  }
}

function upsertPaymentRequest(payload) {
  const request = payload.new || payload.old;
  if (!request) return;
  if (payload.eventType === 'DELETE') {
    state.paymentRequests = (state.paymentRequests || []).filter(item => item.id !== request.id);
  } else {
    state.paymentRequests = state.paymentRequests || [];
    const index = state.paymentRequests.findIndex(item => item.id === request.id);
    if (index >= 0) state.paymentRequests[index] = { ...state.paymentRequests[index], ...request };
    else state.paymentRequests.unshift(request);
  }
  renderPaymentRequests();
}

function bindUI() {
  $('sound-toggle')?.addEventListener('click', toggleSound);
  syncSoundToggle();
  $('auth-login-tab')?.addEventListener('click', () => setAuthMode('login'));
  $('auth-signup-tab')?.addEventListener('click', () => setAuthMode('signup'));
  document.querySelectorAll('.view-mode-btn').forEach(btn => {
    btn.addEventListener('click', () => applyViewMode(btn.dataset.mode));
  });
  document.querySelectorAll('.mobile-nav-btn').forEach(btn => {
    btn.addEventListener('click', () => switchMobileTab(btn.dataset.tab));
  });

  if ($('close-config')) {
    $('close-config').onclick = hideConfigUI;
  }
  if ($('save-config')) {
    $('save-config').onclick = () => {
      const url = $('supabase-url')?.value.trim();
      const key = $('supabase-key')?.value.trim();
      if (!url || !key) return toast('URL and anon key are required', 'error');
      connectProductionSupabase(url, key);
    };
  }
  if ($('clear-config')) {
    $('clear-config').onclick = () => {
      localStorage.removeItem('voltsync_url');
      localStorage.removeItem('voltsync_key');
      if ($('supabase-url')) $('supabase-url').value = '';
      if ($('supabase-key')) $('supabase-key').value = '';
      hideConfigUI();
      setDemoMode();
    };
  }

  if ($('auth-form')) $('auth-form').onsubmit = handleAuthSubmit;
  if ($('logout-btn')) $('logout-btn').onclick = handleLogout;
  if ($('toggle-charge')) $('toggle-charge').onclick = toggleCharging;
  if ($('payment-form')) $('payment-form').onsubmit = submitEasypaisaPayment;
  if ($('payment-amount')) $('payment-amount').onchange = syncPaymentAmount;
  if ($('payment-custom-amount')) $('payment-custom-amount').oninput = syncPaymentAmount;
  if ($('payment-review-list')) $('payment-review-list').onclick = handleAdminPaymentReview;
  if ($('copy-easypaisa-number')) $('copy-easypaisa-number').onclick = copyEasypaisaNumber;

  document.querySelectorAll('[data-pill-select]').forEach(pill => {
    pill.onclick = () => {
      const select = $(pill.dataset.pillSelect);
      if (!select || select.disabled || select.value === pill.dataset.pillValue) return;
      select.value = pill.dataset.pillValue;
      select.dispatchEvent(new Event('change'));
      syncPillGroups();
    };
  });

  if ($('budget-select')) {
    $('budget-select').onchange = () => {
      const isCustom = $('budget-select').value === 'custom';
      $('custom-budget-wrap')?.classList.toggle('hidden', !isCustom);
      if (!isCustom && $('custom-budget')) $('custom-budget').value = '';
      updateBudgetHint();
    };
  }
  if ($('custom-budget')) $('custom-budget').oninput = updateBudgetHint;
  if ($('change-charger')) $('change-charger').onclick = () => switchMobileTab('scan');
  if ($('open-camera')) $('open-camera').onclick = toggleCameraScanner;

  if ($('update-tariff')) $('update-tariff').onclick = updateTariff;
  if ($('add-charger')) $('add-charger').onclick = addCharger;
  if ($('clear-console')) $('clear-console').onclick = () => { if ($('console')) $('console').replaceChildren(); };
  if ($('close-qr')) {
    $('close-qr').onclick = () => {
      $('qr-modal')?.classList.add('hidden');
      $('qr-modal')?.classList.remove('grid');
    };
  }
  if ($('print-qr')) {
    $('print-qr').onclick = () => {
      const qrContainer = $('qr-code');
      const qrImage = qrContainer?.querySelector('img')?.src || qrContainer?.querySelector('canvas')?.toDataURL('image/png');
      if (!qrImage) return toast('QR code not ready. Please try again.', 'error');
      const printWindow = window.open('', '_blank');
      if (printWindow) {
        const title = escapeHtml($('qr-modal-title')?.textContent || 'QR Code');
        const details = escapeHtml($('qr-modal-code')?.textContent || '');
        printWindow.document.write(`
          <!DOCTYPE html>
          <html>
          <head>
            <title>${title}</title>
            <style>
              body { font-family: Arial, sans-serif; padding: 20px; }
              h1 { font-size: 18px; margin: 0 0 10px; }
              p { margin: 5px 0; font-size: 12px; }
              .qr-container { text-align: center; margin: 20px 0; }
            </style>
          </head>
          <body>
            <h1>${title}</h1>
            <p>${details}</p>
            <div class="qr-container"><img src="${escapeHtml(qrImage)}" alt="Charging station QR code"></div>
          </body>
          </html>
        `);
        printWindow.document.close();
        setTimeout(() => printWindow.print(), 250);
      } else {
        toast('Allow pop-ups to print the QR code.', 'error');
      }
    };
  }
  if ($('download-qr')) {
    $('download-qr').onclick = () => {
      const qrContainer = $('qr-code');
      const canvas = qrContainer?.querySelector('canvas');
      if (canvas) {
        const link = document.createElement('a');
        link.href = canvas.toDataURL('image/png');
        link.download = `${state.currentQrId || 'qr-code'}.png`;
        link.click();
      } else {
        toast('QR code not ready. Please try again.', 'error');
      }
    };
  }
}

function setAuthMode(mode) {
  state.authMode = mode;
  const signup = mode === 'signup';
  $('signup-fields')?.classList.toggle('hidden', !signup);
  for (const [id, active] of [['auth-login-tab', !signup], ['auth-signup-tab', signup]]) {
    const button = $(id);
    if (!button) continue;
    button.classList.toggle('bg-emerald-500', active);
    button.classList.toggle('text-slate-950', active);
    button.classList.toggle('font-bold', active);
    button.classList.toggle('text-slate-400', !active);
    button.setAttribute('aria-pressed', String(active));
  }
  if ($('auth-submit')) $('auth-submit').textContent = signup ? 'Sign Up' : 'Log In';
  if ($('auth-password')) $('auth-password').autocomplete = signup ? 'new-password' : 'current-password';
  if ($('auth-message')) $('auth-message').textContent = '';
}

async function handleAuthSubmit(event) {
  event.preventDefault();
  if (!state.configured || !state.supabase) {
    return toast('Supabase is not configured yet.', 'error');
  }
  const email = $('auth-email')?.value.trim() || '';
  const password = $('auth-password')?.value || '';
  if (!email || !password) return toast('Email and password are required.', 'error');

  const submitBtn = $('auth-submit');
  if (submitBtn) submitBtn.disabled = true;
  try {
    if (state.authMode === 'signup') {
      const fullName = $('auth-name')?.value.trim() || '';
      const phone = $('auth-phone')?.value.trim() || '';
      const { error } = await state.supabase.auth.signUp({
        email,
        password,
        options: {
          emailRedirectTo: AUTH_REDIRECT_URL,
          data: { full_name: fullName, phone }
        }
      });
      if (error) throw error;
      toast('Account created. Check your email if confirmation is enabled.');
    } else {
      const { error } = await state.supabase.auth.signInWithPassword({ email, password });
      if (error) throw error;
      toast('Signed in successfully.');
    }
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

async function handleLogout() {
  if (!state.supabase) return setDemoMode();
  const { error } = await state.supabase.auth.signOut();
  if (error) return toast(error.message, 'error');
  await applySessionState(null);
  toast('Signed out');
}

function switchMobileTab(tab) {
  const openingRouteGuide = tab === 'scan' && $('tab-scan')?.classList.contains('hidden');
  if (tab !== 'scan') closeCameraScanner();
  document.querySelectorAll('.mobile-tab').forEach(el => el.classList.add('hidden'));
  $('tab-' + tab)?.classList.remove('hidden');
  document.querySelectorAll('.mobile-nav-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  if (openingRouteGuide) refreshRouteLocation();
}

function switchUser(id) {
  if (!requireAdmin()) return;
  state.activeUserId = id;
  const user = getActiveUser();
  if ($('user-avatar') && user) {
    $('user-avatar').textContent = user.initials || initials(user.full_name || 'U');
  }
  updateHeaderDisplay();
  renderWallet();
  renderHistory();
}

function getActiveUser() {
  return (
    state.users.find(u => u.id === state.session?.user?.id) ||
    state.users.find(u => u.id === state.activeUserId) ||
    state.profile ||
    null
  );
}

function updateHeaderDisplay() {
  const user = getActiveUser();
  if (!user) return;
  
  // Update mobile panel display name
  if ($('app-user-name')) {
    const displayName = state.isAdmin ? 'Mir Hamid Khan' : (user.full_name || user.email?.split('@')[0] || 'User');
    $('app-user-name').textContent = displayName;
  }
  if ($('app-user-email')) {
    $('app-user-email').textContent = user.email || 'EV Driver • Verified';
  }
  
  // Update header account name  
  if ($('account-name')) {
    const displayName = state.isAdmin ? 'Mir Hamid Khan' : (user.full_name || user.email?.split('@')[0] || 'User');
    $('account-name').textContent = displayName;
  }
}

function renderAll() {
  renderChargerList();
  renderRouteGuide();
  renderAdmin();
  renderWallet();
  renderMeter();
  renderHistory();
  renderPaymentRequests();
  updateHeaderDisplay();
}

function renderWallet() {
  const u = getActiveUser();
  if ($('wallet')) $('wallet').textContent = 'Rs. ' + fmt(u?.paid_balance || 0);
  updateBudgetHint();
  if (state.profile && $('account-wallet')) {
    $('account-wallet').textContent = 'Rs. ' + fmt(state.profile.paid_balance || 0);
  }
}

function readBudgetAmount() {
  const selectEl = $('budget-select');
  if (!selectEl) return null;
  const selected = selectEl.value;
  if (!selected) return null;
  const raw = selected === 'custom' ? $('custom-budget')?.value : selected;
  if (raw === '' || raw == null) return null;
  const amount = Number(raw);
  if (!Number.isFinite(amount) || amount < 0.01) {
    return null;
  }
  // Check if amount has at most 2 decimal places
  const cents = Math.round(amount * 100);
  if (Math.abs(cents - amount * 100) > 0.01) {
    return null;
  }
  return roundMoney(amount);
}

function updateBudgetHint() {
  const user = getActiveUser();
  const balance = roundMoney(Number(user?.paid_balance || 0));
  const budget = readBudgetAmount();
  if ($('budget-wallet')) $('budget-wallet').textContent = `Available: Rs. ${fmt(balance)}`;
  if (!$('budget-help')) return;
  if (!budget) {
    $('budget-help').textContent = $('budget-select')?.value === 'custom'
      ? 'Enter a valid amount of at least Rs. 0.01.'
      : 'Choose a budget before starting.';
    return;
  }
  if (budget > balance) {
    $('budget-help').textContent = 'Budget exceeds your current wallet balance.';
    return;
  }
  const rate = Number(state.tariff);
  $('budget-help').textContent = rate > 0
    ? `Cap: Rs. ${fmt(budget)} • about ${fmtEnergy(budget / rate)} kWh at Rs. ${fmt(rate)}/kWh`
    : `Cap: Rs. ${fmt(budget)}`;
}

const chargerOnlineStatuses = new Map();

function renderChargerList() {
  const list = $('charger-list');
  if (!list) return;
  const chargers = state.chargers || [];
  chargerOnlineStatuses.clear();
  list.innerHTML = chargers.map(c => {
    const status = chargerDisplayStatus(c);
    chargerOnlineStatuses.set(c.id, status);
    const unavailable = status === 'Offline' || status === 'Disabled' || status === 'Online (demo)';
    const color = status === 'Charging' ? 'text-emerald-400' : unavailable ? 'text-slate-500' : 'text-cyan-400';
    return `<button data-charge-id="${escapeHtml(c.id)}" class="charger-row w-full text-left bg-slate-900/90 border border-slate-800 hover:border-emerald-500/40 rounded-xl p-3 flex justify-between items-center ${unavailable ? 'opacity-60' : ''}"><div><div class="flex gap-2"><span class="font-mono text-xs font-bold text-emerald-400">${escapeHtml(c.id)}</span><span class="status-badge text-[10px] ${color}">${status}</span></div><div class="text-xs font-semibold mt-1">${escapeHtml(c.name)}</div><div class="text-[10px] text-slate-400">${escapeHtml(c.location)} • ${fmt(state.tariff)} PKR/kWh</div></div><span class="text-slate-500">›</span></button>`;
  }).join('') || '<p class="text-xs text-slate-500">No chargers configured</p>';

  document.querySelectorAll('.charger-row').forEach(btn => {
    btn.onclick = () => selectCharger(btn.dataset.chargeId);
  });
}

function isChargerOnline(charger) {
  if (!charger || charger.status === 'offline' || charger.status === 'disabled') return false;
  if (!state.configured) return true;
  const seenAt = parseTimestampMs(charger.device_last_seen_at || '');
  return seenAt !== null && Date.now() - seenAt < 15000;
}

function chargerDisplayStatus(charger) {
  if (charger.status === 'disabled') return 'Disabled';
  if (isChargerOnline(charger)) return charger.status === 'charging' ? 'Charging' : 'Available';
  const updatedAt = parseTimestampMs(charger.updated_at || '');
  const age = updatedAt === null ? -1 : Date.now() - updatedAt;
  if (state.configured && charger.id === 'CHG-001' && charger.status === 'online'
      && age >= 0 && age < 15000) return 'Online (demo)';
  return 'Offline';
}

let qrScannerStart = null;
let qrScannerClose = null;

async function toggleCameraScanner() {
  if (qrScannerClose) return;
  if (state.qrScanner) return closeCameraScanner();
  const box = $('qr-reader');
  if (!box) return;
  if (typeof Html5Qrcode === 'undefined') {
    return toast('Camera scanner failed to load. Select a charger from the list below.', 'error');
  }
  if (!window.isSecureContext) {
    return toast('Camera needs a secure (HTTPS) page. Select a charger from the list below.', 'error');
  }
  const scanner = new Html5Qrcode('qr-reader');
  state.qrScanner = scanner;
  box.classList.remove('hidden');
  if ($('open-camera')) $('open-camera').textContent = 'Close Camera';
  try {
    qrScannerStart = scanner.start(
      { facingMode: 'environment' },
      { fps: 10, qrbox: 220 },
      text => handleCameraScan(scanner, text),
      () => {}
    );
    await qrScannerStart;
  } catch {
    await closeCameraScanner();
    toast('Camera unavailable or permission blocked. Select a charger from the list below.', 'error');
  } finally {
    qrScannerStart = null;
  }
}

async function closeCameraScanner() {
  if (qrScannerClose) return qrScannerClose;
  const scanner = state.qrScanner;
  state.qrScanner = null;
  const starting = qrScannerStart;
  const button = $('open-camera');
  if (button) button.disabled = true;
  qrScannerClose = (async () => {
    if (scanner) {
      if (starting) {
        try { await starting; } catch (error) { console.warn('Camera start failed:', error); }
      }
      try {
        if (scanner.isScanning) await scanner.stop();
        scanner.clear();
      } catch (error) {
        console.warn('Camera stop failed:', error);
      }
    }
    $('qr-reader')?.classList.add('hidden');
    if (button) button.textContent = 'Open Camera to Scan QR';
  })();
  try {
    await qrScannerClose;
  } finally {
    qrScannerClose = null;
    if (button) button.disabled = false;
  }
}

async function handleCameraScan(scanner, text) {
  if (state.qrScanner !== scanner) return;
  await closeCameraScanner();
  const id = parseScannedStationId(text);
  const charger = state.chargers.find(c => c.id.toUpperCase() === id);
  if (!charger) {
    if (isEasypaisaPaymentQr(text)) return toast(EASYPAISA_PAYMENT_QR_MESSAGE, 'info', 9000);
    return toast(`Unrecognized charger QR${id ? ': ' + id : ''}`, 'error');
  }
  selectCharger(charger.id);
}

const EASYPAISA_PAYMENT_QR_MESSAGE = 'This is an Easypaisa Payment QR. Open your Easypaisa app to scan & pay, then enter your TID below. To start charging, scan the Charger Box QR (e.g. CHG-001).';

// EMVCo payment payloads start with "000201"; Easypaisa/Raast payloads name the provider.
function isEasypaisaPaymentQr(text) {
  const raw = String(text || '').trim();
  return raw.startsWith('000201') || /easypaisa|raast/i.test(raw);
}

// Charger QR codes encode station_id or the older charger_id; plain IDs are also accepted.
function parseScannedStationId(text) {
  const raw = String(text || '').trim();
  try {
    const data = JSON.parse(raw);
    if (data && (data.station_id || data.charger_id)) return String(data.station_id || data.charger_id).trim().toUpperCase();
  } catch {
    // Not JSON; fall through to plain text.
  }
  return raw.toUpperCase();
}

function selectCharger(id) {
  if (state.charging) return toast('Stop the active session before changing chargers', 'error');
  const c = state.chargers.find(x => x.id === id);
  if (!c) return;
  if (c.status === 'disabled' || !isChargerOnline(c)) return toast('This charger is not available', 'error');
  state.selectedChargerId = id;
  if ($('app-charger-code')) $('app-charger-code').textContent = c.id;
  if ($('app-charger-name')) $('app-charger-name').textContent = c.name;
  if ($('app-charger-loc')) $('app-charger-loc').textContent = `${c.location} • ${fmt(state.tariff)} PKR/kWh`;
  switchMobileTab('charge');
}

const SOUND_PREF_KEY = 'voltsync_sound';
const SOUND_COOLDOWN_MS = 900;
const SOUND_PATTERNS = {
  entry: [
    { freq: 523.25, start: 0, dur: 0.35, type: 'sine', peak: 0.05 },
    { freq: 783.99, start: 0.12, dur: 0.45, type: 'sine', peak: 0.045 }
  ],
  start: [
    { freq: 392, start: 0, dur: 0.9, type: 'sine', peak: 0.035 },
    { freq: 587.33, start: 0.08, dur: 0.85, type: 'triangle', peak: 0.02 },
    { freq: 783.99, start: 0.16, dur: 0.75, type: 'sine', peak: 0.022 }
  ],
  stop: [
    { freq: 659.25, start: 0, dur: 0.22, type: 'sine', peak: 0.06 },
    { freq: 440, start: 0.14, dur: 0.45, type: 'sine', peak: 0.05 }
  ]
};
let audioCtx = null;
const lastSoundAt = {};

function isSoundEnabled() {
  return localStorage.getItem(SOUND_PREF_KEY) !== 'off';
}

function getAudioContext() {
  if (audioCtx) return audioCtx;
  const Ctor = window.AudioContext || window.webkitAudioContext;
  if (!Ctor) return null;
  try { audioCtx = new Ctor(); } catch { audioCtx = null; }
  return audioCtx;
}

function playTone(ctx, { freq, start, dur, type, peak }) {
  const t0 = ctx.currentTime + start;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.exponentialRampToValueAtTime(peak, t0 + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(gain).connect(ctx.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.02);
}

function playSoundNow(ctx, kind) {
  lastSoundAt[kind] = Date.now();
  SOUND_PATTERNS[kind].forEach(note => playTone(ctx, note));
}

// Plays a synthesized chime. Silently no-ops when muted, unsupported, or blocked by autoplay policy.
function playSound(kind) {
  if (!isSoundEnabled() || !SOUND_PATTERNS[kind]) return;
  if (Date.now() - (lastSoundAt[kind] || 0) < SOUND_COOLDOWN_MS) return;
  const ctx = getAudioContext();
  if (!ctx) return;
  if (ctx.state === 'running') return playSoundNow(ctx, kind);
  ctx.resume?.().then(() => {
    if (ctx.state === 'running') playSoundNow(ctx, kind);
  }).catch(() => {});
}

// Browsers block audio until a user gesture, so the entry chime waits for the first tap or key press.
function armEntrySoundOnGesture() {
  const arm = () => {
    window.removeEventListener('pointerdown', arm, true);
    window.removeEventListener('keydown', arm, true);
    if (!lastSoundAt.entry) playSound('entry');
  };
  window.addEventListener('pointerdown', arm, true);
  window.addEventListener('keydown', arm, true);
}


function syncSoundToggle() {
  const btn = $('sound-toggle');
  if (!btn) return;
  const on = isSoundEnabled();
  btn.textContent = on ? '🔊 Sound' : '🔇 Muted';
  btn.setAttribute('aria-pressed', String(on));
  btn.title = on ? 'Mute sound effects' : 'Unmute sound effects';
}

function toggleSound() {
  localStorage.setItem(SOUND_PREF_KEY, isSoundEnabled() ? 'off' : 'on');
  syncSoundToggle();
}

const CHARGE_FX_MS = { connect: 850, unplug: 720 };
let chargeFxTimer = null;

// Clears only the animation class and timer; the status text (data-state) is left for settleChargeFx/resetChargeFx.
function clearChargeFx() {
  clearTimeout(chargeFxTimer);
  chargeFxTimer = null;
  const fx = $('charge-fx');
  if (fx) fx.classList.remove('is-connect', 'is-unplug');
}

function resetChargeFx() {
  clearChargeFx();
  const fx = $('charge-fx');
  if (fx) fx.dataset.state = '';
}

function playChargeFx(kind) {
  const fx = $('charge-fx');
  if (!fx) return;
  const kindKey = kind === 'unplug' ? 'unplug' : 'connect';
  const ms = CHARGE_FX_MS[kindKey];
  clearChargeFx();
  void fx.offsetWidth;
  fx.style.setProperty('--fx-ms', `${ms}ms`);
  fx.dataset.state = kindKey;
  fx.classList.add(kindKey === 'unplug' ? 'is-unplug' : 'is-connect');
  chargeFxTimer = setTimeout(clearChargeFx, ms + 50);
}

function settleChargeFx(finalState) {
  clearChargeFx();
  const fx = $('charge-fx');
  if (fx) fx.dataset.state = finalState === 'stopped' ? 'stopped' : 'started';
}

async function toggleCharging() {
  if (!state.configured || !state.session?.user) {
    return toast('Sign in to a configured Supabase project before charging.', 'error');
  }
  const c = state.chargers.find(x => x.id === state.selectedChargerId);
  if (!c) return;
  if (state.charging) return stopCharging('User stopped session');
  if (c.status === 'disabled' || !isChargerOnline(c) || c.status === 'charging') {
    return toast('Charger unavailable.', 'error');
  }
  const budget = readBudgetAmount();
  const balance = roundMoney(Number(getActiveUser()?.paid_balance || 0));
  if (!budget) return toast('Choose a valid charging budget first', 'error');
  if (budget > balance) return toast('Budget exceeds your verified paid balance.', 'error');

  if ($('toggle-charge')) $('toggle-charge').disabled = true;
  playChargeFx('connect');
  try {
    const { error } = await state.supabase.rpc('start_charging_session', {
      p_station_id: c.id,
      p_budget_pkr: budget
    });
    if (error) throw error;
    settleChargeFx('started');
    playSound('start');
    await loadSupabaseData();
    if ($('payment-message')) $('payment-message').textContent = '';
    toast(`Charging started with a maximum spend of Rs. ${fmt(budget)}.`);
  } catch (error) {
    resetChargeFx();
    toast(error.message, 'error');
  } finally {
    if ($('toggle-charge')) $('toggle-charge').disabled = false;
    renderChargingControls();
  }
}

async function stopCharging(reason, notification = null) {
  const session = state.activeDbSession;
  if (!session || !state.configured || state.settlingSessionId === session.id) return;
  playChargeFx('unplug');
  state.settlingSessionId = session.id;
  if ($('toggle-charge')) $('toggle-charge').disabled = true;
  try {
    const { data, error } = await state.supabase.rpc('complete_charging_session', {
      p_station_id: session.station_id,
      p_reason: reason || 'User stopped session'
    });
    if (error) throw error;
    settleChargeFx('stopped');
    playSound('stop');
    await loadSupabaseData();
    const billed = Number(data?.bill_pkr || 0);
    toast(notification || `Charging stopped • Rs. ${fmt(billed)} used; unused balance returned.`);
  } catch (error) {
    resetChargeFx();
    toast(error.message, 'error');
  } finally {
    if (state.settlingSessionId === session.id) state.settlingSessionId = null;
    if ($('toggle-charge')) $('toggle-charge').disabled = false;
    renderChargingControls();
  }
}

function renderMeter() {
  const chargers = state.chargers || [];
  const c = chargers.find(x => x.id === state.selectedChargerId) || chargers[0];
  if (!c) return;

  const serverDuration = Math.max(0, Number(state.activeDbSession?.duration_seconds || 0));
  const localElapsed = state.startedAt != null
    ? Math.max(0, Math.floor((Date.now() - state.startedAt) / 1000))
    : 0;
  const elapsed = state.activeDbSession ? Math.max(0, Math.max(serverDuration, localElapsed)) : 0;

  const rawVoltage = Number.isFinite(Number(c.voltage)) ? Math.max(0, Number(c.voltage)) : 0;
  const rawCurrent = Number.isFinite(Number(c.current)) ? Math.max(0, Number(c.current)) : 0;
  // While charging, the demo profile is shown even when the charger is disconnected or offline.
  const demo = state.activeDbSession ? advanceDemoCharge(state.activeDbSession.id, elapsed) : null;
  const voltage = demo ? demo.voltage : rawVoltage;
  const current = demo ? demo.current : rawCurrent;
  const serverKwh = Number.isFinite(Number(c.current_kwh)) ? Math.max(0, Number(c.current_kwh)) : 0;
  const kwh = demo ? Math.max(serverKwh, demo.kwh) : serverKwh;
  const powerKw = demo
    ? demo.powerKw
    : c.power_kw != null && Number.isFinite(Number(c.power_kw))
      ? Math.max(0, Number(c.power_kw))
      : (voltage * current) / 1000;

  if ($('session-duration')) $('session-duration').textContent = secondsToHMS(elapsed);
  if ($('battery-pct')) $('battery-pct').textContent = String(VEHICLE_BATTERY_DISPLAY_PCT);
  if ($('battery-unit')) $('battery-unit').classList.remove('hidden');
  if ($('battery-bar')) $('battery-bar').style.width = VEHICLE_BATTERY_DISPLAY_PCT + '%';
  if ($('voltage')) $('voltage').textContent = fmt(voltage) + ' V';
  if ($('current')) $('current').textContent = fmt(current) + ' A';
  if ($('kwh')) $('kwh').textContent = fmtEnergy(kwh) + ' kWh';

  const tariff = Number(state.tariff || 0);
  const bill = state.activeDbSession
    ? Math.max(0, Number(state.activeDbSession.total_bill_pkr || 0), kwh * tariff)
    : Math.max(0, kwh * tariff);
  if ($('bill')) $('bill').textContent = 'Rs. ' + fmt(bill);
  if ($('power')) $('power').textContent = fmt(powerKw) + ' kW';

  const telemetryStatus = $('telemetry-status');
  if (telemetryStatus) {
    const hasTelemetry = rawVoltage > 0 && isChargerOnline(c);
    telemetryStatus.classList.toggle('hidden', !state.activeDbSession);
    telemetryStatus.textContent = state.activeDbSession
      ? (hasTelemetry ? 'Live charger telemetry received.' : 'Waiting for trusted charger telemetry.')
      : '';
  }
  renderChargingControls();
}

function updateChargingMeter() {
  if (state.chargers.some(charger => chargerOnlineStatuses.get(charger.id) !== chargerDisplayStatus(charger))) {
    renderChargerList();
  }
  if (!state.activeDbSession) return;
  renderMeter();
  const chargers = state.chargers || [];
  const charger = chargers.find(item => item.id === state.activeDbSession.station_id);
  const batteryPct = parseBatteryPct(charger?.battery_pct);
  if (batteryPct !== null && batteryPct >= 100 && state.autoStopSessionId !== state.activeDbSession.id) {
    state.autoStopSessionId = state.activeDbSession.id;
    void stopCharging('Battery reached 100%');
  }
}

function renderChargingControls() {
  const active = state.activeDbSession;
  const btn = $('toggle-charge');
  const fx = $('charge-fx');
  // A "started" message is stale once the session ends remotely; settling sessions keep their message.
  if (fx && !active && !state.settlingSessionId && fx.dataset.state === 'started') fx.dataset.state = '';
  if (!btn) return;
  btn.textContent = active ? '■ STOP CHARGING' : '⚡ START CHARGING';
  btn.classList.toggle('bg-red-500', Boolean(active));
  btn.classList.toggle('bg-emerald-500', !active);
  btn.classList.toggle('text-white', Boolean(active));
  btn.classList.toggle('text-slate-950', !active);
  if ($('budget-select')) $('budget-select').disabled = Boolean(active);
  if ($('custom-budget')) $('custom-budget').disabled = Boolean(active);
  if (active) {
    if ($('budget-help')) {
      $('budget-help').textContent = `Reserved: Rs. ${fmt(active.budget_pkr)} • used: Rs. ${fmt(active.total_bill_pkr)}. Remaining reserved balance is refunded when stopped.`;
    }
    if ($('app-charger-code')) $('app-charger-code').textContent = active.station_id;
  }
  syncPillGroups();
}

function secondsToHMS(s) {
  const safe = Math.max(0, Math.floor(Number(s) || 0));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const sec = safe % 60;
  return [h, m, sec].map(x => String(x).padStart(2, '0')).join(':');
}

function renderHistory() {
  const list = $('history-list');
  if (!list) return;
  const userId = state.session?.user?.id || getActiveUser()?.id;
  const sessions = (state.sessions || []).filter(s => s.user_id === userId);
  if ($('history-count')) $('history-count').textContent = sessions.length + ' Sessions';
  list.innerHTML = sessions.slice(0, 20).map(s => `<div class="bg-slate-900 border border-slate-800 rounded-xl p-3"><div class="flex justify-between"><span class="font-mono text-xs text-emerald-400">${escapeHtml(s.session_code || 'SESSION')}</span><span class="status-badge text-[10px] px-2 py-0.5 rounded-full ${s.status === 'active' ? 'bg-emerald-500/15 text-emerald-400' : 'bg-slate-800 text-slate-400'}">${escapeHtml(s.status)}</span></div><div class="mt-2 flex justify-between text-xs"><span>${escapeHtml(s.station_id || '-')}</span><b class="text-emerald-400">Rs. ${fmt(s.total_bill_pkr || 0)}</b></div><div class="mt-1 text-[10px] text-slate-400">${fmtEnergy(s.energy_kwh || 0)} kWh • ${secondsToHMS(s.duration_seconds || 0)}</div></div>`).join('') || '<div class="text-xs text-slate-500 text-center py-8">No charging sessions yet</div>';
}

function renderAdmin() {
  if (!hasOwnerAdminAccess() || !$('admin-panel')) return;
  renderAdminPaymentReview();
  const active = (state.chargers || []).filter(c => c.status === 'charging').length;
  const energy = (state.sessions || [])
    .filter(s => s.status === 'completed')
    .reduce((n, s) => n + Number(s.energy_kwh || 0), 0);
  const revenue = (state.sessions || [])
    .filter(s => s.status === 'completed')
    .reduce((n, s) => n + Number(s.total_bill_pkr || 0), 0);

  if ($('kpi-users')) $('kpi-users').textContent = fmt(state.users.length);
  if ($('kpi-boxes')) $('kpi-boxes').textContent = String(state.chargers.length);
  if ($('kpi-active')) $('kpi-active').textContent = String(active);
  if ($('kpi-energy')) $('kpi-energy').textContent = fmt(energy) + ' kWh';
  if ($('kpi-revenue')) $('kpi-revenue').textContent = 'Rs. ' + fmt(revenue);
  if ($('kpi-tariff')) $('kpi-tariff').textContent = 'Rs. ' + fmt(state.tariff);
  if ($('tariff-input') && document.activeElement !== $('tariff-input')) $('tariff-input').value = state.tariff;

  const tbody = $('telemetry-table');
  if (!tbody) return;
  tbody.innerHTML = (state.chargers || []).map(c => {
    const u = state.users.find(x => x.id === c.active_user_id);
    const st = c.status === 'charging'
      ? 'text-emerald-400'
      : c.status === 'offline' || c.status === 'disabled'
        ? 'text-slate-500'
        : 'text-cyan-400';
    const batteryVal = parseBatteryPct(c.battery_pct);
    const battery = `${Math.round(batteryVal)}%`;
    const volt = Number.isFinite(Number(c.voltage)) ? Math.max(0, Number(c.voltage)) : 0;
    const curr = Number.isFinite(Number(c.current)) ? Math.max(0, Number(c.current)) : 0;
    const pwr = c.power_kw != null && Number.isFinite(Number(c.power_kw))
      ? Math.max(0, Number(c.power_kw))
      : (volt * curr) / 1000;
    return `<tr class="border-b border-slate-800/70"><td class="p-3"><b class="font-mono text-emerald-400">${escapeHtml(c.id)}</b><div class="text-slate-500">${escapeHtml(c.name)}</div></td><td class="${st}">${escapeHtml(c.status)}</td><td class="font-mono">${fmt(volt)} V</td><td class="font-mono">${fmt(curr)} A</td><td class="font-mono">${fmt(pwr)} kW</td><td class="font-mono">${fmtEnergy(c.current_kwh)} kWh</td><td>${escapeHtml(battery)}</td><td>${escapeHtml(u?.full_name || '-')}</td><td><div class="flex flex-wrap gap-1"><button class="admin-qr px-2 py-1 rounded bg-sky-500/15 text-sky-300" data-id="${escapeHtml(c.id)}">View / Print QR</button><button class="admin-stop px-2 py-1 rounded bg-red-500/15 text-red-400" data-id="${escapeHtml(c.id)}">Stop</button><button class="admin-disable px-2 py-1 rounded bg-slate-800 text-slate-300" data-id="${escapeHtml(c.id)}">${c.status === 'disabled' ? 'Enable' : 'Disable'}</button>${c.status === 'disabled' || c.status === 'charging' ? '' : `<button class="admin-status px-2 py-1 rounded bg-slate-800 text-slate-300" data-id="${escapeHtml(c.id)}" data-status="${c.status === 'offline' ? 'online' : 'offline'}">${c.status === 'offline' ? 'Set Online' : 'Set Offline'}</button>`}</div></td></tr>`;
  }).join('') || '<tr><td colspan="9" class="p-6 text-center text-slate-500">No chargers</td></tr>';

  document.querySelectorAll('.admin-stop').forEach(b => {
    b.onclick = () => adminOverride(b.dataset.id, 'stop');
  });
  document.querySelectorAll('.admin-disable').forEach(b => {
    b.onclick = () => adminOverride(b.dataset.id, 'disable');
  });
  document.querySelectorAll('.admin-status').forEach(b => {
    b.onclick = () => adminSetStatus(b.dataset.id, b.dataset.status);
  });
  document.querySelectorAll('.admin-qr').forEach(b => {
    b.onclick = () => openQrModal(b.dataset.id);
  });
}

function openQrModal(chargerId) {
  if (!requireAdmin()) return;
  const c = state.chargers.find(x => x.id === chargerId);
  if (!c) return;
  
  state.currentQrId = c.id;
  
  // Update modal title and details
  if ($('qr-modal-title')) $('qr-modal-title').textContent = `${c.id} QR Code`;
  if ($('qr-modal-code')) $('qr-modal-code').textContent = `${c.name} • ${c.location}`;
  
  // Generate QR code with station data
  const qrContainer = $('qr-code');
  if (qrContainer) {
    qrContainer.innerHTML = '';
    const qrData = {
      station_id: c.id,
      name: c.name,
      location: c.location,
      timestamp: new Date().toISOString()
    };
    try {
      new QRCode(qrContainer, {
        text: JSON.stringify(qrData),
        width: 256,
        height: 256,
        colorDark: '#000000',
        colorLight: '#ffffff',
        correctLevel: QRCode.CorrectLevel.H
      });
    } catch (e) {
      console.error('QR code generation failed:', e);
      qrContainer.innerHTML = '<p class="text-red-400 text-xs">QR code generation failed</p>';
    }
  }
  
  if ($('qr-modal')) {
    $('qr-modal').classList.remove('hidden');
    $('qr-modal').classList.add('grid');
  }
}

async function updateTariff() {
  if (!requireAdmin()) return;
  const value = Number($('tariff-input')?.value);
  if (!Number.isFinite(value) || value <= 0) return toast('Enter a valid tariff', 'error');
  const { error } = await state.supabase
    .from('system_settings')
    .update({ unit_rate_pkr: value, updated_at: new Date().toISOString() })
    .eq('id', 1);
  if (error) return toast(error.message, 'error');
  state.tariff = value;
  renderAll();
  consoleLog({ command: 'SET_TARIFF', unit_rate_pkr: value }, 'OUT');
  toast('Tariff updated');
}

async function addCharger() {
  if (!requireAdmin()) return;
  const id = $('new-charger-id')?.value.trim().toUpperCase() || '';
  const name = $('new-charger-name')?.value.trim() || '';
  const location = $('new-charger-location')?.value.trim() || '';
  if (!/^CHG-[0-9]+$/.test(id) || !name || !location) return toast('Enter valid charger details', 'error');
  const { error } = await state.supabase.from('stations').insert({
    id,
    name,
    location,
    status: 'online',
    voltage: 0,
    current: 0,
    power_kw: 0,
    current_kwh: 0,
    battery_pct: 1
  });
  if (error) return toast(error.message, 'error');
  if ($('new-charger-id')) $('new-charger-id').value = '';
  if ($('new-charger-name')) $('new-charger-name').value = '';
  if ($('new-charger-location')) $('new-charger-location').value = '';
  await loadSupabaseData();
  consoleLog({ command: 'PROVISION', charger_id: id, name, location }, 'OUT');
  toast(id + ' registered');
}

async function adminSetStatus(id, status) {
  if (!requireAdmin()) return;
  if (!['online', 'offline'].includes(status)) return toast('Unknown station status.', 'error');
  const c = state.chargers.find(x => x.id === id);
  if (!c) return;
  if (c.status === 'charging' || c.status === 'disabled') return toast('Stop the session or enable the station first.', 'error');
  const { error } = await state.supabase.from('stations').update({ status }).eq('id', id);
  if (error) return toast(error.message, 'error');
  await loadSupabaseData();
}

async function adminOverride(id, action) {
  if (!requireAdmin()) return;
  const c = state.chargers.find(x => x.id === id);
  if (!c) return;
  if (action === 'stop') {
    const { error } = await state.supabase.rpc('complete_charging_session', {
      p_station_id: id,
      p_reason: 'Admin stopped session'
    });
    if (error) return toast(error.message, 'error');
  } else if (action === 'disable') {
    const { error } = await state.supabase
      .from('stations')
      .update({ status: c.status === 'disabled' ? 'online' : 'disabled' })
      .eq('id', id);
    if (error) return toast(error.message, 'error');
  } else {
    return toast('Unknown admin action.', 'error');
  }
  await loadSupabaseData();
}

function isConfiguredEasypaisaAccount() {
  return EASYPAISA_ACCOUNT_TITLE !== 'YOUR_EASYPAISA_ACCOUNT_TITLE'
    && !EASYPAISA_ACCOUNT_TITLE.includes('YOUR_')
    && EASYPAISA_ACCOUNT_NUMBER !== '03XX-XXXXXXX'
    && /\d{8,}/.test(EASYPAISA_ACCOUNT_NUMBER.replace(/\D/g, ''));
}

async function renderEasypaisaDetails() {
  if ($('easypaisa-title')) {
    $('easypaisa-title').textContent = isConfiguredEasypaisaAccount()
      ? EASYPAISA_ACCOUNT_TITLE
      : 'Set EASYPAISA_ACCOUNT_TITLE in app.js';
  }
  if ($('easypaisa-number')) {
    $('easypaisa-number').textContent = isConfiguredEasypaisaAccount()
      ? EASYPAISA_ACCOUNT_NUMBER
      : 'Set EASYPAISA_ACCOUNT_NUMBER in app.js';
  }
  const image = $('easypaisa-qr');
  if (!image) return;
  const frame = $('easypaisa-qr-frame');
  const actions = $('easypaisa-qr-actions');
  const setQrVisible = visible => {
    image.classList.toggle('hidden', !visible);
    frame?.classList.toggle('hidden', !visible);
    actions?.classList.toggle('hidden', !visible);
  };
  setQrVisible(false);
  image.removeAttribute('src');
  if ($('easypaisa-qr-help')) {
    $('easypaisa-qr-help').textContent = isConfiguredEasypaisaAccount()
      ? 'Confirm the account name and amount in Easypaisa before sending.'
      : 'Payments are disabled until you configure your Easypaisa account details.';
  }
  if (!isConfiguredEasypaisaAccount()) return;
  if (location.protocol !== 'http:' && location.protocol !== 'https:') {
    if ($('easypaisa-qr-help')) {
      $('easypaisa-qr-help').textContent = 'QR preview requires the deployed app. Pay using the account details above.';
    }
    return;
  }
  $('save-easypaisa-qr').href = EASYPAISA_QR_IMAGE;
  $('open-easypaisa-qr').href = EASYPAISA_QR_IMAGE;
  image.onload = () => setQrVisible(true);
  image.onerror = () => {
    setQrVisible(false);
    if ($('easypaisa-qr-help')) {
      $('easypaisa-qr-help').textContent = 'Add easypaisa-qr.png to the project root to show the payment QR. Pay using the account details above.';
    }
  };
  image.src = EASYPAISA_QR_IMAGE;
}

async function copyEasypaisaNumber() {
  if (!isConfiguredEasypaisaAccount()) return toast('Payments are disabled until you configure your Easypaisa account details.', 'error');
  try {
    await navigator.clipboard.writeText(EASYPAISA_ACCOUNT_NUMBER);
    toast('Easypaisa number copied');
  } catch {
    toast('Copy failed. Long-press the number above to copy it.', 'error');
  }
}

function syncPillGroups() {
  document.querySelectorAll('[data-pill-select]').forEach(pill => {
    const select = $(pill.dataset.pillSelect);
    const active = Boolean(select) && select.value === pill.dataset.pillValue;
    pill.classList.toggle('is-active', active);
    pill.setAttribute('aria-checked', String(active));
    pill.disabled = Boolean(select?.disabled);
  });
}

function selectedPaymentAmount() {
  const selectEl = $('payment-amount');
  if (!selectEl) return null;
  const raw = selectEl.value === 'custom'
    ? $('payment-custom-amount')?.value
    : selectEl.value;
  const amount = Number(raw);
  if (!Number.isFinite(amount) || amount <= 0) {
    return null;
  }
  // Check if amount has at most 2 decimal places
  const cents = Math.round(amount * 100);
  if (Math.abs(cents - amount * 100) > 0.01) {
    return null;
  }
  return cents;
}
 function syncPaymentAmount() {
  const isCustom = $('payment-amount')?.value === 'custom';
  $('payment-custom-amount')?.classList.toggle('hidden', !isCustom);
  syncPillGroups();
  const amount = selectedPaymentAmount();
  if ($('payment-paid-amount')) {
    $('payment-paid-amount').value = amount === null ? '' : (amount / 100).toFixed(2);
  }
}

async function submitEasypaisaPayment(event) {
  event.preventDefault();
  if (!state.configured || !state.session?.user) {
    return toast('Sign in before submitting a payment.', 'error');
  }
  if (!isConfiguredEasypaisaAccount()) {
    return toast('Easypaisa account details are not configured.', 'error');
  }
  const amountCents = selectedPaymentAmount();
  const paidAmount = Number($('payment-paid-amount')?.value);
  const paidCents = Math.round(paidAmount * 100);
  if (amountCents === null || !Number.isFinite(paidAmount) || paidCents !== amountCents) {
    return toast('The amount paid must exactly match the amount you selected.', 'error');
  }
  const transactionId = $('payment-tid')?.value.trim() || '';
  if (!transactionId) return toast('Enter the Easypaisa transaction ID (TID).', 'error');

  if ($('payment-submit')) $('payment-submit').disabled = true;
  if ($('payment-message')) $('payment-message').textContent = 'Submitting for administrator verification…';
  try {
    const { error } = await state.supabase.rpc('submit_easypaisa_payment', {
      p_transaction_id: transactionId,
      p_paid_amount_pkr: paidCents / 100
    });
    if (error) throw error;
    if ($('payment-tid')) $('payment-tid').value = '';
    if ($('payment-message')) {
      $('payment-message').textContent = `Rs. ${fmt(paidCents / 100)} submitted. It will be credited only after the TID is verified.`;
    }
    await loadSupabaseData();
  } catch (error) {
    if ($('payment-message')) $('payment-message').textContent = error.message;
    toast(error.message, 'error');
  } finally {
    if ($('payment-submit')) $('payment-submit').disabled = false;
  }
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[char]);
}

function renderPaymentRequests() {
  const container = $('payment-history');
  if (!container) return;
  const userId = state.session?.user?.id;
  const items = state.paymentRequests
    .filter(request => !userId || request.user_id === userId)
    .slice(0, 10);

  container.innerHTML = items.map(request => {
    const status = String(request.status || 'pending').toLowerCase();
    const badgeClass = status === 'approved' || status === 'verified' || status === 'credited'
      ? 'bg-emerald-500/15 text-emerald-400'
      : status === 'rejected' || status === 'failed'
        ? 'bg-red-500/15 text-red-400'
        : 'bg-amber-500/15 text-amber-300';
    const amt = request.paid_amount_pkr ?? request.amount_pkr ?? 0;
    const when = request.created_at ? new Date(request.created_at).toLocaleString('en-PK') : '';
    return `<div class="rounded-lg border border-slate-800 bg-slate-900/90 p-3 text-xs"><div class="flex justify-between items-center gap-2"><span class="font-mono text-emerald-400 truncate">${escapeHtml(request.transaction_id || 'TID')}</span><span class="text-[10px] px-2 py-0.5 rounded-full ${badgeClass}">${escapeHtml(request.status || 'pending')}</span></div><div class="mt-1.5 flex justify-between items-center text-slate-300"><b>Rs. ${fmt(amt)}</b><span class="text-[10px] text-slate-500">${escapeHtml(when)}</span></div></div>`;
  }).join('') || '<p class="text-xs text-slate-500">No payment requests yet.</p>';
}

function renderAdminPaymentReview() {
  const container = $('payment-review-list');
  if (!container) return;
  const items = (state.paymentRequests || []).slice(0, 50);

  container.innerHTML = items.map(request => {
    const status = String(request.status || 'pending').toLowerCase();
    const user = (state.users || []).find(u => u.id === request.user_id);
    const name = user?.full_name || user?.email || String(request.user_id || '').slice(0, 8);
    const when = request.created_at ? new Date(request.created_at).toLocaleString('en-PK') : '';
    const createdMs = parseTimestampMs(request.created_at);
    const autoAt = createdMs === null
      ? ''
      : new Date(createdMs + EASYPAISA_AUTO_VERIFY_MS).toLocaleTimeString('en-PK');
    const badgeClass = status === 'approved'
      ? 'bg-emerald-500/15 text-emerald-400'
      : status === 'rejected'
        ? 'bg-red-500/15 text-red-400'
        : 'bg-amber-500/15 text-amber-300';
    const actions = status === 'pending'
      ? `<div class="mt-2 flex gap-2"><button type="button" class="px-3 py-1 rounded bg-emerald-500/15 text-emerald-300" data-payment-action="approve" data-payment-id="${escapeHtml(request.id)}">Approve</button><button type="button" class="px-3 py-1 rounded bg-red-500/15 text-red-400" data-payment-action="reject" data-payment-id="${escapeHtml(request.id)}">Reject</button></div><p class="mt-1 text-[10px] text-slate-500">Auto-approves at ${escapeHtml(autoAt)} if not reviewed.</p>`
      : `<p class="mt-1 text-[10px] text-slate-500">${request.verified_method === 'auto' ? 'Auto-verified after 2 minutes' : status === 'approved' ? 'Approved by admin' : 'Rejected by admin'}</p>`;

    return `<div class="rounded-lg border border-slate-800 bg-slate-900/90 p-3 text-xs"><div class="flex justify-between items-center gap-2"><div class="min-w-0"><div class="font-semibold text-slate-100 truncate">${escapeHtml(name)}</div><div class="text-[10px] text-slate-500 truncate">${escapeHtml(user?.email || '')}</div></div><span class="text-[10px] px-2 py-0.5 rounded-full ${badgeClass}">${escapeHtml(status)}</span></div><div class="mt-2 flex justify-between items-center gap-2"><span class="font-mono text-emerald-400 truncate">TID ${escapeHtml(request.transaction_id || '-')}</span><b class="text-slate-100">Rs. ${fmt(request.paid_amount_pkr)}</b></div><div class="text-[10px] text-slate-500">${escapeHtml(when)}</div>${actions}</div>`;
  }).join('') || '<p class="text-xs text-slate-500">No Easypaisa payment requests yet.</p>';
}

async function handleAdminPaymentReview(event) {
  const button = event.target.closest('[data-payment-action]');
  if (!button || !requireAdmin()) return;
  const approve = button.dataset.paymentAction === 'approve';
  const request = (state.paymentRequests || []).find(r => r.id === button.dataset.paymentId);
  if (!request || request.status !== 'pending') {
    return toast('This payment request has already been reviewed.', 'error');
  }
  const amount = fmt(request.paid_amount_pkr);
  const question = approve
    ? `Approve TID ${request.transaction_id} and credit exactly Rs. ${amount}?`
    : `Reject TID ${request.transaction_id} for Rs. ${amount}?`;
  if (!window.confirm(question)) return;

  button.disabled = true;
  try {
    const { error } = await state.supabase.rpc('review_easypaisa_payment', {
      p_payment_id: request.id,
      p_approve: approve
    });
    if (error) throw error;
    toast(approve ? `Rs. ${amount} credited to the user's paid balance.` : 'Payment request rejected.');
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    button.disabled = false;
  }
  await loadSupabaseData();
}

let autoVerifyBusy = false;
// Applies the 2-minute auto-approval rule on the server; the RPC is idempotent, so overlapping polls are harmless.
async function runAutoVerificationCheck() {
  if (autoVerifyBusy || !state.configured || !state.supabase || !state.session) return;
  if (!(state.paymentRequests || []).some(r => r.status === 'pending')) return;
  autoVerifyBusy = true;
  try {
    const { data, error } = await state.supabase.rpc('auto_approve_stale_easypaisa_payments');
    if (error) throw error;
    if (Number(data) > 0) await loadSupabaseData();
  } catch (error) {
    consoleLog({ easypaisa_auto_verify_error: error.message }, 'IN');
  } finally {
    autoVerifyBusy = false;
  }
}

const ROUTE_STATION_IDS = REGISTERED_STATIONS.map(station => station.id);
const ROUTE_EXAMPLE_ORIGIN = { latitude: 24.8200, longitude: 67.0300 };
const routeGuide = {
  origin: ROUTE_EXAMPLE_ORIGIN, selectedId: null, locating: false, live: false,
  locationMessage: 'GPS unavailable.', loadedIds: null
};

function routeCoordinates(item) {
  if (!item || item.latitude == null || item.longitude == null
      || (typeof item.latitude === 'string' && !item.latitude.trim())
      || (typeof item.longitude === 'string' && !item.longitude.trim())) return null;
  const latitude = Number(item.latitude);
  const longitude = Number(item.longitude);
  return Number.isFinite(latitude) && Math.abs(latitude) <= 90 && Number.isFinite(longitude) && Math.abs(longitude) <= 180
    ? { latitude, longitude } : null;
}

function routeDistanceKm(a, b) {
  const radians = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * radians;
  const dLon = (b.longitude - a.longitude) * radians;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * radians) * Math.cos(b.latitude * radians) * Math.sin(dLon / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(Math.min(1, h)));
}

function renderRouteMap(stations, selected) {
  const group = $('route-map-points');
  const line = $('route-map-line');
  if (!group || !line) return;
  const origin = routeGuide.origin;
  const points = [{ label: 'You', coords: origin }, ...stations.filter(s => s.coords).map(s => ({ label: s.number, coords: s.coords, id: s.id }))];
  const projected = points.map(point => ({
    ...point,
    x: ((((point.coords.longitude - origin.longitude) + 540) % 360) - 180) * Math.max(0.01, Math.cos(origin.latitude * Math.PI / 180)),
    y: point.coords.latitude - origin.latitude
  }));
  const xs = projected.map(point => point.x);
  const ys = projected.map(point => point.y);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const scale = Math.min(250 / Math.max(maxX - minX, 0.001), 90 / Math.max(maxY - minY, 0.001));
  const positioned = projected.map(point => ({
    ...point, x: 150 + (point.x - (minX + maxX) / 2) * scale, y: 65 - (point.y - (minY + maxY) / 2) * scale
  }));
  const destination = selected ? positioned.find(point => point.id === selected.id) : null;
  line.setAttribute('visibility', destination ? 'visible' : 'hidden');
  if (destination) {
    line.setAttribute('x1', positioned[0].x);
    line.setAttribute('y1', positioned[0].y);
    line.setAttribute('x2', destination.x);
    line.setAttribute('y2', destination.y);
  }
  group.replaceChildren();
  positioned.forEach(point => {
    const marker = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    marker.setAttribute('transform', `translate(${point.x} ${point.y})`);
    marker.setAttribute('class', selected && point.id === selected.id ? 'route-marker selected' : 'route-marker');
    const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    circle.setAttribute('r', point.label === 'You' ? '9' : '10');
    const label = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    label.setAttribute('text-anchor', 'middle');
    label.setAttribute('dy', '.35em');
    label.textContent = point.label === 'You' ? '●' : point.label;
    marker.append(circle, label);
    group.appendChild(marker);
  });
}

function renderRouteGuide() {
  if (!$('route-recommendation')) return;
  const origin = routeGuide.origin;
  const location = $('route-location');
  const guidance = $('route-guidance');
  if (location) {
    location.textContent = routeGuide.locating
      ? `Finding live GPS. Using ${routeGuide.live ? 'the last GPS fix' : 'example Clifton location'} until refreshed.`
      : routeGuide.live
        ? `Live GPS active (last fix): ${origin.latitude.toFixed(5)}, ${origin.longitude.toFixed(5)}. Refresh before riding.`
        : `${routeGuide.locationMessage} Enable device location and browser permission. Example origin: Clifton, Karachi.`;
  }
  const stations = ROUTE_STATION_IDS.map((id, index) => {
    const station = !state.configured || routeGuide.loadedIds?.has(id)
      ? state.chargers.find(item => item.id === id) : null;
    const coords = routeCoordinates(station);
    return { id, number: index + 1, station, coords, distance: coords ? routeDistanceKm(routeGuide.origin, coords) : null };
  });
  const nearest = stations.filter(item => item.coords).sort((a, b) => a.distance - b.distance)[0];
  const selected = stations.find(item => item.id === routeGuide.selectedId && item.coords) || nearest;
  if (guidance) {
    guidance.textContent = routeGuide.locating
      ? 'Finding your location. Check the origin before navigating in Google Maps.'
      : routeGuide.live && !nearest
        ? 'Station coordinates are unavailable. Contact the operator before riding.'
        : routeGuide.live
          ? 'Fastest route: the nearest station by straight line is marked. Use Google Maps to compare road routes and travel times.'
          : 'Enable GPS for your location. Until then, Maps directions start at the example Clifton location.';
  }
  document.querySelectorAll('[data-route-station]').forEach(button => {
    const item = stations.find(station => station.id === button.dataset.routeStation);
    button.disabled = !item.coords;
    button.setAttribute('aria-pressed', String(item.id === selected?.id));
    button.querySelector('span').textContent = item.coords ? `${item.distance.toFixed(1)} km${item.id === nearest?.id ? ' · nearest' : ''}` : 'Unavailable';
  });
  $('route-recommendation').textContent = nearest ? `Nearest by straight line: Station ${nearest.number}` : 'Station coordinates unavailable';
  $('route-detail').textContent = selected
    ? `Station ${selected.number}: ${selected.station.name} · ${selected.distance.toFixed(1)} km straight line. Check Maps for road distance and arrival time.`
    : 'No usable coordinates for the three stations. Contact the operator.';
  const link = $('route-navigate');
  link.hidden = !selected;
  if (selected) {
    const params = new URLSearchParams({
      api: '1',
      origin: `${routeGuide.origin.latitude},${routeGuide.origin.longitude}`,
      destination: `${selected.coords.latitude},${selected.coords.longitude}`,
      travelmode: 'driving'
    });
    link.href = `https://www.google.com/maps/dir/?${params}`;
  } else {
    link.removeAttribute('href');
  }
  renderRouteMap(stations, selected);
}

function refreshRouteLocation() {
  const locate = $('route-locate');
  if (!locate || routeGuide.locating) return;
  const fail = message => {
    routeGuide.locating = false;
    routeGuide.live = false;
    routeGuide.origin = ROUTE_EXAMPLE_ORIGIN;
    routeGuide.selectedId = null;
    routeGuide.locationMessage = message;
    locate.disabled = false;
    renderRouteGuide();
  };
  if (!navigator.geolocation) {
    fail('GPS unavailable.');
    return;
  }
  routeGuide.locating = true;
  locate.disabled = true;
  renderRouteGuide();
  try {
    navigator.geolocation.getCurrentPosition(position => {
      const coords = routeCoordinates(position?.coords);
      if (!coords) return fail('Invalid GPS location received.');
      routeGuide.origin = coords;
      routeGuide.selectedId = null;
      routeGuide.locating = false;
      routeGuide.live = true;
      locate.disabled = false;
      renderRouteGuide();
    }, error => {
      fail(error?.code === 1 ? 'GPS permission denied.' : 'GPS unavailable or timed out.');
    }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 });
  } catch (error) {
    fail('GPS request failed.');
  }
}

function initRouteGuide() {
  const locate = $('route-locate');
  if (!locate) return;
  document.querySelectorAll('[data-route-station]').forEach(button => {
    button.addEventListener('click', () => {
      routeGuide.selectedId = button.dataset.routeStation;
      renderRouteGuide();
    });
  });
  locate.addEventListener('click', refreshRouteLocation);
  refreshRouteLocation();
}

init().catch(error => {
  console.error('App initialization failed:', error);
  toast('App initialization failed. Reload the page and check your connection.', 'error');
});

if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('./sw.js').catch(error => console.warn('Service worker registration failed:', error));
}

// Developer signature: tap/click toggles the note; auto-hides, closes on outside click or Escape.
(function initDevSignature() {
  const toggle = $('dev-signature-toggle');
  const note = $('dev-signature-note');
  if (!toggle || !note) return;
  let hideTimer = null;
  const setOpen = (open) => {
    clearTimeout(hideTimer);
    note.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    if (open) hideTimer = setTimeout(() => setOpen(false), 5000);
  };
  toggle.addEventListener('click', () => setOpen(note.hidden));
  document.addEventListener('click', (event) => {
    if (!note.hidden && !toggle.parentElement.contains(event.target)) setOpen(false);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !note.hidden) {
      setOpen(false);
      toggle.focus();
    }
  });
})();