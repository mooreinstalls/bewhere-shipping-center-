import { arrivalDate, fmtDay } from '/dates.js';
import { initDeviceListEditor, deviceListItem, deviceLogItem, mountDeviceList } from '/devicelist.js';
import { setPrefixes, mountPrefixSettings } from '/prefixes.js';
import { mount3d } from '/pack3d.js';
import { initRma } from '/rma.js';
import { mountCustoms } from '/customs.js';
// BeWhere Shipping Center — front end. Talks only to our own server (/api);
// no API keys ever reach the browser.

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/** Safe element builder (never uses innerHTML with data). */
function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'value') e.value = v;
    else if (k === 'checked') e.checked = !!v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return e;
}
const clear = (node) => { node.replaceChildren(); return node; };
const msg = (kind, text) => el('div', { class: `msg ${kind}` }, text);
const money = (a, c) => (!c || c === 'USD' ? `$${Number(a).toFixed(2)}` : `${a} ${c}`);
// BeWhere's service fee per package, on top of postage. A bought label keeps the fee
// it was bought with (labels from before the fee existed have none).
function serviceFee(s) {
  if (!s) return 0;
  if (s.status === 'purchased' || s.status === 'voided') return Number(s.service_fee || 0);
  return Math.round(Number(cfg.service_fee_per_package ?? 3) * Math.max(1, (s.parcels || []).length) * 100) / 100;
}
const withFee = (amount, s) => Number(amount || 0) + serviceFee(s);
const feeNote = (amount, s, c) => (serviceFee(s) ? `postage ${money(amount, c)} + ${money(serviceFee(s), c)} service fee` : '');
const fmtDate = (ms) => new Date(ms).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
const dimsTxt = (p) => `${p.length}×${p.width}×${p.height}`;

function toast(text, ms = 3000) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add('hidden'), ms);
}

async function api(method, url, body, { form } = {}) {
  const opts = { method, headers: {}, credentials: 'same-origin' };
  if (form) opts.body = form;
  else if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  const res = await fetch(url, opts);
  let data = null;
  try { data = await res.json(); } catch { /* not json */ }
  if (res.status === 401 && url !== '/api/login' && url !== '/api/pin-login') { showLogin(); throw new Error('Please sign in again.'); }
  if (!res.ok) {
    const err = new Error(data?.error || `Request failed (${res.status})`);
    err.status = res.status; err.data = data;
    throw err;
  }
  return data;
}

async function busy(btn, fn) {
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Working…';
  try { return await fn(); } catch (e) { toast(e.message, 6000); throw e; } finally { btn.disabled = false; btn.textContent = label; }
}

// ======================= state =======================
const ADDRESS_FIELDS = ['name', 'company', 'street1', 'street2', 'city', 'state', 'zip', 'country', 'phone', 'email'];
let cfg = null;
const ship = { shipFrom: { mode: 'default', address: {}, return_to_other: false }, kind: 'outbound', files: [], items: [], packages: [], mode: 'auto', shipment: null, selectedRate: null, draftId: null, finished: false };
const calc = { qty: {}, mode: 'auto', packages: [] };

// ======================= DEVICE LIST (module: /devicelist.js) =======================
const devHelpers = { $, el, clear, msg, table, busy, api, toast };
// Device lists for devices shipped without a label (Ford, freight…): made and kept in History.
const devicesTab = initDeviceListEditor(devHelpers, $('#devicesMount'), {
  woFallback: () => $('#orderNumber').value,
  onSaved: () => { loadHistory(); if (editingShipment) toast('Device list saved with the label'); },
});
let editingShipment = null; // the label whose device list is open in the editor
/** History: change (or add) the device list saved with a label, in the same editor. */
function openShipmentDevlist(s) {
  editingShipment = s.id;
  if ($('#tab-history').classList.contains('hidden')) showTab('history'); // opened from a customer's shipments
  $('#devlistEditor').classList.remove('hidden');
  devicesTab.openShipment(s);
  const who = s.recipient?.company || s.recipient?.name || '';
  $('#devlistEditorTitle').textContent = `Device list for label ${s.order_number ? `Order ${s.order_number}` : s.tracking_number || `#${s.id}`}${who ? ` · ${who}` : ''}`;
  $('#devlistEditor').scrollIntoView({ behavior: 'smooth', block: 'start' });
  if (!s.device_list?.rows?.length) setTimeout(() => devicesTab.focus(), 0);
}
function openDevlistEditor(saved) {
  editingShipment = null;
  $('#devlistEditor').classList.remove('hidden');
  if (saved) { devicesTab.open(saved); $('#devlistEditorTitle').textContent = `Device list ${saved.wo} (no label)`; }
  else { devicesTab.reset(); devicesTab.prefill(); $('#devlistEditorTitle').textContent = 'New device list (no label)'; setTimeout(() => devicesTab.focus(), 0); }
  $('#devlistEditor').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
$('#newDevlistBtn').addEventListener('click', () => openDevlistEditor(null));
$('#devlistEditorClose').addEventListener('click', () => $('#devlistEditor').classList.add('hidden'));
// Customs (own module): shown when the package crosses a border.
const shipFromCountry = () => {
  const sf = ship.shipFrom || {};
  if (sf.mode === 'other') return (readFromForm().country || 'US').toUpperCase();
  const a = cfg?.addresses || {};
  const saved = ship.kind === 'return' || sf.mode === 'physical' ? a.physical_origin : a.printed_sender;
  return (saved?.country || 'US').toUpperCase();
};
const customs = mountCustoms($('#customsMount'), devHelpers, {
  catalog: () => cfg?.catalog,
  items: () => ship.items,
  kind: () => ship.kind,
  orderNumber: () => $('#orderNumber').value.trim(),
  fromCountry: shipFromCountry,
  toCountry: () => (readRecipient().country || 'US').toUpperCase(),
  user: () => cfg?.user?.username || '',
  onChange: () => { if (ship.shipment && !ship.finished) resetRates(); else scheduleDraftSave(); },
});

// Device list attached to the order on New shipment.
const shipDevices = mountDeviceList($('#shipDevicesMount'), devHelpers, {
  compact: true,
  linked: true,
  removeLabel: 'Remove from order',
  confirmRemove: 'Remove the device list from this order?',
  woFallback: () => $('#orderNumber').value,
  // Typing the Order # here fills in Ship to's Order # too (and saves the draft).
  setOrder: (v) => { $('#orderNumber').value = v; scheduleDraftSave(); },
  onChange: (l) => { ship.deviceList = l; renderShipDevicesBtn(); scheduleDraftSave(); },
});
function renderShipDevicesBtn() {
  const n = ship.deviceList?.rows?.length || 0;
  const c = $('#shipDevicesCount');
  c.textContent = n; c.classList.toggle('hidden', !n);
  $('#shipDevicesBtn').classList.toggle('active', !$('#shipDevicesCard').classList.contains('hidden'));
}
function setShipDevices(l) {
  ship.deviceList = l && l.rows?.length ? l : null;
  shipDevices.set(ship.deviceList);
  $('#shipDevicesCard').classList.toggle('hidden', !ship.deviceList);
  renderShipDevicesBtn();
}
$('#shipDevicesBtn').addEventListener('click', () => {
  const card = $('#shipDevicesCard');
  card.classList.toggle('hidden');
  renderShipDevicesBtn();
  if (!card.classList.contains('hidden')) { card.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); shipDevices.focus(); }
});
$('#orderNumber').addEventListener('input', () => shipDevices.refresh());

// ======================= login =======================
function showLogin() {
  $('#app').classList.add('hidden');
  $('#login').classList.remove('hidden');
  loadPinNames();
}

// ----- staff: tap your name, type the last 4 of your cell -----
let pinUser = null;
function showPinMode(pin) {
  $('#pinForm').classList.toggle('hidden', !pin);
  $('#loginForm').classList.toggle('hidden', pin);
}
async function loadPinNames() {
  let names = [];
  try { names = await fetch('/api/pin-users', { credentials: 'same-origin' }).then((r) => r.json()); } catch { /* offline */ }
  $('#toPinLogin').classList.toggle('hidden', !names.length);
  if (!names.length) { showPinMode(false); return; }
  showPinMode(true);
  const box = clear($('#pinNames'));
  for (const u of names) {
    box.append(el('button', { type: 'button', onclick: () => choosePinUser(u) }, u.username));
  }
  const last = Number(localStorage.getItem('bw_last_user'));
  const again = names.find((u) => u.id === last);
  if (again) choosePinUser(again); else choosePinUser(null);
}
function choosePinUser(u) {
  pinUser = u;
  $('#pinError').textContent = '';
  $('#pinNames').classList.toggle('hidden', !!u);
  $('#pinEntry').classList.toggle('hidden', !u);
  $('#pinPrompt').textContent = u ? `Hi ${u.username}` : 'Tap your name';
  $('#pinInput').value = '';
  if (u) setTimeout(() => $('#pinInput').focus(), 50);
}
$('#pinBack').addEventListener('click', () => { localStorage.removeItem('bw_last_user'); choosePinUser(null); });
$('#toAdminLogin').addEventListener('click', () => showPinMode(false));
$('#toPinLogin').addEventListener('click', () => showPinMode(true));
$('#pinInput').addEventListener('input', (e) => {
  e.target.value = e.target.value.replace(/\D/g, '').slice(0, 4);
  if (e.target.value.length === 4) $('#pinForm').requestSubmit();
});
let pinBusy = false;
$('#pinForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!pinUser || pinBusy) return;
  pinBusy = true;
  $('#pinError').textContent = '';
  try {
    await api('POST', '/api/pin-login', { user_id: pinUser.id, pin: $('#pinInput').value });
    localStorage.setItem('bw_last_user', String(pinUser.id));
    $('#pinInput').value = '';
    await start();
  } catch (err) {
    $('#pinError').textContent = err.message;
    $('#pinInput').value = '';
    $('#pinInput').focus();
  } finally { pinBusy = false; }
});
$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  $('#loginError').textContent = '';
  try {
    await api('POST', '/api/login', { username: f.get('username'), password: f.get('password') });
    e.target.reset();
    await start();
  } catch (err) { $('#loginError').textContent = err.message; }
});
$('#mobileUser').addEventListener('click', () => { if (confirm(`Signed in as ${cfg?.user.username}. Sign out?`)) $('#logoutBtn').click(); });
$('#logoutBtn').addEventListener('click', async () => {
  try { await saveDraftNow(); } catch { /* still sign out */ }
  await api('POST', '/api/logout'); location.reload();
});

async function start() {
  const me = await fetch('/api/me', { credentials: 'same-origin' }).then((r) => r.json());
  if (!me.authenticated) {
    showLogin();
    if (!me.login_configured) {
      $('#loginError').replaceChildren('The admin login is not set up yet. ', el('a', { href: '/setup.html' }, 'Create the admin password'));
    }
    return;
  }
  cfg = await api('GET', '/api/config');
  setPrefixes(cfg.serial_prefixes);
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  renderMode();
  $('#userName').textContent = cfg.user.username;
  $('#userRole').textContent = cfg.user.role === 'admin' ? 'Admin' : 'Staff';
  $('#userAvatar').textContent = cfg.user.username.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
  $('#mobileUser').textContent = $('#userAvatar').textContent;
  renderRecipientTitle();
  if (!ship.items.length) ship.items = [{ device: '', quantity: '' }];
  renderItems();
  renderShipPackages();
  renderCalcQty();
  renderFromSummary();
  renderSummary();
  showTab('home');
  rmaTab.load();
}

function renderMode() {
  const b = $('#modeBadge');
  const banner = $('#modeBanner');
  banner.classList.remove('hidden', 'live');
  if (!cfg.shippo_configured) {
    b.textContent = 'Not connected'; b.className = 'pill test';
    banner.textContent = 'Shippo is not connected yet, so rates and labels are unavailable. Packing and order reading still work.';
  } else if (cfg.test_mode) {
    b.textContent = 'Test mode'; b.className = 'pill test';
    banner.textContent = 'Test mode: labels are free samples and cannot be used to ship.';
  } else if (!cfg.live_purchases_enabled) {
    b.textContent = 'Live (locked)'; b.className = 'pill live';
    banner.textContent = 'Live key connected, but live postage is still switched off in Settings.';
  } else {
    b.textContent = 'Live'; b.className = 'pill live';
    banner.classList.add('hidden');
  }
}

// ======================= tabs =======================
const TITLES = { home: 'Home', ship: 'New shipment', pack: 'Packing calculator', drafts: 'Drafts', devices: 'Device list', rma: 'RMAs', customers: 'Customers', quotes: 'Saved quotes', history: 'History', settings: 'Settings' };
$$('.nav button').forEach((b) => b.addEventListener('click', () => {
  // After a label is bought, "New shipment" starts a clean page (like the Home tile).
  if (b.dataset.tab === 'ship' && ship.finished) resetShip();
  showTab(b.dataset.tab);
}));
$$('[data-go]').forEach((b) => b.addEventListener('click', () => {
  const go = b.dataset.go;
  if (go === 'return' || go === 'ship') {
    if (ship.finished) resetShip();
    ship.kind = go === 'return' ? 'return' : 'outbound';
    setSegment($('#kindSeg'), 'kind', ship.kind);
    renderRecipientTitle(); renderFromSummary(); renderSummary();
    showTab('ship');
  } else showTab(go);
}));
function showTab(name) {
  if (name === 'devices') { showTab('history'); openDevlistEditor(null); return; } // the old Device list tab is in History now
  $$('.nav button').forEach((x) => x.classList.toggle('active', x.dataset.tab === name));
  $$('.tab').forEach((t) => t.classList.toggle('hidden', t.id !== `tab-${name}`));
  $('#pageTitle').textContent = name === 'ship' && ship.kind === 'return' ? 'Return label' : name === 'home' && cfg ? `Welcome back, ${cfg.user.username}` : TITLES[name];
  if (name === 'home') loadHome();
  if (name === 'quotes') loadQuotes();
  if (name === 'drafts') loadDrafts();
  if (name === 'customers') loadCustomers();
  if (name === 'history') loadHistory();
  if (name === 'rma') rmaTab.load();
  if (name === 'settings') renderSettings();
  window.scrollTo(0, 0);
}

function segment(root, attr, onPick) {
  $$('button', root).forEach((b) => b.addEventListener('click', () => {
    $$('button', root).forEach((x) => x.classList.toggle('active', x === b));
    onPick(b.dataset[attr]);
  }));
}
function setSegment(root, attr, value) {
  $$('button', root).forEach((x) => x.classList.toggle('active', x.dataset[attr] === value));
}

// ======================= SHIP: order intake =======================
segment($('#kindSeg'), 'kind', (k) => { ship.kind = k; resetRates(); renderRecipientTitle(); renderFromSummary(); $('#pageTitle').textContent = k === 'return' ? 'Return label' : 'New shipment'; });
function renderRecipientTitle() {
  $('#recipientTitle').textContent = ship.kind === 'return' ? 'Customer (the label brings the package back to BeWhere)' : 'Ship to';
}

async function addFiles(list) {
  for (const f of list) {
    try { ship.files.push(await prepareFile(f)); } catch (err) { toast(`${f.name}: ${err.message}`); }
  }
  renderFiles();
}
$('#orderFiles').addEventListener('change', async (e) => { await addFiles([...e.target.files]); e.target.value = ''; });
const dz = $('#dropzone');
['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('over'); }));
['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, () => dz.classList.remove('over')));
dz.addEventListener('drop', (e) => { e.preventDefault(); addFiles([...e.dataTransfer.files]); });
// Paste a screenshot straight from the clipboard (Windows: Win+Shift+S, Mac: Cmd+Ctrl+Shift+4).
document.addEventListener('paste', (e) => {
  if ($('#tab-ship').classList.contains('hidden')) return;
  const imgs = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
  if (imgs.length) { e.preventDefault(); addFiles(imgs); toast('Screenshot added'); }
});

/** Images (incl. iPhone HEIC) → JPEG ≤2000px via canvas; PDFs pass through. */
async function prepareFile(f) {
  if (/\.(xlsx|xls|csv)$/i.test(f.name) || /spreadsheetml|ms-excel|csv/.test(f.type)) {
    if (f.size > 15 * 1024 * 1024) throw new Error('Spreadsheet is larger than 15 MB');
    const ext = (/\.(\w+)$/.exec(f.name)?.[1] || 'xlsx').toLowerCase();
    return { blob: f, name: f.name, type: f.type, preview: null, badge: ext.toUpperCase() };
  }
  if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name)) {
    if (f.size > 15 * 1024 * 1024) throw new Error('PDF is larger than 15 MB');
    return { blob: f, name: f.name, type: 'application/pdf', preview: null };
  }
  const url = URL.createObjectURL(f);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('could not read this image'));
      i.src = url;
    });
    const scale = Math.min(1, 2000 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * scale);
    c.height = Math.round(img.naturalHeight * scale);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.88));
    return { blob, name: f.name.replace(/\.\w+$/, '') + '.jpg', type: 'image/jpeg', preview: URL.createObjectURL(blob) };
  } finally { URL.revokeObjectURL(url); }
}

function renderFiles() {
  const box = clear($('#fileList'));
  ship.files.forEach((f, i) => {
    box.append(el('div', { class: 'file', title: f.name },
      f.preview ? el('img', { src: f.preview, alt: f.name }) : el('span', {}, f.badge || 'PDF', el('br'), f.name.slice(0, 18)),
      el('button', { onclick: () => { ship.files.splice(i, 1); renderFiles(); }, 'aria-label': 'Remove' }, '×')));
  });
  renderOrderPreview();
}

// ---- Order file under Summary: the uploaded photo / PDF / spreadsheet, to check the details against ----
let sheetPreviews = []; // from Read order: [{ file, tabs: [{ name, rows }] }]
const pdfUrl = (f) => (f.pdfUrl ||= URL.createObjectURL(f.blob));
function sheetTable(tab) {
  return el('table', { class: 'sheet-prev' }, ...tab.rows.map((r) => el('tr', {}, ...r.map((v) => el('td', {}, v)))));
}
function renderOrderPreview() {
  const box = clear($('#orderPreview'));
  const files = ship.files.filter((f) => f.preview || f.type === 'application/pdf');
  const sheets = sheetPreviews.filter((p) => ship.files.some((f) => f.name === p.file));
  box.classList.toggle('hidden', !files.length && !sheets.length);
  if (!files.length && !sheets.length) return;
  box.append(el('div', { class: 'op-head' }, el('h3', {}, 'Order file'), el('span', { class: 'muted small' }, 'click to enlarge')));
  for (const f of files) {
    const thumb = f.preview
      ? el('img', { src: f.preview, alt: f.name })
      : el('iframe', { src: `${pdfUrl(f)}#toolbar=0&navpanes=0&view=FitH`, title: f.name, tabindex: '-1' });
    box.append(el('button', { type: 'button', class: 'op-item', title: `${f.name} — click to enlarge`, onclick: () => openPreview(f) },
      thumb, el('span', { class: 'op-name' }, f.name)));
  }
  for (const p of sheets) {
    for (const t of p.tabs) {
      box.append(el('button', { type: 'button', class: 'op-item sheet', title: 'Click to enlarge', onclick: () => openPreview({ name: `${p.file} · ${t.name}`, tab: t }) },
        el('div', { class: 'sheet-wrap' }, sheetTable(t)), el('span', { class: 'op-name' }, `${p.file} · ${t.name}`)));
    }
  }
}
function openPreview(f) {
  const close = () => { ov.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  const body = f.tab ? el('div', { class: 'sheet-wrap big' }, sheetTable(f.tab))
    : f.preview ? el('img', { src: f.preview, alt: f.name })
    : el('iframe', { src: pdfUrl(f), title: f.name });
  const ov = el('div', { class: 'preview-overlay', onclick: (e) => { if (e.target === ov) close(); } },
    el('div', { class: 'preview-box' },
      el('div', { class: 'preview-bar' }, el('strong', {}, f.name), el('button', { type: 'button', class: 'btn small', onclick: close }, 'Close')),
      body));
  document.body.append(ov);
  document.addEventListener('keydown', onKey);
}

$('#extractBtn').addEventListener('click', (e) => busy(e.target, async () => {
  // Reading a new order on the page of a finished one: clear the old order, keep what was just pasted/added.
  if (ship.finished) {
    const text = $('#orderText').value, files = ship.files;
    resetShip();
    $('#orderText').value = text; ship.files = files; renderFiles();
  }
  const form = new FormData();
  form.append('text', $('#orderText').value);
  for (const f of ship.files) form.append('files', f.blob, f.name);
  const r = await api('POST', '/api/extract', undefined, { form });
  sheetPreviews = r.sheet_previews || [];
  renderOrderPreview();
  // Email is not filled in from orders (type it in if the customer should get carrier emails).
  const noEmail = (l) => (l || []).filter((f) => f !== 'email');
  fillRecipient({ ...r.recipient, email: '' }, noEmail(r.missing_fields), noEmail(r.unverified_fields));
  // Keep an Order # already typed (e.g. in the Device list panel) if the order doesn't show one.
  $('#orderNumber').value = r.order_number || $('#orderNumber').value;
  shipDevices.refresh();
  ship.items = r.items.length ? r.items.map((i) => ({ device: i.device || '', quantity: i.quantity || '', product_text: i.product_text })) : [{ device: '', quantity: '' }];
  renderItems();
  itemsChanged();
  const box = clear($('#extractMsgs'));
  if (r.missing_fields.length) box.append(msg('bad', `Missing — enter these yourself (never guessed): ${r.missing_fields.join(', ')}`));
  for (const w of r.warnings) box.append(msg('warn', w));
  if (!r.missing_fields.length && !r.warnings.length) box.append(msg('ok', `Order read${r.used_ai ? ' with AI' : ''}. Check every field before continuing.`));
  if (r.ignored_lines.length) {
    box.append(el('details', { class: 'small muted' }, el('summary', {}, `Ignored ${r.ignored_lines.length} fee/tax/shipping line(s)`),
      el('ul', {}, r.ignored_lines.map((l) => el('li', {}, l)))));
  }
  resetRates();
  if (ship.items.some((i) => i.device && i.quantity)) await suggestShipPackages();
}));

// Delete the shipment being worked on: its draft and any unpaid quote.
// A bought label is never deleted here (void it under History instead).
async function deleteInProgress() {
  const quote = ship.shipment && ship.shipment.status === 'quote' && !ship.finished ? ship.shipment : null;
  if (!confirm(`Delete this ${ship.kind === 'return' ? 'return label' : 'shipment'} in progress?${quote ? ' Its unpaid quote is deleted too.' : ''} This cannot be undone.`)) return;
  discardDraft();
  if (quote) await api('DELETE', `/api/shipments/${quote.id}`).catch(() => {});
  resetShip();
  setQuoteCount(Number($('#quoteCount').textContent || 0) - (quote ? 1 : 0));
  toast('Deleted.');
}
$('#clearBtn').addEventListener('click', deleteInProgress);
$('#deleteShipBtn').addEventListener('click', deleteInProgress);
function resetShip() {
  loadingDraft = true;
  draftGen++;
  ship.draftId = null;
  ship.finished = false;
  $('#orderText').value = '';
  ship.files = [];
  sheetPreviews = [];
  renderFiles();
  fillRecipient({}, [], []);
  $('#orderNumber').value = '';
  ship.items = [{ device: '', quantity: '' }];
  ship.packages = [];
  setShipDevices(null);
  renderItems();
  renderShipPackages();
  clear($('#extractMsgs')); clear($('#validateMsgs')); clear($('#packMsgs'));
  resetRates();
  $('#labelCard').classList.add('hidden');
  setShipFrom(null);
  setShipDate('');
  customs.set(null);
  loadingDraft = false;
  setDraftStatus('');
}

function fillRecipient(r = {}, missing = [], unverified = []) {
  for (const f of ADDRESS_FIELDS) {
    const inp = $(`#recipientForm [data-f="${f}"]`);
    inp.value = r[f] || '';
    inp.classList.toggle('missing', missing.includes(f));
    inp.classList.toggle('unverified', unverified.includes(f));
  }
}
function readRecipient() {
  const r = {};
  for (const f of ADDRESS_FIELDS) r[f] = $(`#recipientForm [data-f="${f}"]`).value.trim();
  return r;
}
$('#recipientForm').addEventListener('input', (e) => { e.target.classList.remove('missing', 'unverified'); resetRates(); renderSummary(); });

// Same address apart from letter case, spacing, dots and ZIP+4?
const normAddr = (f, v) => {
  const t = String(v || '').toUpperCase().replace(/[.,#]/g, '').replace(/\s+/g, ' ').trim();
  return f === 'zip' ? t.replace(/[^0-9A-Z]/g, '').slice(0, 5) : t;
};
let addrPassed = ''; // the last Ship to address that passed the check, so re-comparing doesn't check again
const addrKey = (r) => JSON.stringify(['street1', 'street2', 'city', 'state', 'zip', 'country'].map((f) => normAddr(f, r[f])));

/**
 * Asks the carrier whether the Ship to address is real and shows the answer under Ship to.
 * Returns { ok } — ok is false when the address failed or the carrier suggests a different one.
 */
async function checkAddress({ onUse } = {}) {
  const box = clear($('#validateMsgs'));
  const cur = readRecipient();
  const v = await api('POST', '/api/validate-address', cur);
  if (v.is_valid === true) box.append(msg('ok', 'The carrier address check passed.'));
  else if (v.is_valid === false) box.append(msg('bad', 'The address could not be verified.'));
  else box.append(msg('info', 'Address checked.'));
  for (const m of v.messages) box.append(msg('warn', m));
  const s = v.suggestion || {};
  const diffs = ['street1', 'street2', 'city', 'state', 'zip'].filter((f) => s[f] != null && normAddr(f, s[f]) !== normAddr(f, cur[f]));
  if (diffs.length) {
    box.append(el('div', { class: 'msg info' },
      `Suggested: ${[s.street1, s.street2, s.city, s.state, s.zip].filter(Boolean).join(', ')}`, el('br'),
      el('button', { class: 'link', onclick: () => { fillRecipient({ ...cur, ...pick(s, diffs) }); clear(box); toast('Suggestion applied'); onUse?.(); } }, 'Use suggestion')));
  }
  if (v.is_residential != null) box.append(msg('info', v.is_residential ? 'Residential address' : 'Commercial address'));
  const ok = v.is_valid !== false && !diffs.length;
  if (ok) addrPassed = addrKey(readRecipient());
  return { ok, v, diffs, suggestion: s };
}
$('#validateBtn').addEventListener('click', (e) => busy(e.target, () => checkAddress()));
const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k]]));

// ======================= SHIP: devices =======================
function deviceSelect(value, onchange) {
  return el('select', { onchange },
    el('option', { value: '' }, 'Choose device…'),
    cfg.catalog.devices.map((d) => el('option', { value: d.code, selected: d.code === value }, d.code)));
}
function renderItems() {
  const box = clear($('#itemsList'));
  ship.items.forEach((it, i) => {
    box.append(el('div', { class: 'itemrow' },
      el('label', {}, it.product_text ? `From order: “${it.product_text}”` : 'Device',
        deviceSelect(it.device, (e) => { it.device = e.target.value; resetRates(); renderSummary(); itemsChanged(); })),
      el('label', {}, 'Qty', el('input', { type: 'number', min: 1, inputmode: 'numeric', value: it.quantity ?? '', oninput: (e) => { it.quantity = e.target.value; resetRates(); renderSummary(); itemsChanged(); } })),
      el('button', { class: 'x', 'aria-label': 'Remove', onclick: () => { ship.items.splice(i, 1); renderItems(); itemsChanged(); } }, '×')));
  });
  renderSummary();
}
$('#addItemBtn').addEventListener('click', () => { ship.items.push({ device: '', quantity: '' }); renderItems(); });
segment($('#shipModeSeg'), 'mode', (m) => { ship.mode = m; });

$('#packBtn').addEventListener('click', (e) => busy(e.target, suggestShipPackages));

// When devices or quantities change, pick boxes and estimate weights
// automatically (no need to click Suggest packages).
let itemsTimer;
function itemsChanged() {
  if (loadingDraft) return;
  clearTimeout(itemsTimer);
  itemsTimer = setTimeout(async () => {
    const items = ship.items.filter((i) => i.device && Number(i.quantity) > 0);
    if (!items.length) return;
    const had = ship.packages.length > 0;
    const tally = (list) => JSON.stringify(Object.entries(list.reduce((m, c) => ({ ...m, [c.device]: (m[c.device] || 0) + Number(c.quantity) }), {})).sort());
    const packed = tally(ship.packages.flatMap((p) => p.contents || []));
    const want = tally(items);
    if (packed === want) return; // packages already hold exactly these devices
    try {
      await suggestShipPackages();
      toast(had ? 'Devices changed: box sizes and weights updated. Re-weigh before buying.' : 'Packages suggested. Weigh the packed boxes before buying.');
    } catch (e) { toast(e.message, 6000); }
  }, 700);
}
async function suggestShipPackages() {
  const items = ship.items.filter((i) => i.device && Number(i.quantity) > 0).map((i) => ({ device: i.device, quantity: Number(i.quantity) }));
  if (!items.length) { toast('Add devices and quantities first.'); return; }
  const r = await api('POST', '/api/pack', { items, mode: ship.mode });
  ship.packages = r.packages;
  renderShipPackages();
  const box = clear($('#packMsgs'));
  for (const w of r.warnings) box.append(msg('warn', w));
  resetRates();
}
function renderShipPackages() {
  renderPackageEditor($('#packagesList'), ship.packages, () => { resetRates(); renderSummary(); }, () => renderShipPackages());
  renderSummary();
}
$('#addPkgBtn').addEventListener('click', () => {
  ship.packages.push(blankPackage());
  renderShipPackages();
});
// Poly bag: a padded mailer used in place of a box (13 × 11 × 2 in).
const POLY_BAG = { length: 13, width: 11, height: 2, tare: 0.05, name: 'Poly bag 13 × 11 × 2' };
const isPolyBag = (p) => p.source === 'polybag';
/** Estimated weight of a package's devices in a poly bag (the real weight is entered after weighing). */
function polyBagWeight(contents) {
  const w = (contents || []).reduce((t, c) => t + (Number(cfg.catalog.devices.find((d) => d.code === c.device)?.weight) || 0) * c.quantity, 0);
  return w ? Math.round((w + POLY_BAG.tare) * 10) / 10 : '';
}
/** Put a package in a poly bag (keeps its devices; estimates the weight unless it was weighed). */
function usePolyBag(p) {
  Object.assign(p, { length: POLY_BAG.length, width: POLY_BAG.width, height: POLY_BAG.height, source: 'polybag', notes: [POLY_BAG.name], selected_option: null });
  if (p.weight_estimated !== false || !(Number(p.weight) > 0)) Object.assign(p, { weight: polyBagWeight(p.contents), weight_estimated: true });
  return p;
}
const polyBagPackage = () => usePolyBag({ ...blankPackage(), weight: '' });
$('#addBagBtn').addEventListener('click', () => { ship.packages.push(polyBagPackage()); renderShipPackages(); });
const blankPackage = () => ({ length: '', width: '', height: '', weight: '', weight_estimated: true, source: 'manual', notes: ['Entered by hand'], contents: [], options: [] });

// ======================= shared package editor =======================
function contentsText(p) {
  return p.contents?.length ? p.contents.map((c) => `${c.quantity} × ${c.device}`).join(' + ') : 'No devices listed';
}

function renderPackageEditor(root, packages, onChange, rerender) {
  clear(root);
  if (!packages.length) { root.append(el('div', { class: 'empty' }, 'No packages yet.')); return; }
  packages.forEach((p, idx) => {
    // 3D view of how this package's devices go in the box (drawn when opened, redrawn on changes).
    const view3d = el('div');
    let v3 = null;
    const draw3d = () => { v3?.destroy(); v3 = mount3d(view3d, p, cfg.catalog.devices, el); };
    const box3d = el('details', { class: 'pack3d-box', ontoggle: () => { if (box3d.open) draw3d(); else { v3?.destroy(); v3 = null; clear(view3d); } } },
      el('summary', { class: 'small' }, 'Show how to pack it (3D)'), view3d);
    let t3;
    const changed3d = () => { if (box3d.open) { clearTimeout(t3); t3 = setTimeout(draw3d, 250); } };
    const numInput = (key, label) => el('label', {}, label, el('input', {
      type: 'number', step: '0.1', min: '0', inputmode: 'decimal', value: p[key] ?? '',
      oninput: (e) => {
        p[key] = e.target.value;
        if (key === 'weight') p.weight_estimated = false;
        // Changing a poly bag's size makes it a box; changing its weight keeps it a poly bag.
        p.source = p.source === 'manual' ? 'manual' : isPolyBag(p) && key === 'weight' ? 'polybag' : 'override';
        onChange();
        if (key !== 'weight') changed3d();
      },
    }));
    const options = (p.options || []).map((o, oi) => el('button', {
      class: `opt ${p.selected_option === oi ? 'sel' : ''}`,
      title: o.note,
      onclick: () => {
        Object.assign(p, { length: o.length, width: o.width, height: o.height, weight: o.weight, weight_estimated: o.weight_estimated, source: o.source, notes: [o.note], selected_option: oi });
        onChange(); rerender();
      },
    }, `${oi === 0 ? '★ ' : ''}${dimsTxt(o)} · ${o.source === 'polybag' ? 'poly bag' : o.source === 'rule' ? 'confirmed' : o.source.startsWith('carton') ? 'carton' : 'computed'} · ${o.fill}% full`));

    const weightField = numInput('weight', 'Weight (lb)');
    const bagBtn = el('button', {
      class: `opt bag ${isPolyBag(p) ? 'sel' : ''}`, type: 'button', title: 'Ship these devices in a 13 × 11 × 2 poly bag instead of a box',
      onclick: () => { usePolyBag(p); onChange(); rerender(); },
    }, isPolyBag(p) ? '✓ Poly bag 13×11×2' : 'Poly bag 13×11×2');

    const contentsEdit = el('div', { class: 'contents-edit' }, cfg.catalog.devices.map((d) => {
      const c = (p.contents || []).find((x) => x.device === d.code);
      return el('label', {}, d.code, el('input', {
        type: 'number', min: '0', inputmode: 'numeric', value: c?.quantity || '',
        oninput: (e) => {
          const q = Math.floor(Number(e.target.value)) || 0;
          p.contents = (p.contents || []).filter((x) => x.device !== d.code);
          if (q > 0) p.contents.push({ device: d.code, quantity: q });
          if (isPolyBag(p) && p.weight_estimated) { p.weight = polyBagWeight(p.contents); weightField.querySelector('input').value = p.weight; }
          onChange();
          changed3d();
          head.querySelector('.contents').textContent = `${isPolyBag(p) ? 'Poly bag' : 'Package'} ${idx + 1}: ${contentsText(p)}`;
        },
      }));
    }));

    const head = el('div', { class: 'head' },
      el('span', { class: 'contents' }, `${isPolyBag(p) ? 'Poly bag' : 'Package'} ${idx + 1}: ${contentsText(p)}`),
      el('button', { class: 'x', 'aria-label': 'Remove package', onclick: () => { packages.splice(idx, 1); onChange(); rerender(); } }, '×'));

    root.append(el('div', { class: 'pkg' },
      head,
      el('div', { class: 'opts' }, options, (p.options || []).some((o) => o.source === 'polybag') ? null : bagBtn),
      el('div', { class: 'muted small' }, (p.notes || []).join(' · ')),
      el('div', { class: 'dims' }, numInput('length', 'L (in)'), numInput('width', 'W (in)'), numInput('height', 'H (in)'), weightField),
      p.weight_estimated ? el('div', { class: 'est' }, `Estimated weight — weigh the packed ${isPolyBag(p) ? 'bag' : 'box'} and enter the real weight.`) : null,
      p.contents?.length ? box3d : null,
      el('details', {}, el('summary', { class: 'small' }, 'Edit contents / save as confirmed packing'),
        contentsEdit,
        el('div', { class: 'row' }, el('button', { onclick: (e) => saveCorrection(e.target, p) }, 'Save as confirmed packing')))));
  });
}

async function saveCorrection(btn, p) {
  if (!p.contents?.length) return toast('List the devices in this package first.');
  if (!(Number(p.length) > 0 && Number(p.width) > 0 && Number(p.height) > 0)) return toast('Enter the box dimensions first.');
  const weight = p.weight_estimated ? null : Number(p.weight) || null;
  const text = `Save as confirmed: ${contentsText(p)} in ${dimsTxt(p)}${weight ? `, ${weight} lb` : ''}? Future orders will use this box first.`;
  if (!confirm(text)) return;
  await busy(btn, async () => {
    cfg.catalog = await api('POST', '/api/corrections', { contents: p.contents, length: p.length, width: p.width, height: p.height, weight });
    p.source = 'rule';
    toast('Saved as confirmed packing.');
  });
}

function validPackages(packages) {
  if (!packages.length) throw new Error('Add at least one package.');
  return packages.map((p, i) => {
    const o = { length: Number(p.length), width: Number(p.width), height: Number(p.height), weight: Number(p.weight), contents: p.contents || [] };
    for (const k of ['length', 'width', 'height', 'weight']) if (!(o[k] > 0)) throw new Error(`Package ${i + 1}: enter ${k}.`);
    return o;
  });
}

// ======================= SHIP: rates & purchase =======================
function renderFromSummary() {
  if (!cfg) return;
  const a = cfg.addresses;
  const printed = cfg.sender_mode === 'physical_origin' ? a.physical_origin : a.printed_sender;
  const line = (x) => `${x.street1}${x.street2 ? ' ' + x.street2 : ''}, ${x.city}, ${x.state} ${x.zip}`;
  const sf = ship.shipFrom;
  const isRet = ship.kind === 'return';
  $('#shipFromLabel').textContent = isRet ? 'Return goes to' : 'Ship from';
  $('#shipFromSeg [data-sf=physical]').classList.toggle('hidden', isRet);
  $('#returnToOtherWrap').classList.add('hidden');
  if (isRet && sf.mode === 'physical') { sf.mode = 'default'; setSegment($('#shipFromSeg'), 'sf', 'default'); }
  $('#shipFromOther').classList.toggle('hidden', sf.mode !== 'other');
  const other = readFromForm();
  const otherLine = other.street1 ? line(other) : '(enter the address below)';
  $('#fromSummary').textContent = isRet
    ? `Return label: customer → ${sf.mode === 'other' ? otherLine : line(a.physical_origin)}`
    : sf.mode === 'other'
      ? `Ship from: ${otherLine} (printed on the label and used for returns)`
      : sf.mode === 'physical'
        ? `Ship from: ${line(a.physical_origin)} (printed and returns)`
        : `Ship from: ${line(printed)} (printed on the label and used for returns)`;
}

function resetRates() {
  ship.shipment = null;
  ship.selectedRate = null;
  clear($('#ratesList'));
  $('#rateActions').classList.add('hidden');
  $('#verifyBox').classList.add('hidden');
  ['#vWeight', '#vDims', '#vBattery'].forEach((s) => { $(s).checked = false; });
  renderSummary();
}

$('#rateBtn').addEventListener('click', (e) => busy(e.target, () => compareRates()));

// Compare rates checks the Ship to address with the carrier first. If it fails, or the
// carrier suggests a different one, the choice is shown here before any prices.
async function compareRates({ skipCheck = false } = {}) {
  if (!skipCheck && addrKey(readRecipient()) !== addrPassed) {
    let res = null;
    try { res = await checkAddress({ onUse: () => compareRates().catch((x) => toast(x.message, 6000)) }); } catch (err) {
      $('#validateMsgs').append(msg('warn', `Address check didn't work (${err.message}). Rates are shown anyway.`));
    }
    if (res && !res.ok) {
      const box = clear($('#ratesList'));
      const s = res.suggestion;
      box.append(el('div', { class: 'msg warn addr-gate' },
        el('strong', {}, res.v.is_valid === false ? 'UPS/FedEx could not verify this address.' : 'The carrier suggests a different address.'),
        res.diffs.length ? el('div', {}, `Suggested: ${[s.street1, s.street2, s.city, s.state, s.zip].filter(Boolean).join(', ')}`) : null,
        ...res.v.messages.map((m) => el('div', { class: 'small' }, m)),
        el('div', { class: 'row wrap' },
          res.diffs.length ? el('button', { class: 'btn primary small', onclick: (e) => busy(e.target, async () => {
            fillRecipient({ ...readRecipient(), ...pick(s, res.diffs) }); toast('Suggestion applied'); await compareRates();
          }) }, 'Use suggestion & compare rates') : null,
          el('button', { class: 'btn small', onclick: (e) => busy(e.target, () => compareRates({ skipCheck: true })) }, 'Keep my address & compare rates'))));
      box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      return;
    }
  }
  const body = {
    recipient: readRecipient(),
    parcels: validPackages(ship.packages),
    items: ship.items.filter((i) => i.device),
    order_number: $('#orderNumber').value.trim(),
    ship_from: readShipFrom(),
    device_list: shipDevices.get(),
    ship_date: $('#shipDate').value,
    customs: customs.get(),
  };
  const s = await api('POST', ship.kind === 'return' ? '/api/returns' : '/api/rates', body);
  showShipmentRates(s);
}

// ---- ship date: empty = today; up to 14 days ahead ----
const dayKey = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
function setShipDate(v) {
  const inp = $('#shipDate');
  inp.min = dayKey(Date.now());
  inp.max = dayKey(Date.now() + 14 * 86400_000);
  inp.value = v && v > inp.min ? v : '';
}
/** When the package is handed over: the stored ship date if still ahead, otherwise now. */
const shipFrom = (shipDate) => Math.max(Date.now(), shipDate ? Date.parse(`${shipDate}T12:00:00`) : 0);
setShipDate('');
// Changing the date after rates are shown asks UPS/FedEx again for that day.
let shipDateTimer = null;
$('#shipDate').addEventListener('change', () => {
  clearTimeout(shipDateTimer); // typing a date fires a change per part: wait until it settles
  shipDateTimer = setTimeout(async () => {
    if (!ship.shipment || ship.finished) return;
    const inp = $('#shipDate');
    inp.disabled = true;
    try {
      showShipmentRates(await api('POST', `/api/shipments/${ship.shipment.id}/rerate`, { ship_date: inp.value }));
    } catch (e) { toast(e.message, 6000); } finally { inp.disabled = false; }
  }, 700);
});

function sortRates(rates) {
  const pref = cfg.carrier_preference;
  const r = [...rates].sort((a, b) => Number(a.amount) - Number(b.amount));
  if (pref === 'ups' || pref === 'fedex') r.sort((a, b) => (b.carrier.toLowerCase() === pref) - (a.carrier.toLowerCase() === pref));
  return r;
}

// "Arrives Fri, Dec 11 · 2 business days" if shipped today.
function arrivalText(r, shipDate) {
  if (r.estimated_days == null) return r.duration_terms || 'No delivery estimate from the carrier';
  return `Arrives ${fmtDay(arrivalDate(r.estimated_days, shipFrom(shipDate)))} · ${r.estimated_days} business day${r.estimated_days === 1 ? '' : 's'}`;
}
/** Shipment lists: company first, contact name after it in grey; contact alone if there is no company. */
function whoEls(s, retPrefix) {
  const r = s.recipient || {};
  const company = (r.company || '').trim(), name = (r.name || '').trim();
  const pre = s.kind === 'return' ? retPrefix : '';
  if (company) return el('span', {}, el('strong', {}, pre + company), name && name.toLowerCase() !== company.toLowerCase() ? el('span', { class: 'muted small' }, ' · ' + name) : null);
  return el('strong', {}, pre + (name || '—'));
}

const TRACK_WORDS = {
  PRE_TRANSIT: 'Label created, not scanned yet', TRANSIT: 'In transit', DELIVERED: 'Delivered',
  RETURNED: 'Returned to sender', FAILURE: 'Delivery problem', UNKNOWN: 'No tracking info yet',
};
const trackWords = (st) => TRACK_WORDS[String(st || '').toUpperCase()] || String(st || '');
function trackLine(st, at) {
  if (!st) return '';
  const ago = at ? Math.round((Date.now() - at) / 60000) : null;
  const when = ago == null ? '' : ago < 2 ? 'just now' : ago < 60 ? `${ago} min ago` : ago < 1440 ? `${Math.round(ago / 60)} h ago` : `${Math.round(ago / 1440)} d ago`;
  return ` · ${trackWords(st)}${when ? ` (checked ${when})` : ''}`;
}
function deliveryBadge(s) {
  const d = s.delivery;
  if (!d) return null;
  const exp = d.expected ? fmtDay(d.expected) : '';
  const eta = d.eta && d.eta !== d.expected ? fmtDay(d.eta) : '';
  switch (d.state) {
    case 'delayed': return el('span', { class: 'dstate delayed' }, `Delayed in transit${exp ? ' · was due ' + exp : ''}${eta ? ' · now ' + eta : ''}`);
    case 'on_schedule': return el('span', { class: 'dstate ok' }, d.cleared ? `Delay cleared · was due ${exp}` : `On schedule · arrives ${eta || exp}`);
    case 'waiting': return el('span', { class: 'dstate wait' }, 'Label made · not picked up yet');
    case 'delivered': return el('span', { class: `dstate ${d.late ? 'late' : 'done'}` }, d.late ? 'Delivered late' : 'Delivered');
    case 'problem': return el('span', { class: 'dstate delayed' }, `${s.tracking_status === 'RETURNED' ? 'Returned to sender' : 'Delivery problem'}`);
    default: return null;
  }
}

function showShipmentRates(s) {
  ship.shipment = s;
  ship.selectedRate = null;
  const box = clear($('#ratesList'));
  if (s.notes) box.append(msg('info', s.notes));
  if (!s.rates?.length) {
    box.append(msg('bad', 'No UPS/FedEx rates came back. Check the address, package sizes, and that your carrier accounts are selected in Settings.'));
    return;
  }
  const cheapest = Math.min(...s.rates.map((r) => Number(r.amount)));
  const fastest = Math.min(...s.rates.map((r) => r.estimated_days ?? 99));
  const carrierOf = (r) => String(r.carrier || '').toLowerCase().includes('fedex') ? 'fedex' : String(r.carrier || '').toLowerCase().includes('ups') ? 'ups' : 'other';
  const carriers = new Set(s.rates.map(carrierOf));
  const applyCarrierFilter = (c) => {
    localStorage.setItem('bw_rate_carrier', c);
    $$('.rate', box).forEach((row) => {
      const hide = c !== 'all' && row.dataset.carrier !== c;
      row.classList.toggle('hidden', hide);
      if (hide && row.classList.contains('sel')) {
        row.classList.remove('sel'); $('input', row).checked = false;
        ship.selectedRate = null; renderSummary();
      }
    });
  };
  const bar = el('div', { class: 'rate-bar' });
  box.append(bar);
  if (carriers.size > 1) {
    const seg = el('div', { class: 'seg small-seg rate-filter' },
      el('button', { type: 'button', 'data-rc': 'all' }, `All (${s.rates.length})`),
      ...['ups', 'fedex'].filter((c) => carriers.has(c)).map((c) =>
        el('button', { type: 'button', 'data-rc': c }, `${c === 'ups' ? 'UPS' : 'FedEx'} (${s.rates.filter((r) => carrierOf(r) === c).length})`)));
    bar.append(seg);
    segment(seg, 'rc', applyCarrierFilter);
  }
  // Sort: cheapest first, or quickest delivery first (same speed → cheaper first; no estimate → last).
  const rowsByRate = new Map();
  const listBox = el('div', { class: 'rate-rows' });
  const applySort = (mode) => {
    localStorage.setItem('bw_rate_sort', mode);
    const days = (r) => r.estimated_days ?? 999;
    const order = mode === 'fastest'
      ? [...s.rates].sort((a, b) => days(a) - days(b) || Number(a.amount) - Number(b.amount))
      : sortRates(s.rates);
    for (const r of order) listBox.append(rowsByRate.get(r));
  };
  const sortSeg = el('div', { class: 'seg small-seg rate-sort' },
    el('button', { type: 'button', 'data-rs': 'cheapest' }, 'Cheapest'),
    el('button', { type: 'button', 'data-rs': 'fastest' }, 'Quickest delivery'));
  bar.append(el('div', { class: 'rate-sort-wrap' }, el('span', { class: 'muted' }, 'Sort'), sortSeg));
  segment(sortSeg, 'rs', applySort);
  box.append(listBox);
  for (const r of s.rates) {
    const radio = el('input', { type: 'radio', name: 'rate', value: r.object_id });
    const row = el('label', { class: 'rate', 'data-carrier': carrierOf(r) }, radio,
      el('div', { class: 'svc' }, el('strong', {}, `${r.carrier} ${r.service}`),
        Number(r.amount) === cheapest ? el('span', { class: 'tag' }, 'Cheapest') : null,
        r.estimated_days != null && r.estimated_days === fastest ? el('span', { class: 'tag' }, 'Fastest') : null,
        el('div', { class: 'small arrive' }, arrivalText(r, s.ship_date)),
        r.account_label ? el('div', { class: `acct ${r.account_shippo ? 'shippo' : 'own'}` }, r.account_label) : null),
      el('div', { class: 'amt' }, money(withFee(r.amount, s), r.currency),
        feeNote(r.amount, s, r.currency) ? el('div', { class: 'fee-note' }, feeNote(r.amount, s, r.currency)) : null));
    radio.addEventListener('change', () => {
      ship.selectedRate = r.object_id;
      $$('.rate', box).forEach((x) => x.classList.toggle('sel', x === row));
      renderSummary();
    });
    rowsByRate.set(r, row);
  }
  const sortStart = localStorage.getItem('bw_rate_sort') === 'fastest' ? 'fastest' : 'cheapest';
  setSegment(sortSeg, 'rs', sortStart);
  applySort(sortStart);
  if (carriers.size > 1) {
    const saved = localStorage.getItem('bw_rate_carrier');
    const start = saved && (saved === 'all' || carriers.has(saved)) ? saved : 'all';
    setSegment($('.rate-filter', box), 'rc', start);
    applyCarrierFilter(start);
  }
  box.append(el('div', { class: 'muted small' }, `Quote #${s.id} saved ${fmtDate(s.rated_at)} · shipping ${s.ship_date && shipFrom(s.ship_date) > Date.now() ? fmtDay(new Date(`${s.ship_date}T12:00:00`)) : 'today'}${s.test_mode ? ' · TEST rates' : ''}`));
  $('#rateActions').classList.remove('hidden');
  $('#verifyBox').classList.remove('hidden');
  renderBatteryInfo(s);
  renderSummary();
}

function renderBatteryInfo(s) {
  const codes = new Set();
  for (const p of s.parcels || []) for (const c of p.contents || []) codes.add(c.device);
  for (const i of s.items || []) if (i.device) codes.add(i.device);
  const notes = cfg.catalog.devices.filter((d) => codes.has(d.code) && d.battery_info).map((d) => `${d.code}: ${d.battery_info}`);
  const box = clear($('#batteryInfo'));
  if (notes.length) box.append(el('ul', {}, notes.map((n) => el('li', {}, n))));
  else box.append('No battery notes are saved for these devices yet (add them in Settings → Devices).');
}

$('#buyBtn').addEventListener('click', (e) => busy(e.target, async () => {
  if (!ship.shipment) throw new Error('Get rates first.');
  if (!ship.selectedRate) throw new Error('Choose a rate.');
  const verification = { weight_verified: $('#vWeight').checked, dimensions_verified: $('#vDims').checked, battery_verified: $('#vBattery').checked };
  if (!verification.weight_verified || !verification.dimensions_verified || !verification.battery_verified) {
    throw new Error('Tick all three checks before buying a label.');
  }
  const rate = ship.shipment.rates.find((r) => r.object_id === ship.selectedRate);
  const live = !cfg.test_mode;
  if (!confirm(`${live ? 'BUY LIVE POSTAGE' : 'Buy TEST label'}: ${rate.carrier} ${rate.service} for ${money(rate.amount, rate.currency)} postage${serviceFee(ship.shipment) ? ` (+ ${money(serviceFee(ship.shipment))} service fee = ${money(withFee(rate.amount, ship.shipment))})` : ''}?`)) return;
  // Keep the order's device list as it is now (it may have been added after Compare rates).
  await api('PUT', `/api/shipments/${ship.shipment.id}/device-list`, { device_list: shipDevices.get() });
  let s;
  try {
    s = await api('POST', `/api/shipments/${ship.shipment.id}/buy`, { rate_id: ship.selectedRate, verification });
  } catch (err) {
    if (err.status !== 409) throw err;
    if (!confirm(err.message)) { showShipmentRates(err.data.shipment); return; }
    s = await api('POST', `/api/shipments/${ship.shipment.id}/buy`, { rate_id: err.data.rate_id, verification, accept_new_price: true });
  }
  ship.finished = true;
  discardDraft();
  showLabel(s);
  cfg = await api('GET', '/api/config');
}));

$('#saveQuoteBtn').addEventListener('click', () => {
  if (!ship.shipment) return;
  toast(`Kept as quote #${ship.shipment.id} — find it under Quotes.`);
  discardDraft();
  resetShip();
});

/** After a label is bought: show / download the order's device list. */
function deviceListButtons(s) {
  const n = s.device_list?.rows?.length || 0;
  const name = `${s.order_number || s.device_list.wo || ''} - Devices.xlsx`;
  const list = el('div', { class: 'devshow hidden' },
    el('p', { class: 'small muted' }, `${n} device${n === 1 ? '' : 's'} · ${name}`),
    table(s.device_list.columns, s.device_list.rows.map((r) => el('tr', {}, r.map((v) => el('td', {}, v))))));
  const show = el('button', { type: 'button' }, `Show device list (${n})`);
  show.addEventListener('click', () => {
    const open = list.classList.toggle('hidden') === false;
    show.textContent = open ? 'Hide device list' : `Show device list (${n})`;
  });
  return [show, el('a', { class: 'button', href: `/api/shipments/${s.id}/devices.xlsx`, download: '', title: name }, 'Download device list'), list];
}

function labelLinks(s) {
  const n = s.selected_rate?.label_urls?.length || (s.label_url ? 1 : 0);
  if (!n) return [];
  const all = n > 1 ? ` (${n} labels)` : '';
  const zpl = s.label_file_type === 'ZPLII';
  return [
    zpl ? null : el('a', { class: 'button', href: `/api/shipments/${s.id}/label?view=1`, target: '_blank', rel: 'noopener' }, `Open label to print${all}`),
    el('a', { class: 'button', href: `/api/shipments/${s.id}/label`, download: '' }, `Download label${all}`),
    // Customs: Shippo's commercial invoice, printed and put in the pouch with the label.
    /^https:\/\//.test(s.selected_rate?.commercial_invoice_url || '') ? el('a', { class: 'button', href: s.selected_rate.commercial_invoice_url, target: '_blank', rel: 'noopener' }, 'Open customs invoice') : null,
  ];
}

function showLabel(s) {
  const card = $('#labelCard');
  card.classList.remove('hidden');
  const box = clear($('#labelInfo'));
  box.append(
    msg('ok', `${s.test_mode ? 'TEST label' : 'Label'} purchased: ${s.carrier} ${s.service} — ${money(withFee(s.amount, s), s.currency)}${serviceFee(s) ? ` (${feeNote(s.amount, s, s.currency)})` : ''}`),
    el('p', {}, 'Tracking: ', s.tracking_url ? el('a', { href: s.tracking_url, target: '_blank', rel: 'noopener' }, s.tracking_number) : s.tracking_number),
    el('div', { class: 'row wrap' }, labelLinks(s),
      s.device_list?.rows?.length ? deviceListButtons(s) : null,
      el('button', { onclick: () => reship(s) }, 'Reship'),
      s.kind === 'outbound' ? el('button', { onclick: () => startReturnFor(s) }, 'Create return label') : null,
      el('button', { class: 'link', onclick: () => resetShip() }, 'New shipment')),
    el('p', { class: 'muted small' }, s.label_file_type === 'ZPLII'
      ? 'ZPL file: send it to the Zebra printer (it will not display in Safari).'
      : 'Open the label, then print: Ctrl+P on Windows (Edge/Chrome), ⌘P on Mac, or Share → Print on iPhone. Choose the 4×6 thermal printer, paper size 4×6, scale 100% / “Actual size”.'));
  $('#rateActions').classList.add('hidden');
  $('#verifyBox').classList.add('hidden');
  renderSummary(s);
  card.scrollIntoView({ behavior: 'smooth' });
}

// ======================= PACKING CALCULATOR =======================
function renderCalcQty() {
  const box = clear($('#calcQty'));
  for (const d of cfg.catalog.devices) {
    box.append(el('label', {}, d.code, el('input', {
      type: 'number', min: '0', inputmode: 'numeric', value: calc.qty[d.code] || '',
      oninput: (e) => { calc.qty[d.code] = e.target.value; },
    })));
  }
}
segment($('#calcModeSeg'), 'mode', (m) => { calc.mode = m; });
$('#calcBtn').addEventListener('click', (e) => busy(e.target, async () => {
  const items = Object.entries(calc.qty).filter(([, q]) => Number(q) > 0).map(([device, quantity]) => ({ device, quantity: Number(quantity) }));
  if (!items.length) throw new Error('Enter at least one quantity.');
  const r = await api('POST', '/api/pack', { items, mode: calc.mode });
  calc.packages = r.packages;
  renderCalc();
  const box = clear($('#calcMsgs'));
  for (const w of r.warnings) box.append(msg('warn', w));
}));
$('#calcResetBtn').addEventListener('click', () => { calc.qty = {}; calc.packages = []; renderCalcQty(); renderCalc(); clear($('#calcMsgs')); });
$('#calcAddPkg').addEventListener('click', () => { calc.packages.push(blankPackage()); renderCalc(); });
$('#calcAddBag').addEventListener('click', () => { calc.packages.push(polyBagPackage()); renderCalc(); });
function renderCalc() {
  renderPackageEditor($('#calcPackages'), calc.packages, updateCalcTotal, renderCalc);
  updateCalcTotal();
}
function updateCalcTotal() {
  const w = calc.packages.reduce((s, p) => s + (Number(p.weight) || 0), 0);
  const est = calc.packages.some((p) => p.weight_estimated);
  $('#calcTotal').textContent = calc.packages.length ? `${calc.packages.length} package(s), ${w.toFixed(1)} lb${est ? ' (estimated)' : ''}` : '';
}
$('#calcToShip').addEventListener('click', () => {
  if (!calc.packages.length) return toast('Calculate packages first.');
  ship.items = Object.entries(calc.qty).filter(([, q]) => Number(q) > 0).map(([device, quantity]) => ({ device, quantity: Number(quantity) }));
  ship.packages = structuredClone(calc.packages);
  renderItems();
  renderShipPackages();
  resetRates();
  showTab('ship');
  toast('Devices and packages copied. Enter or paste the address.');
});

// ======================= QUOTES =======================
async function loadQuotes() {
  const box = clear($('#quotesList'));
  const list = await api('GET', '/api/shipments?status=quote');
  setQuoteCount(list.length);
  if (!list.length) { box.append(el('div', { class: 'empty' }, 'No saved quotes. Every rate check is saved here automatically.')); return; }
  // Select several quotes and delete them together.
  const checks = [];
  const selectAll = el('input', { type: 'checkbox', 'aria-label': 'Select all quotes' });
  const delSel = el('button', { class: 'btn danger small', disabled: true });
  const syncSel = () => {
    const n = checks.filter((c) => c.checked).length;
    delSel.disabled = !n;
    delSel.textContent = n ? `Delete selected (${n})` : 'Delete selected';
    selectAll.checked = checks.length > 0 && n === checks.length;
    selectAll.indeterminate = n > 0 && n < checks.length;
  };
  selectAll.addEventListener('change', () => { checks.forEach((c) => { c.checked = selectAll.checked; }); syncSel(); });
  delSel.addEventListener('click', (e) => busy(e.target, async () => {
    const ids = checks.filter((c) => c.checked).map((c) => Number(c.value));
    if (!ids.length || !confirm(`Delete ${ids.length} quote${ids.length === 1 ? '' : 's'}? This cannot be undone.`)) return;
    let failed = 0;
    for (const id of ids) { try { await api('DELETE', `/api/shipments/${id}`); } catch { failed++; } }
    toast(failed ? `Deleted ${ids.length - failed}; ${failed} could not be deleted` : `Deleted ${ids.length} quote${ids.length === 1 ? '' : 's'}`);
    loadQuotes();
  }));
  box.append(el('div', { class: 'bulkbar' }, el('label', { class: 'check' }, selectAll, el('span', {}, `Select all (${list.length})`)), delSel));
  syncSel();
  for (const s of list) {
    const pick = el('input', { type: 'checkbox', value: String(s.id), 'aria-label': 'Select quote' });
    pick.addEventListener('change', syncSel);
    checks.push(pick);
    const cheapest = s.rates?.length ? s.rates.reduce((a, b) => (Number(a.amount) <= Number(b.amount) ? a : b)) : null;
    box.append(el('div', { class: 'list-item' },
      el('div', { class: 'top' }, el('label', { class: 'pick' }, pick, whoEls(s, 'RETURN · ')),
        el('span', { class: 'muted small' }, fmtDate(s.created_at))),
      el('div', { class: 'muted small' }, `${s.recipient.city}, ${s.recipient.state} · ${s.parcels.length} pkg · order ${s.order_number || '—'}${s.test_mode ? ' · TEST' : ''}`),
      cheapest ? el('div', { class: 'small' }, `Cheapest ${money(withFee(cheapest.amount, s))} · ${cheapest.carrier} ${cheapest.service} · ${arrivalText(cheapest, s.ship_date)}`) : null,
      (() => {
        const withDays = (s.rates || []).filter((r) => r.estimated_days != null);
        if (!withDays.length) return null;
        const f = withDays.reduce((a, b) => (a.estimated_days < b.estimated_days || (a.estimated_days === b.estimated_days && Number(a.amount) <= Number(b.amount)) ? a : b));
        return f === cheapest ? null : el('div', { class: 'small' }, `Fastest ${money(withFee(f.amount, s))} · ${f.carrier} ${f.service} · ${arrivalText(f, s.ship_date)}`);
      })(),
      el('div', { class: 'row wrap' },
        el('button', { class: 'primary', onclick: (e) => busy(e.target, () => openQuote(s)) }, 'Open & buy'),
        el('button', { class: 'danger', onclick: async () => { if (confirm('Delete this quote?')) { await api('DELETE', `/api/shipments/${s.id}`); loadQuotes(); } } }, 'Delete'))));
  }
}

async function openQuote(s) {
  await saveDraftNow().catch(() => {});
  resetShip();
  ship.kind = s.kind;
  setSegment($('#kindSeg'), 'kind', s.kind);
  renderRecipientTitle(); renderFromSummary();
  fillRecipient(s.recipient);
  $('#orderNumber').value = s.order_number || '';
  ship.items = s.items?.length ? s.items.map((i) => ({ device: i.device || '', quantity: i.quantity || '' })) : [{ device: '', quantity: '' }];
  setShipDevices(s.device_list);
  setShipDate(s.ship_date);
  customs.set(s.customs);
  ship.packages = s.parcels.map((p) => ({ ...p, weight_estimated: true, source: 'saved', notes: ['From saved quote — re-weigh before buying'], options: [] }));
  renderItems(); renderShipPackages();
  $('#labelCard').classList.add('hidden');
  showTab('ship');
  // Rates expire: refresh any quote older than an hour.
  const fresh = s.rated_at && Date.now() - s.rated_at < 3600_000;
  showShipmentRates(fresh ? s : await api('POST', `/api/shipments/${s.id}/rerate`, {}));
  $('#ratesList').scrollIntoView({ behavior: 'smooth' });
}

// ======================= HISTORY =======================
let historyTimer;
let historyFilter = 'all'; // all | transit | delayed | nolabel | log
$('#delayedFilter').addEventListener('click', () => { historyFilter = historyFilter === 'delayed' ? 'all' : 'delayed'; loadHistory(); });
$('#transitFilter').addEventListener('click', () => { historyFilter = historyFilter === 'transit' ? 'all' : 'transit'; loadHistory(); });
$('#allFilter').addEventListener('click', () => { historyFilter = 'all'; loadHistory(); });
$('#devlogFilter').addEventListener('click', () => { historyFilter = historyFilter === 'log' ? 'all' : 'log'; loadHistory(); });
$('#nolabelFilter').addEventListener('click', () => { historyFilter = historyFilter === 'nolabel' ? 'all' : 'nolabel'; loadHistory(); });
$('#fordFilter').addEventListener('change', () => loadHistory());
// On the way = bought, not delivered/returned, not delayed (delayed has its own count).
const isDelayed = (s) => s.status === 'purchased' && ['delayed', 'problem'].includes(s.delivery?.state);
const isInTransit = (s) => s.status === 'purchased' && ['on_schedule', 'unknown'].includes(s.delivery?.state);
/** "Clear delay" button for a delayed label (not for returned / failed ones). */
function clearDelayBtn(s, after) {
  if (s.delivery?.state !== 'delayed') return null;
  return el('button', { title: 'The package is fine (e.g. it shipped a day after the label was made). Stop showing it as delayed.',
    onclick: (e) => busy(e.target, async () => { await api('POST', `/api/shipments/${s.id}/clear-delay`); toast('Delay cleared'); after(); }) }, 'Clear delay');
}
function openHistory(filter) { historyFilter = filter; $('#historySearch').value = ''; showTab('history'); }
$('#historySearch').addEventListener('input', () => { clearTimeout(historyTimer); historyTimer = setTimeout(loadHistory, 300); });
// History = labels bought here + device lists for devices shipped without a label, newest first.
async function loadHistory() {
  const q = $('#historySearch').value.trim();
  $('#devlogFilter').classList.toggle('active', historyFilter === 'log');
  $('#allFilter').classList.toggle('active', historyFilter === 'all');
  if (historyFilter === 'log') {
    // Device log: every change to any device list, newest first; the search finds a serial's whole story.
    const log = await api('GET', `/api/device-log?q=${encodeURIComponent(q)}`);
    for (const id of ['#nolabelFilter', '#delayedFilter', '#transitFilter']) $(id).classList.remove('active');
    $('#fordFilter').classList.add('hidden');
    const box = clear($('#historyList'));
    box.append(el('p', { class: 'small muted' }, 'Every device added, removed, shipped with a label, voided or deleted. Entries are kept for good and cannot be changed or deleted.'));
    if (!log.length) box.append(el('div', { class: 'empty' }, q ? 'Nothing in the log matches that search.' : 'Nothing logged yet. Changes to device lists show up here from now on.'));
    let day = '';
    for (const e of log) {
      const h = dayHeading(e.at);
      if (h !== day) { day = h; box.append(el('h3', { class: 'hist-day' }, h)); }
      box.append(deviceLogItem(e, devHelpers));
    }
    return;
  }
  const ford = historyFilter === 'nolabel' ? $('#fordFilter').value : '';
  const [ships, lists] = await Promise.all([
    api('GET', `/api/shipments?q=${encodeURIComponent(q)}`),
    api('GET', `/api/device-lists?q=${encodeURIComponent(q)}&ford=${ford}`).catch(() => []),
  ]);
  let list = ships.filter((s) => s.status !== 'quote');
  const nb = $('#nolabelFilter');
  nb.replaceChildren('No label', el('em', { class: 'count' }, String(lists.length)));
  nb.classList.toggle('active', historyFilter === 'nolabel');
  $('#fordFilter').classList.toggle('hidden', historyFilter !== 'nolabel');
  const delayed = list.filter(isDelayed);
  const transit = list.filter(isInTransit);
  const fb = $('#delayedFilter');
  fb.replaceChildren('Delayed', delayed.length ? el('em', { class: 'count bad' }, String(delayed.length)) : '');
  fb.classList.toggle('active', historyFilter === 'delayed');
  const tb = $('#transitFilter');
  tb.replaceChildren('In transit', el('em', { class: 'count' }, String(transit.length)));
  tb.classList.toggle('active', historyFilter === 'transit');
  if (historyFilter === 'delayed') list = delayed;
  if (historyFilter === 'transit') list = transit;
  const entries = [
    ...(historyFilter === 'nolabel' ? [] : list.map((s) => ({ t: s.created_at, node: () => historyItem(s, loadHistory) }))),
    ...(['all', 'nolabel'].includes(historyFilter) ? lists.map((d) => ({ t: d.updated_at, node: () => deviceListItem(d, devHelpers, {
      isAdmin: () => cfg?.user?.role === 'admin', onOpen: (full) => openDevlistEditor(full), onDeleted: () => loadHistory(), more: moreMenu }) })) : []),
  ].sort((a, b) => b.t - a.t);
  const box = clear($('#historyList'));
  if (!entries.length) {
    box.append(el('div', { class: 'empty' }, q ? 'Nothing matches that search.'
      : historyFilter === 'nolabel' ? 'No device lists yet. Use “+ Device list (no label)” for devices shipped without a label from here (Ford, freight…).'
        : 'No shipments yet. Labels you buy and device lists you make show up here.'));
    return;
  }
  let day = '';
  for (const e of entries) {
    const h = dayHeading(e.t);
    if (h !== day) { day = h; box.append(el('h3', { class: 'hist-day' }, h)); }
    box.append(e.node());
  }
}

/** One shipment in History (also used under a customer). `reload` redraws the list it sits in. */
function historyItem(s, reload) {
  const trackOut = el('div', { class: 'small muted' });
  const trackSpan = el('span', { class: 'muted' }, trackLine(s.tracking_status, s.tracking_updated_at));
  const n = s.device_list?.rows?.length || 0;
  const labels = s.selected_rate?.label_urls?.length || (s.label_url ? 1 : 0);
  const zpl = s.label_file_type === 'ZPLII';
  const btn = (label, onclick, cls = '') => el('button', { class: `btn small ${cls}`.trim(), type: 'button', onclick }, label);
  const link = (label, href, extra = {}) => el('a', { class: 'btn small', href, ...extra }, label);
  const track = btn('Track', (e) => busy(e.target, async () => {
    const r = await api('POST', `/api/shipments/${s.id}/track`);
    trackSpan.textContent = trackLine(r.tracking.status, Date.now());
    clear(trackOut).append(`${r.tracking.details || trackWords(r.tracking.status)}${r.tracking.eta ? ' · ETA ' + new Date(r.tracking.eta).toLocaleDateString() : ''}`);
  }));
  const devices = btn(n ? `Devices (${n})` : 'Add devices', () => openShipmentDevlist(s));
  const delBtn = (what, extra = '') => el('button', { class: 'danger', type: 'button', onclick: (e) => busy(e.target, async () => {
    if (!confirm(`Delete this ${what} from history?${extra}`)) return;
    await api('DELETE', `/api/shipments/${s.id}`); toast('Deleted'); reload();
  }) }, 'Delete');
  const all = labels > 1 ? ` (${labels})` : '';
  let actions = [];
  let more = [];
  if (s.status === 'purchased') {
    actions = [
      labels ? (zpl ? link(`Download label${all}`, `/api/shipments/${s.id}/label`, { download: '' })
        : link(`Print label${all}`, `/api/shipments/${s.id}/label?view=1`, { target: '_blank', rel: 'noopener' })) : null,
      track, devices];
    more = [
      labels && !zpl ? el('a', { href: `/api/shipments/${s.id}/label`, download: '' }, `Download label${all}`) : null,
      /^https:\/\//.test(s.selected_rate?.commercial_invoice_url || '') ? el('a', { href: s.selected_rate.commercial_invoice_url, target: '_blank', rel: 'noopener' }, 'Customs invoice') : null,
      n ? el('a', { href: `/api/shipments/${s.id}/devices.xlsx`, download: '' }, 'Download device list') : null,
      clearDelayBtn(s, reload),
      el('button', { type: 'button', onclick: () => reship(s) }, 'Reship'),
      s.kind === 'outbound' ? el('button', { type: 'button', onclick: () => startReturnFor(s) }, 'Return label') : null,
      el('button', { type: 'button', onclick: async () => { showTab('rma'); await rmaTab.startFrom(s); } }, 'Start RMA'),
      el('button', { class: 'danger', type: 'button', onclick: (e) => busy(e.target, async () => {
        if (!confirm('Void this label and request a refund? Only do this if it has not been used.')) return;
        await api('POST', `/api/shipments/${s.id}/void`);
        reload();
      }) }, 'Void label'),
    ];
  } else if (s.status === 'voided') {
    actions = [btn('Reship', () => reship(s)), n ? devices : null];
    more = [n ? el('a', { href: `/api/shipments/${s.id}/devices.xlsx`, download: '' }, 'Download device list') : null,
      delBtn(`voided label (${s.tracking_number || 'order ' + (s.order_number || '—')})`, n ? ` Its device list (${n}) goes with it.` : '')];
  } else if (s.status === 'error') {
    actions = [btn('Try again', () => reship(s))];
    more = [delBtn('failed label attempt')];
  }
  const fee = s.amount ? money(withFee(s.amount, s), s.currency) + (serviceFee(s) ? ` (${feeNote(s.amount, s, s.currency)})` : '') : '';
  const meta = [
    [s.recipient.city, s.recipient.state].filter(Boolean).join(', '),
    s.order_number ? `Order ${s.order_number}` : '',
    [s.carrier, s.service].filter(Boolean).join(' ') + (s.selected_rate?.account_label ? ` (${s.selected_rate.account_label})` : ''),
    fee, s.test_mode ? 'TEST' : '', s.created_by || '',
  ].filter((x) => x && x.trim()).join(' · ');
  return el('div', { class: `list-item hrow ${s.status}` },
    el('div', { class: 'top' },
      el('span', { class: 'hrow-title' }, el('span', { class: `status ${s.status}` }, s.status === 'purchased' ? 'Label' : s.status), ' ', whoEls(s, 'RETURN · ')),
      el('span', { class: 'muted small' }, fmtTime(s.created_at))),
    el('div', { class: 'muted small' }, meta),
    (s.delivery || s.tracking_number) ? el('div', { class: 'hrow-track small' }, deliveryBadge(s),
      s.tracking_number ? el('span', {}, el('span', { class: 'muted' }, 'Tracking '), s.tracking_url ? el('a', { href: s.tracking_url, target: '_blank', rel: 'noopener' }, s.tracking_number) : s.tracking_number, ' ', trackSpan) : null) : null,
    s.status === 'error' && s.notes ? msg('bad', s.notes) : null,
    trackOut,
    actions.length || more.length ? el('div', { class: 'hrow-actions' }, ...actions, moreMenu(more)) : null);
}
const fmtTime = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
/** “More ▾” menu for the less used actions (keeps each History row to a few buttons). */
function moreMenu(items) {
  items = items.filter(Boolean);
  if (!items.length) return null;
  for (const i of items) i.classList.add('more-item');
  return el('details', { class: 'more' }, el('summary', { class: 'btn small' }, 'More ▾'), el('div', { class: 'more-menu' }, ...items));
}
// Only one More menu open; a click elsewhere (or on an item) closes it.
document.addEventListener('click', (e) => {
  for (const d of document.querySelectorAll('details.more[open]')) {
    if (!d.contains(e.target) || e.target.closest('.more-item')) d.open = false;
  }
});
/** History is grouped by day: Today, Yesterday, then the date. */
function dayHeading(ms) {
  const d = new Date(ms); const t = new Date(); const y = new Date(); y.setDate(t.getDate() - 1);
  const same = (a, b) => a.toDateString() === b.toDateString();
  return same(d, t) ? 'Today' : same(d, y) ? 'Yesterday'
    : d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', ...(d.getFullYear() !== t.getFullYear() ? { year: 'numeric' } : {}) });
}

// Reship: start a new shipment to the same address with the same devices and
// boxes. Nothing is bought until rates are compared and a label is chosen.
async function reship(s) {
  await saveDraftNow().catch(() => {});
  resetShip();
  ship.kind = s.kind === 'return' ? 'return' : 'outbound';
  setSegment($('#kindSeg'), 'kind', ship.kind);
  renderRecipientTitle(); renderFromSummary();
  fillRecipient(s.recipient);
  $('#orderNumber').value = s.order_number || '';
  ship.items = s.items?.length ? s.items.map((i) => ({ device: i.device || '', quantity: i.quantity || '' })) : [{ device: '', quantity: '' }];
  setShipDevices(s.device_list);
  customs.set(s.customs);
  ship.packages = (s.parcels || []).map((p) => ({
    length: p.length, width: p.width, height: p.height, weight: p.weight, contents: p.contents || [],
    weight_estimated: true, source: 'reship', notes: [`Same as the shipment of ${fmtDate(s.created_at)} — re-weigh before buying`], options: [],
  }));
  renderItems(); renderShipPackages();
  showTab('ship');
  $('#pageTitle').textContent = ship.kind === 'return' ? 'Return label (reship)' : 'Reship';
  toast('Copied address, devices and boxes. Check them, then compare rates.', 5000);
}

async function startReturnFor(s) {
  if (!confirm(`Create a return label from ${s.recipient.name || s.recipient.company} back to BeWhere?`)) return;
  const r = await api('POST', `/api/shipments/${s.id}/return`, {});
  await openQuote(r);
}

// ======================= SETTINGS =======================
function addrForm(root, addr) {
  clear(root);
  for (const f of ADDRESS_FIELDS) {
    const input = el('input', { 'data-f': f, value: addr?.[f] || '', type: f === 'phone' ? 'tel' : 'text' });
    if (f === 'phone' && !addr?.phone) input.classList.add('missing');
    root.append(el('label', { class: ['name', 'company', 'street1', 'street2'].includes(f) ? 'span2' : '' },
      f === 'phone' ? 'phone (required by UPS/FedEx)' : f, input));
  }
}
const readAddr = (root) => Object.fromEntries(ADDRESS_FIELDS.map((f) => [f, $(`[data-f="${f}"]`, root).value.trim()]));

async function renderSettings() {
  cfg = await api('GET', '/api/config');
  setPrefixes(cfg.serial_prefixes);
  renderMode(); renderFromSummary();
  const isAdmin = cfg.user.role === 'admin';
  $('#adminOnly').classList.toggle('hidden', !isAdmin);
  $('#notAdmin').classList.toggle('hidden', isAdmin);

  const mi = clear($('#modeInfo'));
  mi.append(el('p', {}, `Signed in as ${cfg.user.username} (${cfg.user.role}).`));
  mi.append(msg(cfg.test_mode ? 'warn' : 'ok', !cfg.shippo_configured ? 'Shippo key not configured on the server.'
    : cfg.test_mode ? 'TEST mode: labels are free and not valid for shipping.' : 'LIVE Shippo key: labels cost real money.'));
  mi.append(el('p', { class: 'small muted' }, `AI order reading: ${cfg.ai_available ? 'on' : 'off (no ANTHROPIC_API_KEY)'} · Test labels purchased: ${cfg.test_labels_purchased}`));
  if (isAdmin) {
    const live = el('input', { type: 'checkbox', checked: cfg.live_purchases_enabled, disabled: !cfg.test_label_passed && !cfg.live_purchases_enabled });
    live.addEventListener('change', async () => {
      try { cfg = { ...cfg, ...(await api('PUT', '/api/settings', { live_purchases_enabled: live.checked })) }; renderMode(); toast('Saved'); } catch (e) { live.checked = !live.checked; toast(e.message, 6000); }
    });
    mi.append(el('label', { class: 'check' }, live, 'Allow live postage purchases (needs a live Shippo key on the server and at least one successful test label)'));
    const t = await api('GET', '/api/admin/test-shipments');
    if (t.n > 0) {
      mi.append(el('div', { class: 'row wrap' }, el('button', { class: 'btn danger small', onclick: (e) => busy(e.target, async () => {
        if (!confirm(`Delete ${t.n} TEST record(s) (${t.labels || 0} test label(s) plus test quotes and failed tries)? Live labels are not touched. This can't be undone.`)) return;
        const r = await api('DELETE', '/api/admin/test-shipments');
        toast(`Deleted ${r.deleted} test record(s).`);
        renderSettings();
      }) }, `Clear test labels & quotes (${t.n})`)));
    }
  }
  if (!isAdmin) return;

  mountPrefixSettings($('#prefixesMount'), { el, clear, busy, api, toast, table }, (list) => { cfg.serial_prefixes = list; });
  $('#senderMode').value = cfg.sender_mode;
  $('#labelType').value = cfg.label_file_type;
  $('#carrierPref').value = cfg.carrier_preference;
  $('#tare').value = cfg.box_tare_lb;
  $('#serviceFee').value = cfg.service_fee_per_package;
  $('#dunnage').value = cfg.dunnage_factor;
  addrForm($('#addrPrinted'), cfg.addresses.printed_sender);
  addrForm($('#addrPhysical'), cfg.addresses.physical_origin);
  renderCatalogTables();
  renderUsers();
}

$('#saveSettingsBtn').addEventListener('click', (e) => busy(e.target, async () => {
  const r = await api('PUT', '/api/settings', {
    sender_mode: $('#senderMode').value, label_file_type: $('#labelType').value, carrier_preference: $('#carrierPref').value,
    box_tare_lb: $('#tare').value, dunnage_factor: $('#dunnage').value,
    service_fee_per_package: $('#serviceFee').value,
    addresses: { printed_sender: readAddr($('#addrPrinted')), physical_origin: readAddr($('#addrPhysical')) },
  });
  cfg = { ...cfg, ...r };
  renderFromSummary();
  toast('Settings saved');
}));

$('#loadCarriersBtn').addEventListener('click', (e) => busy(e.target, loadCarriers));
async function loadCarriers() {
  const list = await api('GET', '/api/carrier-accounts');
  const box = clear($('#carrierList'));
  if (!list.length) { box.append(msg('warn', 'No UPS or FedEx accounts found in Shippo. Connect your own accounts in the Shippo dashboard → Carriers.')); return; }
  const nameInputs = {};
  for (const a of list) {
    const carrier = a.carrier.toUpperCase();
    const nameIn = el('input', { class: 'acct-name', value: a.custom_name || '', maxlength: 40,
      placeholder: a.shippo_title || (a.shippo_managed ? `Shippo's ${carrier} account` : 'e.g. BeWhere UPS') });
    nameInputs[a.object_id] = nameIn;
    box.append(el('div', { class: 'acct-row' },
      el('label', { class: 'check' },
        el('input', { type: 'checkbox', value: a.object_id, checked: a.selected, disabled: !!a.blocked }),
        el('span', {}, `${carrier} ${a.account_id || ''}${a.shippo_title ? ` — “${a.shippo_title}”` : ''}${a.test ? ' · test' : ''}`,
          a.blocked ? el('div', { class: 'small error' }, a.blocked)
            : a.shippo_managed ? el('div', { class: 'small muted' }, "Shippo's account: Shippo's discounted rates, billed to your Shippo account")
            : el('div', { class: 'small muted' }, 'Your own carrier account: your negotiated rates'))),
      el('label', { class: 'small acct-name-label' }, 'Name shown on rates', nameIn)));
  }
  box.append(el('button', { class: 'primary', onclick: (e) => busy(e.target, async () => {
    const ids = $$('input[type=checkbox]:checked', box).map((i) => i.value);
    const carrier_account_names = Object.fromEntries(Object.entries(nameInputs).map(([k, i]) => [k, i.value.trim()]));
    await api('PUT', '/api/settings', { carrier_accounts: ids, carrier_account_names });
    toast(`${ids.length} account(s) selected`);
  }) }, 'Save carrier selection'));
}

function table(headers, rows) {
  return el('div', { class: 'tablewrap' }, el('table', {}, el('thead', {}, el('tr', {}, headers.map((h) => el('th', {}, h)))), el('tbody', {}, rows)));
}
const cellInput = (value, attrs = {}) => el('td', {}, el('input', { value: value ?? '', ...attrs }));
const numAttrs = { type: 'number', step: '0.01', min: '0', inputmode: 'decimal' };

function renderCatalogTables() {
  const c = cfg.catalog;
  const updateCatalog = (cat) => { cfg.catalog = cat; renderCatalogTables(); renderCalcQty(); toast('Saved'); };

  // Devices
  const devRows = c.devices.map((d) => {
    const tr = el('tr', {}, el('td', {}, el('strong', {}, d.code)),
      cellInput(d.length, numAttrs), cellInput(d.width, numAttrs), cellInput(d.height, numAttrs), cellInput(d.weight, numAttrs),
      cellInput(d.aliases.join(', ')), cellInput(d.battery_info, { placeholder: 'e.g. Li-ion in equipment' }),
      cellInput(d.customs_description, { placeholder: 'e.g. GPS tracking device' }), cellInput(d.hs_code, { placeholder: 'From BeWhere', inputmode: 'decimal' }),
      cellInput(d.origin_country, { maxlength: 2, placeholder: 'CN' }), cellInput(d.customs_value, numAttrs));
    tr.append(el('td', {}, el('button', { onclick: (e) => busy(e.target, async () => {
      const v = $$('input', tr).map((i) => i.value);
      updateCatalog(await api('PUT', `/api/devices/${encodeURIComponent(d.code)}`, {
        length: v[0], width: v[1], height: v[2], weight: v[3], aliases: v[4].split(','), battery_info: v[5],
        customs_description: v[6], hs_code: v[7], origin_country: v[8], customs_value: v[9],
      }));
    }) }, 'Save')));
    return tr;
  });
  const newDev = el('tr', {}, cellInput('', { placeholder: 'New device' }), cellInput('', numAttrs), cellInput('', numAttrs), cellInput('', numAttrs), cellInput('', numAttrs), cellInput(''), cellInput(''),
    cellInput('', { placeholder: 'e.g. GPS tracking device' }), cellInput('', { inputmode: 'decimal' }), cellInput('', { maxlength: 2 }), cellInput('', numAttrs));
  newDev.append(el('td', {}, el('button', { onclick: (e) => busy(e.target, async () => {
    const v = $$('input', newDev).map((i) => i.value);
    if (!v[0].trim()) throw new Error('Enter a device name.');
    updateCatalog(await api('PUT', `/api/devices/${encodeURIComponent(v[0].trim())}`, { length: v[1], width: v[2], height: v[3], weight: v[4], aliases: v[5].split(','), battery_info: v[6],
      customs_description: v[7], hs_code: v[8], origin_country: v[9], customs_value: v[10] }));
  }) }, 'Add')));
  clear($('#devicesTable')).append(table(['Device', 'L', 'W', 'H', 'lb', 'Aliases', 'Battery note', 'Customs description', 'HS code', 'Made in', 'Value $ each', ''], [...devRows, newDev]));

  // Cartons
  const devOpts = (sel) => c.devices.map((d) => el('option', { value: d.code, selected: d.code === sel }, d.code));
  const cartonRow = (ct) => {
    const tr = el('tr', {}, el('td', {}, el('select', {}, devOpts(ct?.device))),
      cellInput(ct?.quantity, { type: 'number', min: 1, inputmode: 'numeric' }), cellInput(ct?.length, numAttrs), cellInput(ct?.width, numAttrs), cellInput(ct?.height, numAttrs),
      cellInput(ct?.weight, { ...numAttrs, placeholder: 'TBD' }));
    const read = () => { const v = $$('input', tr).map((i) => i.value); return { device: $('select', tr).value, quantity: v[0], length: v[1], width: v[2], height: v[3], weight: v[4] }; };
    tr.append(el('td', {}, ct
      ? [el('button', { onclick: (e) => busy(e.target, async () => updateCatalog(await api('PUT', `/api/cartons/${ct.id}`, read()))) }, 'Save'),
        el('button', { class: 'x', onclick: async () => { if (confirm('Delete carton?')) updateCatalog(await api('DELETE', `/api/cartons/${ct.id}`)); } }, '×')]
      : el('button', { onclick: (e) => busy(e.target, async () => updateCatalog(await api('POST', '/api/cartons', read()))) }, 'Add')));
    return tr;
  };
  clear($('#cartonsTable')).append(table(['Device', 'Qty', 'L', 'W', 'H', 'lb', ''], [...c.cartons.map(cartonRow), cartonRow(null)]));

  // Boxes
  const boxRows = c.boxes.map((b) => el('tr', {}, el('td', {}, dimsTxt(b)), el('td', {},
    el('button', { class: 'x', onclick: async () => { if (confirm(`Remove ${dimsTxt(b)} from inventory?`)) updateCatalog(await api('DELETE', `/api/boxes/${b.id}`)); } }, '×'))));
  const newBox = el('tr', {}, el('td', {}, el('div', { class: 'dims' },
    el('input', { ...numAttrs, placeholder: 'L' }), el('input', { ...numAttrs, placeholder: 'W' }), el('input', { ...numAttrs, placeholder: 'H' }))));
  newBox.append(el('td', {}, el('button', { onclick: (e) => busy(e.target, async () => {
    const v = $$('input', newBox).map((i) => i.value);
    updateCatalog(await api('POST', '/api/boxes', { length: v[0], width: v[1], height: v[2] }));
  }) }, 'Add')));
  clear($('#boxesTable')).append(table(['Box (in)', ''], [...boxRows, newBox]));

  // Rules
  const ruleRows = c.rules.map((r) => el('tr', {}, el('td', {}, `${r.max_quantity} ${r.device}`), el('td', {}, `${r.box_length}×${r.box_width}×${r.box_height}`),
    el('td', {}, r.confirmed_weight ? `${r.confirmed_weight} lb` : ''), el('td', { class: 'small muted' }, r.note),
    el('td', {}, el('button', { class: 'x', onclick: async () => { if (confirm('Delete this rule?')) updateCatalog(await api('DELETE', `/api/rules/${r.id}`)); } }, '×'))));
  const newRule = el('tr', {}, el('td', {}, el('select', {}, devOpts()), el('input', { type: 'number', min: 1, placeholder: 'Qty', inputmode: 'numeric' })),
    el('td', {}, el('div', { class: 'dims' }, el('input', { ...numAttrs, placeholder: 'L' }), el('input', { ...numAttrs, placeholder: 'W' }), el('input', { ...numAttrs, placeholder: 'H' }))),
    el('td', {}, el('input', { ...numAttrs, placeholder: 'lb (opt.)' })), el('td', {}, el('input', { placeholder: 'Note' })));
  newRule.append(el('td', {}, el('button', { onclick: (e) => busy(e.target, async () => {
    const v = $$('input', newRule).map((i) => i.value);
    updateCatalog(await api('POST', '/api/rules', { device: $('select', newRule).value, max_quantity: v[0], box_length: v[1], box_width: v[2], box_height: v[3], confirmed_weight: v[4], note: v[5] }));
  }) }, 'Add')));
  clear($('#rulesTable')).append(table(['Up to', 'Box', 'Weight', 'Note', ''], [...ruleRows, newRule]));

  const mixed = c.mixed_rules.map((r) => el('tr', {}, el('td', {}, Object.entries(r.contents).map(([d, q]) => `${q} ${d}`).join(' + ')),
    el('td', {}, `${r.box_length}×${r.box_width}×${r.box_height}`), el('td', {}, r.confirmed_weight ? `${r.confirmed_weight} lb` : ''),
    el('td', {}, el('button', { class: 'x', onclick: async () => { if (confirm('Delete?')) updateCatalog(await api('DELETE', `/api/mixed-rules/${r.id}`)); } }, '×'))));
  clear($('#mixedRulesTable')).append(mixed.length ? table(['Contents', 'Box', 'Weight', ''], mixed)
    : el('p', { class: 'muted small' }, 'None yet. Save one from the Pack tab or a shipment package (“Save as confirmed packing”).'));
}

async function renderUsers() {
  const { users, bootstrap_admin } = await api('GET', '/api/users');
  const put = async (u, body, msgText) => {
    try { await api('PUT', `/api/users/${u.id}`, body); if (msgText) toast(msgText); } catch (e) { toast(e.message, 6000); }
    renderUsers();
  };
  const rows = users.map((u) => {
    const role = el('select', {}, el('option', { value: 'shipper', selected: u.role === 'shipper' }, 'Staff (PIN)'), el('option', { value: 'admin', selected: u.role === 'admin' }, 'Admin (password)'));
    role.addEventListener('change', async () => {
      const body = { role: role.value };
      if (role.value === 'admin') { const pw = prompt(`Password for ${u.username} (admins sign in with a password, min 5 characters):`); if (!pw) return renderUsers(); body.password = pw; }
      if (role.value === 'shipper' && !u.phone) { const ph = prompt(`Cell phone for ${u.username} (the last 4 digits become the PIN):`); if (!ph) return renderUsers(); body.phone = ph; }
      put(u, body, 'Role saved');
    });
    const login = u.role === 'admin'
      ? el('button', { onclick: () => { const pw = prompt(`New password for ${u.username} (min 5 characters):`); if (pw) put(u, { password: pw }, 'Password changed'); } }, 'Reset password')
      : el('div', {},
        el('div', { class: 'small' }, u.phone ? `${u.phone} · PIN ${String(u.phone).replace(/\D/g, '').slice(-4)}` : el('span', { class: 'error' }, 'No cell phone — cannot sign in')),
        el('button', { class: 'link', onclick: () => { const ph = prompt(`Cell phone for ${u.username} (the last 4 digits become the PIN):`, u.phone || ''); if (ph) put(u, { phone: ph }, 'Phone saved; PIN updated'); } }, u.phone ? 'Change phone' : 'Add phone'));
    return el('tr', {}, el('td', {}, u.username, u.locked ? el('div', { class: 'small error' }, 'Locked (wrong PINs)') : null), el('td', {}, role), el('td', {}, login),
      el('td', {}, u.locked ? el('button', { onclick: () => put(u, { unlock: true }, `${u.username} unlocked`) }, 'Unlock') : null,
        el('button', { onclick: () => put(u, { active: !u.active }) }, u.active ? 'Disable' : 'Enable')),
      el('td', {}, el('button', { class: 'x', onclick: async () => { if (confirm(`Delete ${u.username}?`)) { await api('DELETE', `/api/users/${u.id}`); renderUsers(); } } }, '×')));
  });
  const nu = el('input', { placeholder: 'name (shown on sign-in)', autocapitalize: 'words' });
  const nr = el('select', {}, el('option', { value: 'shipper' }, 'Staff (PIN)'), el('option', { value: 'admin' }, 'Admin (password)'));
  const nphone = el('input', { type: 'tel', placeholder: 'cell phone', autocomplete: 'off' });
  const npw = el('input', { type: 'password', placeholder: 'password (5+)', autocomplete: 'new-password', class: 'hidden' });
  nr.addEventListener('change', () => { nphone.classList.toggle('hidden', nr.value === 'admin'); npw.classList.toggle('hidden', nr.value !== 'admin'); });
  const add = el('tr', {}, el('td', {}, nu), el('td', {}, nr), el('td', {}, nphone, npw), el('td', {}),
    el('td', {}, el('button', { onclick: (e) => busy(e.target, async () => {
      await api('POST', '/api/users', { username: nu.value, role: nr.value, phone: nphone.value, password: npw.value });
      toast(nr.value === 'admin' ? 'Admin added' : `Added. PIN is ${nphone.value.replace(/\D/g, '').slice(-4)}`);
      renderUsers();
    }) }, 'Add')));
  clear($('#usersTable')).append(
    el('p', { class: 'muted small' }, 'Staff tap their name on the sign-in screen and type a 4-digit PIN: the last 4 digits of their cell phone. Staff can quote, pack and buy labels. Admins sign in with a username and password and can also change settings. 5 wrong PINs lock a name for 15 minutes; 10 lock it until you click Unlock.',
      bootstrap_admin ? ` Built-in admin “${bootstrap_admin}” (from server settings) always works.` : ''),
    table(['Name', 'Sign-in', 'Phone / password', '', ''], [...rows, add]));
}

// ======================= boot =======================
// ======================= RMAs (own module: /rma.js) =======================
// Opens New shipment / Return label filled in for an RMA; the RMA # becomes the
// Order #, which links the label back to the RMA.
async function startShipment({ kind, address, orderNumber, items }) {
  await saveDraftNow().catch(() => {});
  resetShip();
  ship.kind = kind;
  setSegment($('#kindSeg'), 'kind', kind);
  renderRecipientTitle(); renderFromSummary();
  fillRecipient(Object.fromEntries(ADDRESS_FIELDS.map((f) => [f, address?.[f] || ''])));
  $('#orderNumber').value = orderNumber || '';
  ship.items = items?.length ? items.map((i) => ({ device: i.device, quantity: i.quantity })) : [{ device: '', quantity: '' }];
  renderItems();
  renderSummary();
  showTab('ship');
  itemsChanged();
  scheduleDraftSave();
}
const rmaTab = initRma({ $, el, clear, msg, busy, api, toast, fmtDate }, {
  devices: () => (cfg?.catalog?.devices || []).map((d) => d.code),
  isAdmin: () => cfg?.user?.role === 'admin',
  customerPicker: (root, cb) => customerPicker(root, cb),
  pickToAddress: (c) => pickToAddress(c),
  startShipment,
  trackLine,
  onCount: (n) => { const c = $('#rmaCount'); c.textContent = n; c.classList.toggle('hidden', !n); },
});

start().catch((e) => { console.error(e); showLogin(); });

// ======================= SUMMARY (ship screen) =======================
function renderSummary(purchased) {
  scheduleDraftSave();
  customs.refresh();
  const r = readRecipient();
  const dl = clear($('#summaryList'));
  const add = (k, ...v) => dl.append(el('dt', {}, k), el('dd', {}, ...v));
  const addr = [r.name, r.company, r.street1, r.street2, [r.city, r.state, r.zip].filter(Boolean).join(' ')].filter(Boolean);
  add(ship.kind === 'return' ? 'Customer' : 'Ship to', addr.length ? addr.map((l, i) => [i ? el('br') : null, l]) : el('span', { class: 'muted' }, 'Not entered yet'));
  const items = ship.items.filter((i) => i.device && Number(i.quantity) > 0);
  add('Devices', items.length ? items.map((i) => `${i.quantity} × ${i.device}`).join(', ') : el('span', { class: 'muted' }, 'None yet'));
  const w = ship.packages.reduce((t, p) => t + (Number(p.weight) || 0), 0);
  const est = ship.packages.some((p) => p.weight_estimated);
  add('Packages', ship.packages.length ? `${ship.packages.length} · ${w.toFixed(1)} lb${est ? ' (estimated)' : ''}` : el('span', { class: 'muted' }, 'None yet'));
  const rate = purchased?.selected_rate || ship.shipment?.rates?.find((x) => x.object_id === ship.selectedRate);
  if (rate) add(purchased ? 'Purchased' : 'Selected rate', el('div', {}, `${rate.carrier} ${rate.service}`), rate.account_label ? el('div', { class: 'small muted' }, rate.account_label) : null, el('div', { class: 'total' }, money(withFee(rate.amount, purchased || ship.shipment), rate.currency)),
    serviceFee(purchased || ship.shipment) ? el('div', { class: 'small muted' }, feeNote(rate.amount, purchased || ship.shipment, rate.currency)) : null);
  // step completion marks
  const req = ['name', 'street1', 'city', 'state', 'zip', 'country'];
  $('#step1').classList.toggle('done', !!(r.name || items.length));
  $('#step2').classList.toggle('done', req.every((f) => r[f]));
  $('#step3').classList.toggle('done', items.length > 0);
  $('#step4').classList.toggle('done', ship.packages.length > 0 && ship.packages.every((p) => Number(p.length) > 0 && Number(p.weight) > 0));
  $('#step5').classList.toggle('done', !!rate);
  // Step bar: ticks for finished steps, and "Customer" on return labels.
  for (const b of document.querySelectorAll('#shipProgress [data-step]')) b.classList.toggle('done', $(`#${b.dataset.step}`).classList.contains('done'));
  $('#shipProgress .sp-ship').textContent = ship.kind === 'return' ? 'Customer' : 'Ship to';
}
// Step bar: tap a step to jump to it; the one on screen is highlighted.
for (const b of document.querySelectorAll('#shipProgress [data-step]')) {
  b.addEventListener('click', () => $(`#${b.dataset.step}`).scrollIntoView({ behavior: 'smooth', block: 'start' }));
}
if ('IntersectionObserver' in window) {
  const seen = new Map();
  const io = new IntersectionObserver((list) => {
    for (const e of list) seen.set(e.target.id, e.isIntersecting ? e.intersectionRatio : 0);
    const cur = [...seen].filter(([, r]) => r > 0).map(([id]) => id).sort()[0];
    for (const b of document.querySelectorAll('#shipProgress [data-step]')) b.classList.toggle('current', b.dataset.step === cur);
  }, { rootMargin: '-80px 0px -45% 0px', threshold: [0, 0.01] });
  for (const id of ['step1', 'step2', 'step3', 'step4', 'step5']) io.observe($(`#${id}`));
}

// ======================= HOME =======================
function setQuoteCount(n) {
  const c = $('#quoteCount');
  c.textContent = n;
  c.classList.toggle('hidden', !n);
}
async function loadHome() {
  const h = new Date().getHours();
  $('#greeting').textContent = `${h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'}. What are we shipping today?`;
  let h2;
  try { h2 = await api('GET', '/api/home'); } catch { return; }
  setQuoteCount(h2.open_quotes);
  const stat = (n, label) => el('div', { class: 'stat' }, el('b', {}, n), el('span', {}, label));
  const bought = h2.active;
  const late = bought.filter(isDelayed);
  const moving = bought.filter(isInTransit);
  const linkStat = (n, label, cls, filter) => el('button', { class: `stat link-stat ${cls}`, onclick: () => openHistory(filter) }, el('b', {}, n), el('span', {}, label));
  clear($('#stats')).append(
    linkStat(moving.length, 'In transit', 'transit', 'transit'),
    linkStat(late.length, 'Delayed', late.length ? 'alert' : '', 'delayed'),
    stat(h2.labels_today, 'Labels today'), stat(h2.labels_week, 'Labels last 7 days'), stat(h2.open_quotes, 'Open quotes'), stat(money(h2.postage_month), 'Postage this month'), stat(money(h2.fees_month || 0), 'Service fees this month'));
  const lbox = clear($('#homeDelayed'));
  $('#homeDelayedCard').classList.toggle('hidden', !late.length);
  for (const s of late.slice(0, 5)) {
    lbox.append(el('div', { class: 'list-item' },
      el('div', { class: 'top' }, whoEls(s, 'Return · '), el('span', { class: 'muted small' }, fmtDate(s.purchased_at || s.created_at))),
      deliveryBadge(s),
      el('div', { class: 'muted small' }, `${s.carrier || ''} ${s.service || ''} · `, s.tracking_url ? el('a', { href: s.tracking_url, target: '_blank', rel: 'noopener' }, s.tracking_number) : s.tracking_number || ''),
      el('div', { class: 'row wrap' }, clearDelayBtn(s, loadHome))));
  }
  const drafts = await refreshDraftCount();
  const dbox = clear($('#homeDrafts'));
  $('#homeDraftsCard').classList.toggle('hidden', !drafts.length);
  for (const d of drafts.slice(0, 3)) dbox.append(draftItem(d, { compact: true }));
  const box = clear($('#recentList'));
  const recent = h2.recent;
  if (!recent.length) { box.append(el('div', { class: 'empty' }, 'No shipments yet. Start with “New shipment”.')); return; }
  for (const s of recent) {
    box.append(el('div', { class: 'list-item' },
      el('div', { class: 'top' },
        el('span', {}, el('span', { class: `status ${s.status}` }, s.status), ' ', whoEls(s, 'Return · ')),
        el('span', { class: 'muted small' }, fmtDate(s.purchased_at || s.created_at))),
      deliveryBadge(s),
      el('div', { class: 'muted small' }, `${s.recipient.city}, ${s.recipient.state} · ${s.carrier || ''} ${s.service || ''}${s.tracking_number ? ' · ' + s.tracking_number : ''}${s.test_mode ? ' · TEST' : ''}`),
      el('div', { class: 'row wrap' }, el('button', { class: 'btn small', onclick: () => reship(s) }, 'Reship'))));
  }
}

// ======================= DRAFTS (auto-save) =======================
// Everything typed on the New shipment / Return screen is saved to the server
// a moment after each change, on sign-out and when the page is closed, so it
// can be picked up again from Drafts — on any computer, by any staff member.
let draftTimer = null;
let loadingDraft = false;
let draftSaving = Promise.resolve();
let draftDirty = false;
let draftGen = 0; // bumps when the screen is cleared, so late saves don't re-attach

function draftSnapshot() {
  return {
    kind: ship.kind,
    order_text: $('#orderText').value,
    order_number: $('#orderNumber').value.trim(),
    recipient: readRecipient(),
    items: ship.items.map((i) => ({ device: i.device || '', quantity: i.quantity ?? '', product_text: i.product_text })),
    packages: ship.packages,
    mode: ship.mode,
    ship_from: readShipFrom(),
    device_list: shipDevices.get(),
    ship_date: $('#shipDate').value,
    customs: customs.snapshot(),
  };
}
function draftHasContent(d) {
  return !!(d.device_list || d.order_text.trim() || d.order_number || Object.values(d.recipient).some(Boolean)
    || d.items.some((i) => i.device || i.quantity) || d.packages.length);
}
function setDraftStatus(text) {
  const n = $('#draftStatus');
  if (n) n.textContent = text;
}
function scheduleDraftSave() {
  if (loadingDraft || ship.finished || !cfg) return;
  draftDirty = true;
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => saveDraftNow().catch(() => {}), 1500);
}
function saveDraftNow({ keepalive = false } = {}) {
  clearTimeout(draftTimer);
  if (!draftDirty || ship.finished) return draftSaving;
  const d = draftSnapshot();
  if (!draftHasContent(d)) { draftDirty = false; return draftSaving; }
  draftDirty = false;
  if (keepalive) {
    // Page is closing: fire-and-forget request the browser finishes for us.
    fetch(ship.draftId ? `/api/drafts/${ship.draftId}` : '/api/drafts', {
      method: ship.draftId ? 'PUT' : 'POST', keepalive: true, credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(d),
    }).catch(() => {});
    return draftSaving;
  }
  const gen = draftGen;
  draftSaving = draftSaving.then(async () => {
    if (gen !== draftGen) return;
    setDraftStatus('Saving draft…');
    try {
      let r;
      try {
        r = ship.draftId ? await api('PUT', `/api/drafts/${ship.draftId}`, d) : await api('POST', '/api/drafts', d);
      } catch (e) {
        if (e.status !== 404) throw e;
        r = await api('POST', '/api/drafts', d); // someone deleted it: save a fresh one
      }
      if (gen !== draftGen || ship.finished) {
        if (r.id !== ship.draftId) await api('DELETE', `/api/drafts/${r.id}`).catch(() => {});
        return;
      }
      ship.draftId = r.id;
      setDraftStatus(`Draft saved ${new Date(r.updated_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`);
      refreshDraftCount();
    } catch (e) {
      draftDirty = true;
      setDraftStatus(`Draft NOT saved: ${e.message}`);
      throw e;
    }
  });
  return draftSaving;
}
function discardDraft() {
  clearTimeout(draftTimer);
  draftDirty = false;
  draftGen++;
  const id = ship.draftId;
  ship.draftId = null;
  draftSaving = draftSaving.catch(() => {}).then(async () => {
    if (id) await api('DELETE', `/api/drafts/${id}`).catch(() => {});
    refreshDraftCount();
  });
  setDraftStatus('');
}
// Typing a new order on the page of a finished one: drop the old rates and "Label ready" card and
// treat it as a new order (saved as a new draft), keeping what is on the page.
function leaveFinished() {
  if (!ship.finished) return;
  ship.finished = false;
  ship.draftId = null;
  draftGen++;
  resetRates();
  $('#labelCard').classList.add('hidden');
  setShipDevices(null);
}
$('#tab-ship').addEventListener('input', leaveFinished, true);
$('#tab-ship').addEventListener('input', scheduleDraftSave);
$('#tab-ship').addEventListener('change', scheduleDraftSave);
window.addEventListener('pagehide', () => saveDraftNow({ keepalive: true }));
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveDraftNow({ keepalive: true }); });

async function refreshDraftCount() {
  try {
    const list = await api('GET', '/api/drafts');
    const c = $('#draftCount');
    c.textContent = list.length;
    c.classList.toggle('hidden', !list.length);
    return list;
  } catch { return []; }
}

function draftLine(d) {
  const x = d.data;
  const items = (x.items || []).filter((i) => i.device && Number(i.quantity) > 0).map((i) => `${i.quantity} × ${i.device}`).join(', ');
  const place = [x.recipient?.city, x.recipient?.state].filter(Boolean).join(', ');
  return [place, items, x.packages?.length ? `${x.packages.length} pkg` : '', x.order_number ? `order ${x.order_number}` : ''].filter(Boolean).join(' · ') || 'Nothing filled in yet';
}
function draftItem(d, { compact = false } = {}) {
  return el('div', { class: 'list-item' },
    el('div', { class: 'top' }, el('strong', {}, d.title || 'Untitled'),
      el('span', { class: 'muted small' }, `${fmtDate(d.updated_at)}${d.updated_by ? ' · ' + d.updated_by : ''}`)),
    el('div', { class: 'muted small' }, draftLine(d)),
    el('div', { class: 'row wrap' },
      el('button', { class: 'primary', onclick: (e) => busy(e.target, () => openDraft(d.id)) }, 'Continue'),
      el('button', { class: 'danger', onclick: async () => {
        if (!confirm(`Delete the draft “${d.title || 'Untitled'}”?`)) return;
        await deleteDraftById(d.id);
        if (compact) loadHome(); else loadDrafts();
      } }, 'Delete')));
}
async function deleteDraftById(id) {
  if (ship.draftId === id) { discardDraft(); resetShip(); } // it was open: clear the screen too
  else await api('DELETE', `/api/drafts/${id}`);
  await refreshDraftCount();
}
async function loadDrafts() {
  const box = clear($('#draftsList'));
  await saveDraftNow().catch(() => {});
  const list = await refreshDraftCount();
  $('#deleteAllDraftsBtn').classList.toggle('hidden', list.length < 2);
  if (!list.length) { box.append(el('div', { class: 'empty' }, 'No drafts. Unfinished shipments are saved here automatically while you type.')); return; }
  for (const d of list) box.append(draftItem(d));
}
$('#deleteAllDraftsBtn').addEventListener('click', (e) => busy(e.target, async () => {
  const list = await api('GET', '/api/drafts');
  if (!confirm(`Delete all ${list.length} drafts? This cannot be undone.`)) return;
  for (const d of list) await deleteDraftById(d.id);
  loadDrafts();
}));
async function openDraft(id) {
  if (ship.draftId !== id) await saveDraftNow().catch(() => {});
  const list = await api('GET', '/api/drafts');
  const d = list.find((x) => x.id === id);
  if (!d) { toast('That draft is gone (finished or deleted).'); return loadDrafts(); }
  resetShip();
  loadingDraft = true;
  const x = d.data;
  ship.draftId = d.id;
  ship.kind = x.kind || 'outbound';
  setSegment($('#kindSeg'), 'kind', ship.kind);
  ship.mode = x.mode || 'auto';
  setSegment($('#shipModeSeg'), 'mode', ship.mode);
  $('#orderText').value = x.order_text || '';
  fillRecipient(x.recipient || {});
  $('#orderNumber').value = x.order_number || '';
  ship.items = x.items?.length ? x.items : [{ device: '', quantity: '' }];
  ship.packages = x.packages || [];
  setShipFrom(x.ship_from);
  setShipDevices(x.device_list);
  setShipDate(x.ship_date);
  customs.set(x.customs);
  renderRecipientTitle(); renderFromSummary();
  renderItems(); renderShipPackages();
  loadingDraft = false;
  setDraftStatus(`Draft from ${fmtDate(d.updated_at)}`);
  showTab('ship');
  toast('Draft opened. Uploaded files are not kept in drafts; everything typed is.');
}

// ======================= SHIP FROM =======================
function readFromForm() {
  const r = {};
  for (const f of ADDRESS_FIELDS) r[f] = $(`#fromForm [data-f="${f}"]`).value.trim();
  return r;
}
function readShipFrom() {
  return { mode: ship.shipFrom.mode, address: ship.shipFrom.mode === 'other' ? readFromForm() : {}, return_to_other: $('#returnToOther').checked };
}
function setShipFrom(sf) {
  sf = sf || { mode: 'default', address: {}, return_to_other: false };
  ship.shipFrom = { mode: sf.mode || 'default' };
  setSegment($('#shipFromSeg'), 'sf', ship.shipFrom.mode);
  for (const f of ADDRESS_FIELDS) $(`#fromForm [data-f="${f}"]`).value = sf.address?.[f] || '';
  $('#returnToOther').checked = !!sf.return_to_other;
  renderFromSummary();
}
segment($('#shipFromSeg'), 'sf', (m) => { ship.shipFrom.mode = m; resetRates(); renderFromSummary(); scheduleDraftSave(); });
$('#fromForm').addEventListener('input', () => { resetRates(); renderFromSummary(); });
$('#returnToOther').addEventListener('change', () => { resetRates(); renderFromSummary(); });

// ======================= CUSTOMERS =======================
const custLabel = (c) => [c.company, c.name].filter(Boolean).join(' — ') || 'Unnamed';
const custLine = (c) => [c.street1, c.street2, c.city, [c.state, c.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');

// Search box with a drop-down of saved customers.
function customerPicker(root, onPick) {
  const input = $('input', root);
  const out = $('.picker-results', root);
  let t;
  const hide = () => out.classList.add('hidden');
  input.addEventListener('input', () => {
    clearTimeout(t);
    t = setTimeout(async () => {
      const q = input.value.trim();
      if (!q) return hide();
      const list = await api('GET', `/api/customers?q=${encodeURIComponent(q)}`).catch(() => []);
      clear(out);
      if (!list.length) out.append(el('div', { class: 'muted small', style: 'padding:10px 12px' }, 'No saved customer matches.'));
      for (const c of list.slice(0, 12)) {
        out.append(el('button', { type: 'button', onmousedown: (e) => e.preventDefault(), onclick: () => { onPick(c); input.value = ''; hide(); } },
          el('strong', {}, custLabel(c)), el('small', {}, custLine(c))));
      }
      out.classList.remove('hidden');
    }, 200);
  });
  input.addEventListener('blur', () => setTimeout(hide, 150));
  input.addEventListener('keydown', (e) => { if (e.key === 'Escape') { hide(); input.value = ''; } });
}
// Saved customers fill in everything but the email.
const pickToAddress = (c) => Object.fromEntries(ADDRESS_FIELDS.map((f) => [f, f === 'email' ? '' : c[f] || '']));

customerPicker($('#recipientPicker'), (c) => {
  fillRecipient(pickToAddress(c));
  resetRates(); renderSummary();
  toast(`${custLabel(c)} filled in. Check the details.`);
});
customerPicker($('#fromPicker'), (c) => {
  for (const f of ADDRESS_FIELDS) $(`#fromForm [data-f="${f}"]`).value = c[f] || '';
  resetRates(); renderFromSummary(); scheduleDraftSave();
});

async function saveCustomer(addr, id = null) {
  if (id) return api('PUT', `/api/customers/${id}`, addr);
  try {
    return await api('POST', '/api/customers', addr);
  } catch (e) {
    if (e.status !== 409) throw e;
    if (!confirm(`${e.message} Update the saved one with these details?`)) return null;
    return api('PUT', `/api/customers/${e.data.customer.id}`, { ...e.data.customer, ...Object.fromEntries(Object.entries(addr).filter(([, v]) => v)) });
  }
}
$('#saveCustomerBtn').addEventListener('click', (e) => busy(e.target, async () => {
  const c = await saveCustomer(readRecipient());
  if (c) toast(`Saved to customers: ${custLabel(c)}`);
}));

let customerTimer;
$('#customerSearch').addEventListener('input', () => { clearTimeout(customerTimer); customerTimer = setTimeout(loadCustomers, 250); });
$('#addCustomerBtn').addEventListener('click', () => openCustomerEditor(null));

function openCustomerEditor(c) {
  const box = clear($('#customerEditor'));
  box.classList.remove('hidden');
  const fields = [...ADDRESS_FIELDS, 'notes'];
  const inputs = {};
  const grid = el('div', { class: 'grid' }, fields.map((f) => el('label', { class: ['name', 'company', 'street1', 'street2', 'notes'].includes(f) ? 'span2' : '' },
    { name: 'Name', company: 'Company', street1: 'Street', street2: 'Apt / suite / floor', city: 'City', state: 'State', zip: 'ZIP', country: 'Country', phone: 'Phone', email: 'Email', notes: 'Notes' }[f],
    inputs[f] = el('input', { value: c?.[f] || (f === 'country' && !c ? 'US' : ''), autocomplete: 'off' }))));
  box.append(el('h3', {}, c ? `Edit ${custLabel(c)}` : 'New customer'), grid,
    el('div', { class: 'row wrap' },
      el('button', { class: 'btn primary', onclick: (e) => busy(e.target, async () => {
        const data = Object.fromEntries(fields.map((f) => [f, inputs[f].value.trim()]));
        const saved = await saveCustomer(data, c?.id);
        if (!saved) return;
        toast(`Saved: ${custLabel(saved)}`);
        box.classList.add('hidden');
        loadCustomers();
      }) }, 'Save customer'),
      el('button', { class: 'btn ghost', onclick: () => box.classList.add('hidden') }, 'Cancel')));
  inputs.name.focus();
}

async function loadCustomers() {
  const q = $('#customerSearch').value.trim();
  const list = await api('GET', `/api/customers?counts=1&q=${encodeURIComponent(q)}`);
  const box = clear($('#customersList'));
  if (!list.length) { box.append(el('div', { class: 'empty' }, q ? 'No customer matches that search.' : 'No saved customers yet. Click “+ Add customer”, or buy a label and the customer is saved automatically.')); return; }
  for (const c of list) {
    // Shipping history for this customer, shown under it on demand.
    const histBox = el('div', { class: 'cust-hist hidden' });
    const loadCustHist = async () => {
      const ships = await api('GET', `/api/customers/${c.id}/shipments`);
      clear(histBox).append(ships.length
        ? el('div', {}, ...ships.map((s) => historyItem(s, loadCustHist)))
        : el('div', { class: 'empty' }, 'No labels bought for this customer yet.'));
    };
    const histBtn = el('button', { onclick: (e) => busy(e.target, async () => {
      const open = histBox.classList.contains('hidden');
      if (open) await loadCustHist();
      histBox.classList.toggle('hidden', !open);
      histLabel(open);
    }) });
    const histLabel = (open) => { setTimeout(() => { histBtn.textContent = `${open ? 'Hide' : 'Shipping'} history (${c.shipment_count ?? 0})`; }); };
    histLabel(false);
    box.append(el('div', { class: 'list-item' },
      el('div', { class: 'top' }, el('strong', {}, custLabel(c)),
        el('span', { class: 'muted small' }, c.last_used_at ? `last shipped ${fmtDate(c.last_used_at)}` : '')),
      el('div', { class: 'muted small' }, custLine(c) + (c.phone ? ` · ${c.phone}` : '') + (c.email ? ` · ${c.email}` : '')),
      c.notes ? el('div', { class: 'small' }, c.notes) : null,
      el('div', { class: 'row wrap' },
        el('button', { class: 'primary', onclick: () => shipToCustomer(c, 'outbound') }, 'Ship to'),
        el('button', { onclick: () => shipToCustomer(c, 'return') }, 'Return label'),
        el('button', { onclick: () => { openCustomerEditor(c); window.scrollTo(0, 0); } }, 'Edit'),
        histBtn,
        el('button', { class: 'danger', onclick: async () => {
          if (!confirm(`Delete ${custLabel(c)} from customers? Past shipments are not affected.`)) return;
          await api('DELETE', `/api/customers/${c.id}`);
          loadCustomers();
        } }, 'Delete')),
      histBox));
  }
}
async function shipToCustomer(c, kind) {
  await saveDraftNow().catch(() => {});
  resetShip();
  ship.kind = kind;
  setSegment($('#kindSeg'), 'kind', kind);
  renderRecipientTitle(); renderFromSummary();
  fillRecipient(pickToAddress(c));
  renderSummary();
  showTab('ship');
  toast(`${custLabel(c)} filled in. Add devices next.`);
}


