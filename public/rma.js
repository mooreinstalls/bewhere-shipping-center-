// RMAs tab: devices BeWhere customers send back. Four steps: Received →
// Inspected → Sent to BeWhere → Closed. "Not arrived yet" and "Ivan helping"
// are tags, not steps. The RMA / case # is always the one you type. Serial numbers are scanned one after another, so an RMA
// holds one device or many, each with its own result.
// Talks to /api/rmas (src/rma.js). A return label made from an RMA uses the RMA #
// as its Order #, which is how its tracking shows here.
//
// initRma(h, hooks): h = shared helpers from app.js; hooks:
//   devices()                 → device codes from Settings
//   isAdmin()                 → may delete
//   customerPicker(root, cb)  → saved-customer search (as on New shipment)
//   pickToAddress(c)          → saved customer → address fields
//   startShipment({kind, address, orderNumber, items}) → opens New shipment / Return label
//   trackLine(status, at)     → plain-words tracking line
//   onCount(n)                → open RMA count for the menu badge

import { deviceFromSerial, getPrefixes } from './prefixes.js';

// Steps: Received → Inspected → Sent to BeWhere → Closed. "Not arrived yet"
// and "Ivan helping" are tags beside them, switched on and off.
const STAGES = ['received', 'inspected', 'reported', 'closed'];
const NAMES = { received: 'Received', inspected: 'Inspected', reported: 'Sent to BeWhere', closed: 'Closed' };
const NEXT = { received: 'inspected', inspected: 'reported', reported: 'closed' };
const NEXT_BUTTON = { received: 'Mark inspected', inspected: 'Send report to BeWhere', reported: 'Close RMA' };
const SHORT = { received: 'Received', inspected: 'Inspected', reported: 'Sent', closed: 'Closed' };
const TAGS = { awaiting: 'Not arrived yet', ivan: 'Ivan helping' };
const RESULTS = ['Repairable - can go back to client', 'Damaged - not repairable', 'No fault found', 'Faulty', 'Physical damage', 'Battery issue', 'Needs more help'];
const REASONS = ['Not powering on', 'Not reporting / no GPS', 'Battery drains fast', 'Physical damage', 'Wrong item shipped', 'No longer needed'];
const ADDRESS = [
  ['street1', 'Street', 'span2'], ['street2', 'Apt / suite / floor', 'span2'],
  ['city', 'City'], ['state', 'State'], ['zip', 'ZIP'], ['country', 'Country'], ['phone', 'Phone'], ['email', 'Email'],
];
const LATE_DAYS = 14;
const PRIORITY = { urgent: 'Urgent', normal: 'Normal', later: 'Can wait (ship with a batch)' };

const dayKey = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const todayKey = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const parseDay = (s) => { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, m - 1, d); };
const daysOpen = (s) => Math.max(0, Math.floor((Date.now() - parseDay(s)) / 864e5));
const fmtDay = (s) => (s ? parseDay(s).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }) : '');
const shortDay = (ms) => new Date(ms).toLocaleDateString([], { month: 'short', day: 'numeric' });
const who = (c) => c?.company || c?.name || 'Customer not entered';
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
// The line of BeWhere's email that says what they want to know (else its first real line).
function askLine(t) {
  const lines = String(t).split('\n').map((l) => l.trim()).filter((l) => l && !/^(hello|hi|dear|thanks|thank you|regards|best)\b/i.test(l));
  const ask = lines.find((l) => /please|let us know|could you|can you|check|look/i.test(l)) || lines[0] || '';
  return ask.length > 160 ? `${ask.slice(0, 157)}…` : ask;
}
const store = { get: (k) => { try { return localStorage.getItem(k) || ''; } catch { return ''; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } } };

function resultSummary(items) {
  const n = {};
  for (const i of items) n[i.result || 'Not inspected yet'] = (n[i.result || 'Not inspected yet'] || 0) + 1;
  return Object.entries(n).map(([k, v]) => `${v} ${k.toLowerCase()}`).join(', ');
}

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const dayKeyOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/**
 * Reads an email from BeWhere about a device coming in, e.g.
 * "This device BSPAC41253129333167 arrived on Friday. Tracking number: 879801292560 …"
 * Returns { serials, tracking, arrived (YYYY-MM-DD or ''), arrivedText, request }.
 * Only what is written is used: nothing is guessed.
 */
/** Email text as pasted from Gmail/Outlook: links "[text](url)" become their text, bare URLs go. */
export function cleanEmailText(text) {
  return String(text || '').replace(/\r/g, '')
    .replace(/\[([^\]]*)\]\((?:https?:|mailto:)[^)]*\)/g, '$1')
    .replace(/<?https?:\/\/[^\s>)\]]+>?/g, '')
    .replace(/\u00a0/g, ' ');
}
const HEADER = /^\s*(from|sent|date|to|cc|bcc|subject|reply-to)\s*:/i;
/**
 * A forwarded thread split into its messages at each "From:" line:
 * [{ start, end (line numbers), fromName, fromEmail, sent (Date or null) }]. The part
 * before the first "From:" is message 0 (the newest, as pasted from Gmail).
 */
export function emailMessages(lines) {
  const out = [{ start: 0, fromName: '', fromEmail: '', sent: null }];
  lines.forEach((l, i) => {
    const m = /^\s*from:\s*(.*)$/i.exec(l);
    if (!m) return;
    const v = m[1].trim();
    const em = /([\w.+-]+@[\w-]+(?:\.[\w-]+)+)/.exec(v);
    out.push({ start: i, fromName: v.replace(/[<[(].*$/, '').replace(/["']/g, '').trim(), fromEmail: em ? em[1].toLowerCase() : '', sent: null });
  });
  out.forEach((m, k) => {
    m.end = k + 1 < out.length ? out[k + 1].start : lines.length;
    for (let i = m.start; i < Math.min(m.end, m.start + 8); i++) {
      const d = /^\s*(?:sent|date)\s*:\s*(.+)$/i.exec(lines[i]);
      if (d) { const ms = Date.parse(d[1].replace(/^\w+day,\s*/i, '').replace(/\s+at\s+/i, ' ')); if (!Number.isNaN(ms)) m.sent = new Date(ms); break; }
    }
  });
  return out;
}

export function parseRmaEmail(text, now = new Date()) {
  const t = cleanEmailText(text);
  const lineAt = (idx) => t.slice(0, idx).split('\n').length - 1;
  const msgs = emailMessages(t.split('\n'));
  const msgOf = (idx) => { const ln = lineAt(idx); return msgs.find((m) => ln >= m.start && ln < m.end) || msgs[0]; };
  const tracking = [];
  for (const m of t.matchAll(/tracking\s*(?:number|no\.?|#)?s?\s*(?:is|:|#)?\s*([A-Z0-9]{8,35})\b/gi)) tracking.push(m[1].toUpperCase());
  for (const m of t.matchAll(/\b1Z[0-9A-Z]{16}\b/gi)) tracking.push(m[0].toUpperCase());
  const trk = new Set(tracking);

  // Serials: long codes with letters and digits (BSPAC41253129333167), 15-digit
  // IMEIs, or long numbers right after "device", "serial", "SN" or "IMEI".
  const serials = [];
  for (const m of t.matchAll(/\b[A-Z0-9]{10,30}\b/gi)) {
    const tok = m[0].toUpperCase();
    if (trk.has(tok) || serials.includes(tok)) continue;
    if (t[m.index - 1] === '@' || t[m.index + m[0].length] === '@' || /^\.[a-z]/i.test(t.slice(m.index + m[0].length, m.index + m[0].length + 2))) continue; // part of an email address
    const digits = (tok.match(/\d/g) || []).length;
    if (digits < 8) continue;
    const before = t.slice(Math.max(0, m.index - 30), m.index).toLowerCase();
    if (/tracking|order|invoice|phone|tel|fax|ticket/.test(before.slice(-20))) continue;
    // The RMA / case number itself is not a serial.
    if (/\b(rma|case)\s*(#|no\.?|number|num\.?)?\s*[:#-]?\s*$/.test(before)) continue;
    const named = /(device|serial|s\/n|\bsn\b|imei|unit)s?\W*(number|no\.?|#)?\W*$/.test(before);
    if (/^\d+$/.test(tok) ? tok.length === 15 || named : /[A-Z]/.test(tok)) serials.push(tok);
  }

  // "arrived on Friday" / "arrived yesterday" / "arrived on Dec 12" / "arrived 12/12".
  let arrived = ''; let arrivedText = '';
  const a = /\b(?:arrived|received|delivered)\s+(?:here\s+|at\s+\w+\s+)?(?:on\s+|last\s+)?(today|yesterday|sunday|monday|tuesday|wednesday|thursday|friday|saturday|[a-z]{3,9}\.?\s+\d{1,2}(?:st|nd|rd|th)?|\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)\b/i.exec(t);
  if (a) {
    arrivedText = a[1];
    const w = a[1].toLowerCase();
    // "arrived on Friday" means the Friday before the message was sent (a forwarded email can be days old).
    const ref = msgOf(a.index).sent || now;
    const d = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate());
    if (w === 'yesterday') d.setDate(d.getDate() - 1);
    else if (WEEKDAYS.includes(w)) d.setDate(d.getDate() - ((d.getDay() - WEEKDAYS.indexOf(w) + 7) % 7));
    else if (w !== 'today') {
      const md = /^([a-z]{3})[a-z]*\.?\s+(\d{1,2})/.exec(w);
      const sl = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/.exec(w);
      if (md && MONTHS.includes(md[1])) d.setMonth(MONTHS.indexOf(md[1]), Number(md[2]));
      else if (sl) d.setFullYear(sl[3] ? Number(sl[3].length === 2 ? `20${sl[3]}` : sl[3]) : d.getFullYear(), Number(sl[1]) - 1, Number(sl[2]));
      else d.setTime(NaN);
      // A date later than today without a year means last year.
      if (!Number.isNaN(d.getTime()) && d > ref && !(sl && sl[3])) d.setFullYear(d.getFullYear() - 1);
    }
    arrived = Number.isNaN(d.getTime()) ? '' : dayKeyOf(d);
  }
  // "RMA 12345", "Case #00123", "RMA number: BW-0042": only when the email names one.
  let caseNumber = '';
  const c = /\b(?:RMA|case|ticket)\s*(?:#|no\.?|number|num\.?)?\s*[:#-]?\s*([A-Z0-9][A-Z0-9-]{2,30})\b/i.exec(t);
  if (c && /\d/.test(c[1]) && !serials.includes(c[1].toUpperCase())) caseNumber = c[1].toUpperCase();
  // What BeWhere asked: the message that says the device arrived (else the whole text), without its headers.
  let request = t;
  if (a && msgs.length > 1) {
    const m = msgOf(a.index);
    request = t.split('\n').slice(m.start, m.end).filter((l) => !HEADER.test(l) && !/^\s*(warning|external email):/i.test(l)).join('\n');
  }
  return { serials, tracking: [...trk], arrived, arrivedText, caseNumber, request: request.trim().replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n') };
}

const PROVINCES = ['AB', 'BC', 'MB', 'NB', 'NL', 'NS', 'NT', 'NU', 'ON', 'PE', 'QC', 'SK', 'YT'];
const OUR_DOMAINS = /@(bewhere\.com|mooreinstalls\.com)\b/i;
/**
 * Customer details written in an email: labeled lines ("Customer:", "Contact:",
 * "Phone:", "Email:", "Address:") and a signature or address block ending in
 * "City, ST ZIP". In a forwarded thread, the message with that address block gives
 * the contact (its sender), the company (the line above the street) and phones.
 * BeWhere's and our own email addresses are skipped. Nothing is guessed.
 */
export function parseEmailCustomer(text) {
  const lines = cleanEmailText(text).split('\n').map((l) => l.replace(/^[>\s*•]+/, '').trim());
  const msgs = emailMessages(lines);
  const body = (i) => !HEADER.test(lines[i]);
  const ours = (e) => OUR_DOMAINS.test(e);
  const c = {};
  const val = (re, from = 0, to = lines.length) => {
    for (let i = from; i < to; i++) { if (!body(i)) continue; const m = re.exec(lines[i]); if (m && m[m.length - 1].trim()) return m[m.length - 1].trim().replace(/[.;,]$/, ''); }
    return '';
  };
  const PHONE = /^(?:phone|tel(?:ephone)?|cell|mobile|office|direct|main|[OMCDT])\s*\.?\s*(?:#|no\.?|number)?\s*[:–-]?\s*(\+?[\d(][\d\s().+-]{6,}\d)\b/i;
  const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;
  c.company = val(/^(?:end\s+)?(?:customer|client|company|account|business)(?:\s+name)?\s*[:–-]\s*(.+)$/i);
  c.name = val(/^(?:contact(?:\s+name)?|customer\s+contact|name|attn\.?|attention)\s*[:–-]\s*(.+)$/i);
  // Phone: from the address block's message when there is one (a reseller's signature elsewhere in the thread is not the customer).
  const anyPhone = val(/^(?:phone|tel(?:ephone)?)\s*(?:#|no\.?|number)?\s*[:–-]\s*(\+?[\d(][\d\s().+-]{6,}\d)/i);
  const labeled = val(/^e-?mail(?:\s+address)?\s*[:–-]\s*<?([^\s<>]+@[^\s<>]+?)>?$/i);
  if (labeled && !ours(labeled)) c.email = labeled.toLowerCase();

  // Address: "City, ST 12345" / "Chino CA 91710" (US) or "City, ON A1A 1A1" (Canada); the street on that line or the one before.
  const cityRe = /^(?:(.*\d.*?),\s*)?([A-Za-z][A-Za-z .'-]+?),?\s+([A-Z]{2})\.?,?\s+(\d{5}(?:-\d{4})?|[A-Z]\d[A-Z]\s?\d[A-Z]\d)(?:,?\s*(USA?|United States|Canada))?$/i;
  const strip = (l) => (l || '').replace(/^(?:ship\s+to|address|shipping\s+address|return\s+address|mailing\s+address)\s*[:–-]\s*/i, '');
  for (let i = 0; i < lines.length; i++) {
    if (!body(i)) continue;
    const m = cityRe.exec(strip(lines[i]));
    if (!m) continue;
    let s = i - 1; while (s >= 0 && !lines[s]) s--;
    const prev = strip(lines[s]);
    const street = m[1] || (/^\d+\s+\S/.test(prev) || /^(p\.?o\.?\s+box|suite|unit|ste)\b/i.test(prev) ? prev : '');
    if (!street) continue;
    const st = m[3].toUpperCase();
    Object.assign(c, { street1: street.replace(/,$/, ''), city: m[2].trim(), state: st, zip: m[4].toUpperCase(),
      country: /canada/i.test(m[5] || '') || PROVINCES.includes(st) || /[A-Z]/i.test(m[4]) ? 'CA' : 'US' });
    const msg = msgs.find((x) => i >= x.start && i < x.end) || msgs[0];
    // Company: a plain line just above the street (as in an email signature).
    let k = (m[1] ? i : s) - 1; while (k > msg.start && !lines[k]) k--;
    const above = lines[k] || '';
    if (!c.company && k > msg.start && body(k) && /^[A-Za-z0-9&.,' -]{2,60}$/.test(above) && !/\d{3}/.test(above)
      && !/^(hi|hello|dear|thanks|regards|best|sincerely|warning|from|sent)\b/i.test(above) && !/[:]$/.test(above)) c.company = above.replace(/[,.]$/, '');
    // Contact: the sender of that message (when it is not BeWhere or us).
    if (msg.fromEmail && !ours(msg.fromEmail)) {
      if (!c.email) c.email = msg.fromEmail;
      if (!c.name && msg.fromName && !EMAIL.test(msg.fromName)) c.name = msg.fromName;
    }
    if (!c.phone) c.phone = val(PHONE, i + 1, msg.end) || val(PHONE, msg.start, i);
    if (!c.email) { const e = val(new RegExp(`(${EMAIL.source})`), msg.start, msg.end); if (e && !ours(e)) c.email = e.toLowerCase(); }
    break;
  }
  if (!c.phone && anyPhone) c.phone = anyPhone;
  // A plain email (not a thread): an address that is not BeWhere's or ours.
  if (!c.email && msgs.length === 1) {
    const e = val(new RegExp(`(${EMAIL.source})`));
    if (e && !ours(e)) c.email = e.toLowerCase();
  }
  return Object.fromEntries(Object.entries(c).filter(([, v]) => v));
}

/** Plain text for BeWhere support: paste into an email or ticket. */
export function supportReport(r) {
  const at = r.stage_at || {};
  const lines = [
    `RMA ${r.rma_number}`,
    `Customer: ${[r.customer?.company, r.customer?.name].filter(Boolean).join(' — ') || '—'}`,
    r.order_number ? `Original order #: ${r.order_number}` : null,
    `Received: ${at.received ? new Date(at.received).toLocaleDateString() : fmtDay(r.opened_on)}`,
    r.reason ? `Customer reported: ${r.reason}` : null,
    '',
    `Devices (${r.items.length}):`,
    ...r.items.map((i, n) => `${n + 1}. ${[i.device, i.serial && `SN ${i.serial}`].filter(Boolean).join(' · ') || 'Device'} — ${i.result || 'not inspected yet'}${i.finding ? `: ${i.finding}` : ''}`),
    r.items.length > 1 ? `Summary: ${resultSummary(r.items)}` : null,
    r.notes ? `\nNotes: ${r.notes}` : null,
  ];
  return lines.filter((l) => l !== null).join('\n');
}

export function initRma(h, hooks) {
  const { $, el, clear, msg, busy, api, toast, fmtDate } = h;
  const root = $('#tab-rma');
  let filter = 'open';
  let timer;
  let counts = {};
  let shownRmas = [];
  const picked = new Map(); // id → RMA, kept across searches and filters

  const search = el('input', { type: 'search', placeholder: 'Search or scan: RMA #, serial, customer, tracking…', autocomplete: 'off' });
  const strip = el('div', { class: 'hist-filters rma-filters' });
  const editor = el('div', { class: 'card hidden rma-editor' });
  const list = el('div');
  const bulk = el('div', { class: 'bulkbar rma-bulk hidden' });
  const prio = el('select', { 'aria-label': 'Priority', class: 'rma-prio-filter', onchange: () => load() },
    el('option', { value: '' }, 'Any priority'), Object.entries(PRIORITY).map(([v, t]) => el('option', { value: v }, v === 'later' ? 'Can wait' : t)));
  const searchBox = el('div', { class: 'search' }, search);
  searchBox.insertAdjacentHTML('afterbegin', '<svg class="ico"><use href="#i-search"/></svg>');

  root.replaceChildren(
    editor,
    el('div', { class: 'card' },
      el('div', { class: 'hist-head' }, searchBox,
        el('button', { class: 'btn primary small', onclick: () => openEditor(null) }, '+ New RMA')),
      strip,
      bulk,
      list,
      el('p', { class: 'muted small rma-foot' }, `Scan a serial into the search to find its RMA. Tick RMAs to ship them in one box. Open longer than ${LATE_DAYS} days = late. `,
        el('a', { class: 'linkish', href: '/api/rmas.csv' }, 'Export CSV'))));

  search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(load, 250); });
  search.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(timer); load(); } });

  function renderStrip() {
    const open = STAGES.filter((s) => s !== 'closed').reduce((n, s) => n + (counts[s] || 0), 0);
    const total = STAGES.reduce((n, s) => n + (counts[s] || 0), 0);
    hooks.onCount?.(open);
    const btn = (key, label, n, cls = '') => el('button', {
      class: `filter ${cls}${filter === key ? ' active' : ''}`.trim(), type: 'button', 'aria-pressed': filter === key ? 'true' : 'false',
      onclick: () => { filter = filter === key && key in TAGS ? 'open' : key; load(); },
    }, label, n != null ? el('em', { class: `count${key === 'ivan' && n ? ' ivan' : ''}` }, String(n)) : '');
    strip.replaceChildren(
      el('div', { class: 'seg-filters', role: 'group', 'aria-label': 'Step' },
        btn('open', 'Open', open),
        ...STAGES.map((s) => btn(s, SHORT[s], s === 'closed' ? null : counts[s] || 0)),
        btn('all', 'All', null)),
      el('div', { class: 'rma-tagfilters' }, ...Object.entries(TAGS).map(([k, t]) => (counts[k] || filter === k ? btn(k, t, counts[k] || 0, 'chip') : ''))),
      prio);
  }

  async function load() {
    const q = search.value.trim();
    let rmas;
    try {
      const r = await api('GET', `/api/rmas?stage=${encodeURIComponent(filter === 'all' ? '' : filter)}&priority=${encodeURIComponent(prio.value)}&q=${encodeURIComponent(q)}`);
      rmas = r.rmas; counts = r.counts;
      // Keep picks current (stage, devices) when they are in the new list.
      for (const x of rmas) if (picked.has(x.id)) picked.set(x.id, x);
      shownRmas = rmas;
    } catch (e) { clear(list).append(msg('bad', e.message)); return; }
    renderStrip();
    renderBulk();
    clear(list);
    if (!rmas.length) {
      list.append(el('div', { class: 'empty' }, q ? 'No RMA matches that search.'
        : filter === 'open' || filter === 'all' ? 'No RMAs yet. Click “+ New RMA” when a device comes back from a customer.'
          : `Nothing in “${NAMES[filter] || TAGS[filter]}”.`));
      return;
    }
    for (const r of rmas) list.append(item(r));
  }

  /** Step bar: done steps show their date. Not arrived yet: Received waits. */
  function steps(r, onPick) {
    const at = r.stage_at || {};
    const cur = STAGES.indexOf(r.stage);
    return el('ol', { class: 'rma-steps' }, STAGES.map((s, i) => {
      const state = s === 'received' && r.awaiting ? 'wait' : s === r.stage ? 'now' : i < cur ? 'done' : 'todo';
      const label = [el('span', {}, state === 'wait' ? 'Not arrived yet' : NAMES[s]), at[s] && ['done', 'now'].includes(state) ? el('small', {}, shortDay(at[s])) : null];
      return el('li', { class: state },
        onPick ? el('button', { type: 'button', onclick: () => onPick(s), 'aria-current': state === 'now' ? 'step' : null }, label) : label);
    }));
  }

  function item(r) {
    const next = NEXT[r.stage];
    const d = daysOpen(r.opened_on);
    const late = r.stage !== 'closed' && d > LATE_DAYS;
    const serials = r.items.map((i) => i.serial).filter(Boolean);
    const types = [...new Set(r.items.map((i) => i.device).filter(Boolean))];
    const inspected = r.items.filter((i) => i.result).length;
    const facts = [r.items.length ? `${plural(r.items.length, 'device')}${types.length ? ` (${types.join(', ')})` : ''}` : 'No devices yet',
      r.items.length && inspected ? resultSummary(r.items) : null, r.photos?.length ? plural(r.photos.length, 'photo') : null, r.order_number && `order ${r.order_number}`].filter(Boolean).join(' · ');
    const pick = el('input', { type: 'checkbox', 'aria-label': `Select ${r.rma_number}`, checked: picked.has(r.id),
      onchange: (e) => { if (e.target.checked) picked.set(r.id, r); else picked.delete(r.id); renderBulk(); } });
    const stepWord = r.awaiting ? TAGS.awaiting : NAMES[r.stage];
    // One clear next step; the rest is under More.
    const main = r.awaiting ? el('button', { class: 'btn small primary', onclick: (e) => busy(e.target, () => tag(r, { awaiting: false }, 'Arrived')) }, 'Mark arrived')
      : r.stage === 'inspected' ? el('button', { class: 'btn small primary', onclick: (e) => busy(e.target, () => sendReport(r, e.target)) }, NEXT_BUTTON.inspected)
        : next ? el('button', { class: 'btn small primary', onclick: (e) => busy(e.target, () => move(r, next)) }, NEXT_BUTTON[r.stage]) : null;
    const more = moreMenu([
      r.items.length ? el('button', { type: 'button', onclick: (e) => copyReport(r, e.target) }, 'Copy report for BeWhere') : null,
      r.items.length ? el('a', { href: `/api/rmas/${r.id}/devices.xlsx`, download: '' }, `Devices in Excel (${r.rma_number} - Devices.xlsx)`) : null,
      el('a', { href: `/api/rmas/${r.id}/issue-label?view=1`, target: '_blank', rel: 'noopener' }, 'Print issue label'),
      r.stage !== 'closed' ? el('button', { type: 'button', onclick: () => returnLabel(r) }, 'Return label') : null,
      r.stage !== 'closed' && !r.awaiting ? el('button', { type: 'button', onclick: (e) => busy(e.target, () => tag(r, { ivan: !r.ivan }, r.ivan ? 'Ivan no longer needed' : 'Ivan brought in')) }, r.ivan ? 'Ivan is done' : 'Get Ivan involved') : null,
    ]);
    return el('div', { class: `list-item hrow rma-row${r.priority === 'urgent' ? ' rma-urgent' : ''}` },
      el('div', { class: 'top' },
        el('label', { class: 'pick rma-title' }, pick,
          el('span', { class: `status rma-st ${r.awaiting ? 'wait' : r.stage}` }, stepWord),
          el('strong', {}, r.rma_number), el('span', {}, who(r.customer)),
          r.priority === 'urgent' ? el('span', { class: 'rma-tag urgent' }, 'Urgent') : r.priority === 'later' ? el('span', { class: 'rma-tag later' }, 'Can wait') : null,
          r.batch ? el('span', { class: 'rma-tag batch' }, r.batch) : null,
          r.ivan ? el('span', { class: 'rma-tag ivan' }, TAGS.ivan) : null),
        el('span', { class: `small ${late ? 'rma-late' : 'muted'}` },
          r.stage === 'closed' ? `Closed ${fmtDay(r.closed_on)}` : `${plural(d, 'day')} open${late ? ' · late' : ''}`)),
      el('div', { class: 'small muted' }, facts, serials.length ? ` · SN ${serials.slice(0, 3).join(', ')}${serials.length > 3 ? ` +${serials.length - 3}` : ''}` : ''),
      r.request ? el('div', { class: 'small rma-ask' }, el('b', {}, 'Asked: '), askLine(r.request)) : null,
      tracking(r),
      el('div', { class: 'hrow-actions' }, main, el('button', { class: 'btn small', onclick: () => openEditor(r) }, 'Open'), more));
  }

  /** “More ▾” menu (same look as History); a click elsewhere closes it (app.js). */
  function moreMenu(items) {
    items = items.filter(Boolean);
    if (!items.length) return null;
    for (const i of items) i.classList.add('more-item');
    return el('details', { class: 'more' }, el('summary', { class: 'btn small' }, 'More ▾'), el('div', { class: 'more-menu' }, ...items));
  }

  /** Inspected → copy the report for BeWhere and mark it sent. */
  async function sendReport(r, btn) {
    await copyReport(r, btn);
    await move(r, 'reported');
  }

  // ---------- several RMAs in one box ----------
  function renderBulk() {
    const sel = [...picked.values()];
    bulk.classList.toggle('hidden', !sel.length && !shownRmas.length);
    const devs = sel.reduce((n, r) => n + r.items.length, 0);
    const visible = shownRmas.filter((r) => r.stage !== 'closed');
    const all = el('input', { type: 'checkbox', 'aria-label': 'Select all open RMAs shown',
      checked: visible.length > 0 && visible.every((r) => picked.has(r.id)),
      onchange: (e) => { for (const r of visible) { if (e.target.checked) picked.set(r.id, r); else picked.delete(r.id); } load(); } });
    bulk.replaceChildren(
      el('label', { class: 'check' }, all, el('span', {}, sel.length ? `${plural(sel.length, 'RMA')} · ${plural(devs, 'device')} picked` : `Select all open shown (${visible.length})`)),
      sel.length ? el('div', { class: 'row wrap' },
        el('button', { class: 'primary', onclick: (e) => busy(e.target, () => shipTogether(sel)) }, 'Ship together…'),
        el('a', { class: 'button', href: `/api/rmas/issue-labels?view=1&ids=${sel.map((r) => r.id).join(',')}`, target: '_blank', rel: 'noopener' }, 'Print issue labels'),
        el('button', { class: 'ghost', onclick: () => { picked.clear(); load(); } }, 'Clear')) : '');
  }

  /** One box for several RMAs: give them one batch number and open New shipment with all their devices. */
  async function shipTogether(sel) {
    const r = await api('POST', '/api/rmas/batch', { ids: sel.map((x) => x.id) });
    const all = { items: r.rmas.flatMap((x) => x.items) };
    const customers = [...new Set(r.rmas.map((x) => who(x.customer)))];
    picked.clear();
    hooks.startShipment({ kind: 'outbound', address: {}, orderNumber: r.batch, items: shipItems(all) });
    toast(`${r.batch}: ${plural(r.rmas.length, 'RMA')} (${customers.slice(0, 3).join(', ')}${customers.length > 3 ? '…' : ''}) in one box. Pick the address; customs appears for Canada.`, 7000);
  }

  async function tag(r, patch, said) {
    await api('POST', `/api/rmas/${r.id}/tag`, patch);
    toast(`${r.rma_number}: ${said}`);
    load();
  }

  async function move(r, stage) {
    await api('POST', `/api/rmas/${r.id}/stage`, { stage });
    toast(`${r.rma_number} → ${NAMES[stage]}`);
    load();
  }

  async function copyReport(r, btn) {
    const text = supportReport(r);
    try {
      await navigator.clipboard.writeText(text);
      toast('Report copied. Paste it into the email or ticket for BeWhere support.', 5000);
      if (btn) { const t = btn.textContent; btn.textContent = 'Copied ✓'; setTimeout(() => { btn.textContent = t; }, 2000); }
    } catch {
      // Clipboard blocked: show the text so it can be selected and copied by hand.
      const ta = el('textarea', { rows: Math.min(20, text.split('\n').length + 1), readonly: true }, text);
      const box = el('div', { class: 'msg info' }, 'Copy this report (select all, then copy):', ta);
      (btn?.closest('.list-item, .rma-editor') || list).append(box);
      ta.focus(); ta.select();
    }
  }

  function tracking(r) {
    const lines = [];
    const link = (num, url) => (url && /^https:\/\//.test(url) ? el('a', { href: url, target: '_blank', rel: 'noopener' }, num) : num);
    for (const s of r.shipments || []) {
      if (s.status === 'voided') continue;
      lines.push(el('div', { class: 'small' },
        el('b', {}, s.kind === 'return' ? 'Coming back: ' : 'Sent out: '),
        `${s.carrier || ''} `, s.tracking_number ? link(s.tracking_number, s.tracking_url) : 'label',
        ' · ', hooks.trackLine(s.tracking_status, s.tracking_updated_at), s.test_mode ? ' · TEST' : ''));
    }
    if (r.inbound_tracking) lines.push(el('div', { class: 'small' }, el('b', {}, 'Coming back: '), r.inbound_tracking));
    return lines.length ? el('div', {}, lines) : null;
  }

  // Return label (customer → BeWhere), or sending devices back to the customer.
  const shipItems = (r) => {
    const known = new Set(hooks.devices());
    const n = {};
    for (const i of r.items) if (known.has(i.device)) n[i.device] = (n[i.device] || 0) + 1;
    return Object.entries(n).map(([device, quantity]) => ({ device, quantity }));
  };
  function returnLabel(r) {
    hooks.startShipment({ kind: 'return', address: r.customer, orderNumber: r.rma_number, items: shipItems(r) });
    toast(`Return label for ${r.rma_number}: check the address and boxes, then compare rates.`, 5000);
  }
  // Send the RMA's devices somewhere else (e.g. to BeWhere in Canada): pick the
  // address on New shipment; customs is filled in from the devices.
  function shipOn(r) {
    hooks.startShipment({ kind: 'outbound', address: {}, orderNumber: r.rma_number, items: shipItems(r) });
    toast(`Shipment of ${r.rma_number}'s devices: pick the address (Find a saved customer). Customs appears for Canada.`, 6000);
  }
  function shipBack(r) {
    hooks.startShipment({ kind: 'outbound', address: r.customer, orderNumber: r.rma_number, items: shipItems(r) });
    toast(`Shipment for ${r.rma_number}: check devices and boxes, then compare rates.`, 5000);
  }

  // ---------- editor ----------
  async function openEditor(r, prefill = null) {
    const isNew = !r;
    const data = r ? structuredClone(r) : {
      rma_number: '', opened_on: todayKey(), stage: 'received', stage_at: {}, customer: { country: 'US' }, order_number: '',
      items: [], reason: '', resolution: '', inbound_tracking: '', ivan_notes: '', notes: '', log: [], ...prefill,
    };
    let stage = data.stage;
    const f = {};
    // Received date: from the step's date, or today for a new RMA; editable.
    const receivedDay = () => data.stage_at?.received ? dayKey(data.stage_at.received) : data.awaiting ? '' : data.opened_on || todayKey();
    const input = (key, attrs = {}) => (f[key] = el('input', { value: data[key] ?? '', autocomplete: 'off', ...attrs }));
    const uid = Math.random().toString(36).slice(2, 8);

    // Step bar: click a step to set it.
    const stepsBox = el('div');
    let drawMain = null; // set below, with the buttons
    const drawSteps = () => { drawMain?.(); stepsBox.replaceChildren(steps({ ...data, stage, awaiting: f.awaiting?.checked, stage_at: { ...data.stage_at, [stage]: data.stage_at?.[stage] || Date.now(), ...(f.received_on?.value && !f.awaiting?.checked ? { received: new Date(`${f.received_on.value}T12:00`).getTime() } : {}) } },
      (s) => {
        // The Received step holds the arrival date: tapping it opens the date, it does not move the RMA back.
        if (s === 'received') { pickReceived(); return; }
        stage = s; if (f.awaiting) { f.awaiting.checked = false; f.received_on.disabled = false; } drawSteps();
      })); };
    function pickReceived() {
      if (f.awaiting.checked) { f.awaiting.checked = false; f.received_on.disabled = false; if (!f.received_on.value) f.received_on.value = todayKey(); drawSteps(); }
      f.received_on.focus();
      try { f.received_on.showPicker(); } catch { /* older browsers: focus is enough */ }
    }

    // Customer.
    const cust = {};
    const custIn = (k, attrs = {}) => (cust[k] = el('input', { value: data.customer?.[k] || '', autocomplete: 'off', ...attrs }));
    const picker = el('div', { class: 'picker' }, el('div', { class: 'search' }, el('input', { type: 'search', placeholder: 'Find a saved customer (name, company, city, phone…)', autocomplete: 'off' })), el('div', { class: 'picker-results hidden' }));
    hooks.customerPicker(picker, (c) => { const a = hooks.pickToAddress(c); for (const k of Object.keys(cust)) cust[k].value = a[k] || ''; toast(`${who(c)} filled in.`); });
    const addrDetails = el('details', { class: 'rma-addr' }, el('summary', {}, 'Address (only needed to make a return label)'),
      el('div', { class: 'grid' }, ADDRESS.map(([k, label, cls]) => el('label', { class: cls || '' }, label, custIn(k, { type: k === 'email' ? 'email' : k === 'phone' ? 'tel' : 'text' })))));

    // Devices: scan serials one after another.
    const items = (data.items || []).map((i) => ({ ...i }));
    const devList = `rma-devs-${uid}`;
    const resList = `rma-res-${uid}`;
    const scanDevice = el('select', { 'aria-label': 'Device type for the next scans' },
      el('option', { value: '' }, 'Device type…'), hooks.devices().map((d) => el('option', { value: d }, d)));
    scanDevice.value = hooks.devices().includes(store.get('rma.device')) ? store.get('rma.device') : '';
    scanDevice.addEventListener('change', () => store.set('rma.device', scanDevice.value));
    const scan = el('input', { class: 'rma-scan', placeholder: 'Scan or type a serial / IMEI, then Enter', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', enterkeyhint: 'next' });
    const scanMsg = el('div', { class: 'small muted', role: 'status' });
    const itemsBox = el('div');
    const countEl = el('span', { class: 'muted small' });

    function addSerials(raw) {
      const list = String(raw).split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
      let added = 0; const dup = [];
      for (const sn of list) {
        if (items.some((i) => i.serial.toUpperCase() === sn.toUpperCase())) { dup.push(sn); continue; }
        // The serial's prefix says what it is (Settings → Serial prefixes); else the picked type.
        items.push({ serial: sn, device: deviceFromSerial(sn) || scanDevice.value, result: '', finding: '' }); added++;
      }
      renderItems();
      scanMsg.textContent = [added ? `Added ${plural(added, 'device')}.` : '', dup.length ? `Already scanned: ${dup.join(', ')}` : ''].filter(Boolean).join(' ');
      scanMsg.className = `small ${dup.length ? 'rma-late' : 'muted'}`;
    }
    scan.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      if (scan.value.trim()) addSerials(scan.value);
      scan.value = '';
    });
    // Pasting a column of serials adds them all.
    scan.addEventListener('paste', (e) => {
      const t = e.clipboardData?.getData('text') || '';
      if (/[\s,;]/.test(t.trim())) { e.preventDefault(); addSerials(t); scan.value = ''; }
    });

    // Photos per device: saved RMA → uploaded right away; new RMA → kept until it is saved.
    let photos = (data.photos || []).slice();
    const pending = []; // { serial, file, url }
    const sameSn = (a, b) => String(a || '').toUpperCase() === String(b || '').toUpperCase();
    async function shrink(file) {
      // Phone photos are large: send at most 1600 px (JPEG). Anything the browser cannot read goes as it is.
      try {
        const bmp = await createImageBitmap(file);
        const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
        const c = document.createElement('canvas');
        c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
        c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
        const blob = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.85));
        return blob ? new File([blob], `${file.name.replace(/\.[^.]+$/, '') || 'photo'}.jpg`, { type: 'image/jpeg' }) : file;
      } catch { return file; }
    }
    async function uploadPhotos(rmaId, serial, files) {
      const form = new FormData();
      form.append('serial', serial || '');
      for (const f of files) form.append('photo', f, f.name);
      const r = await api('POST', `/api/rmas/${rmaId}/photos`, undefined, { form });
      photos = r.photos || []; data.log = r.log; drawLog();
      return r;
    }
    function photoPicker(serial) {
      const pick = el('input', { type: 'file', accept: 'image/*', multiple: true, class: 'hidden' });
      const btn = el('button', { class: 'btn small rma-photo-btn', type: 'button', title: 'Add photos of this device', onclick: () => pick.click() }, '+ Photo');
      pick.addEventListener('change', () => busy(btn, async () => {
        const files = await Promise.all([...pick.files].map(shrink)); pick.value = '';
        if (!files.length) return;
        if (data.id) { await uploadPhotos(data.id, serial, files); toast(`${plural(files.length, 'photo')} added`); }
        else for (const f of files) pending.push({ serial, file: f, url: URL.createObjectURL(f) });
        renderItems();
      }).catch((e) => toast(e.message)));
      return [btn, pick];
    }
    function thumbs(serial, { others = false } = {}) {
      const known = items.map((i) => i.serial);
      const mine = (p) => (others ? !known.some((k) => sameSn(k, p.serial)) : sameSn(p.serial, serial));
      const saved = photos.filter(mine).map((p) => el('span', { class: 'rma-thumb' },
        el('a', { href: `/api/rma-photos/${p.id}`, target: '_blank', rel: 'noopener', title: `${p.serial || 'Photo'} · ${new Date(p.created_at).toLocaleString()}${p.created_by ? ` · ${p.created_by}` : ''}` },
          el('img', { src: `/api/rma-photos/${p.id}`, alt: `Photo ${p.serial || ''}`, loading: 'lazy' })),
        el('button', { class: 'x', type: 'button', 'aria-label': 'Remove photo', onclick: (e) => busy(e.target, async () => {
          if (!confirm('Remove this photo?')) return;
          const r = await api('DELETE', `/api/rma-photos/${p.id}`);
          photos = r.photos || []; data.log = r.log; drawLog(); renderItems();
        }) }, '×')));
      const waiting = pending.filter((p) => (others ? !known.some((k) => sameSn(k, p.serial)) : sameSn(p.serial, serial))).map((p) => el('span', { class: 'rma-thumb pending', title: 'Uploads when you save' },
        el('img', { src: p.url, alt: 'New photo' }),
        el('button', { class: 'x', type: 'button', 'aria-label': 'Remove photo', onclick: () => { pending.splice(pending.indexOf(p), 1); URL.revokeObjectURL(p.url); renderItems(); } }, '×')));
      return saved.length || waiting.length ? el('div', { class: 'rma-thumbs' }, ...saved, ...waiting) : null;
    }
    async function uploadPending(rmaId) {
      const by = new Map();
      for (const p of pending) { const k = p.serial || ''; if (!by.has(k)) by.set(k, []); by.get(k).push(p.file); }
      for (const [serial, files] of by) await uploadPhotos(rmaId, serial, files);
      for (const p of pending) URL.revokeObjectURL(p.url);
      pending.length = 0;
    }

    function renderItems() {
      clear(itemsBox);
      countEl.textContent = items.length ? `${plural(items.length, 'device')} · ${resultSummary(items)}` : '';
      if (!items.length) { itemsBox.append(el('p', { class: 'muted small' }, 'No devices yet. Scan the first serial above.')); return; }
      items.forEach((it, i) => itemsBox.append(el('div', { class: 'rma-item' },
        el('span', { class: 'rma-n' }, i + 1),
        el('label', {}, 'Serial / IMEI', el('input', { value: it.serial, autocomplete: 'off', oninput: (e) => { it.serial = e.target.value.trim(); } })),
        el('label', {}, 'Device', el('input', { list: devList, value: it.device, autocomplete: 'off', oninput: (e) => { it.device = e.target.value; } })),
        el('label', {}, 'Result', el('select', { onchange: (e) => { it.result = e.target.value; countEl.textContent = `${plural(items.length, 'device')} · ${resultSummary(items)}`; } },
          el('option', { value: '' }, 'Not inspected yet'), RESULTS.map((o) => el('option', { value: o, selected: o === it.result }, o)))),
        el('label', { class: 'rma-finding' }, 'What you found', el('input', { list: resList, value: it.finding, autocomplete: 'off', oninput: (e) => { it.finding = e.target.value; } })),
        el('div', { class: 'rma-item-photos' }, photoPicker(it.serial)),
        el('button', { class: 'x', type: 'button', 'aria-label': `Remove ${it.serial || 'device'}`, onclick: () => { items.splice(i, 1); renderItems(); } }, '×'),
        thumbs(it.serial))));
      const other = thumbs('', { others: true });
      if (other) itemsBox.append(el('div', { class: 'small muted' }, 'Other photos (serial changed or removed):'), other);
    }
    renderItems();

    // BeWhere's email: paste it to fill in serials, tracking and arrival day; the
    // text is kept as the request (what to look for / what they want to know).
    const emailText = el('textarea', { rows: 5, placeholder: 'Paste the email from BeWhere, e.g. “This device BSPAC4125… arrived on Friday. Tracking number: …”' });
    const emailMsg = el('div');
    f.request = el('textarea', { rows: 3 }, data.request || '');
    // New RMA: just the email first; the form shows after Fill in (or "type it in").
    const formBody = el('div', { class: isNew && !prefill ? 'hidden' : '' });
    const showForm = () => { formBody.classList.remove('hidden'); byHand.classList.add('hidden'); };
    const byHand = el('button', { class: 'linkish', type: 'button', onclick: () => { showForm(); f.rma_number.focus(); } }, 'or fill it in by hand');
    // After Fill in, the pasted email folds away (tap to see it or fill in again).
    const emailInput = el('div', { class: 'rma-email-in' },
      el('label', {}, 'Paste BeWhere\u2019s email', emailText),
      el('div', { class: 'row wrap' }, el('button', { class: 'btn primary', type: 'button', onclick: (e) => busy(e.target, async () => {
        await fillFromEmail();
        if (emailText.value.trim()) { showForm(); emailInput.classList.add('hidden'); reopen.classList.remove('hidden'); }
      }) }, 'Fill in from email'), isNew && !prefill ? byHand : ''));
    const reopen = el('button', { class: 'linkish small hidden', type: 'button', onclick: () => { emailInput.classList.remove('hidden'); reopen.classList.add('hidden'); } }, 'Show the pasted email');
    const emailBox = isNew ? el('div', { class: 'rma-email' }, emailInput, emailMsg, reopen) : null;
    const askBox = el('label', { class: 'rma-askbox' }, 'What BeWhere asked / what to look for', f.request);
    /**
     * Customer for an email: what the email says, then the label (or no-label device list)
     * the serial went out on, then the saved customer with that company / email.
     * Only empty boxes are filled. Returns lines saying where each part came from.
     */
    async function fillCustomer(r, text) {
      const said = [];
      const empty = (k) => !cust[k]?.value.trim() || (k === 'country' && cust[k].value.trim() === 'US' && !cust.street1.value.trim());
      const put = (a, from) => {
        const got = Object.keys(cust).filter((k) => a[k] && empty(k));
        for (const k of got) { cust[k].value = a[k]; cust[k].classList.remove('missing'); }
        const ORDER = ['company', 'name', 'street1', 'phone', 'email'];
        const shown = ORDER.filter((k) => got.includes(k)).map((k) => ({ street1: 'address', name: 'contact' }[k] || k));
        if (shown.length) said.push(`${shown.join(', ')} ${from}`);
        if (got.some((k) => ADDRESS.some(([x]) => x === k))) addrDetails.open = true;
        return got.length;
      };
      put(parseEmailCustomer(text), 'from the email');
      // Where did this device go? The newest label (or device list) with the serial.
      for (const sn of r.serials) {
        try {
          const ships = (await api('GET', `/api/shipments?q=${encodeURIComponent(sn)}`))
            .filter((s) => ['purchased', 'voided'].includes(s.status) && s.kind !== 'return'
              && (s.device_list?.rows || []).some((row) => row.some((v) => String(v).toUpperCase() === sn)))
            .sort((a, b) => b.created_at - a.created_at);
          const s = ships[0];
          if (s) {
            const sameCo = !cust.company.value.trim() || (s.recipient.company || '').toLowerCase() === cust.company.value.trim().toLowerCase();
            if (sameCo) put({ ...s.recipient }, `from the label ${sn} shipped on (${fmtDay(dayKeyOf(new Date(s.created_at)))}${s.order_number ? `, order ${s.order_number}` : ''}, to ${who(s.recipient)})`);
            if (sameCo && s.order_number && !f.order_number.value.trim()) f.order_number.value = s.order_number;
            // Shipped to someone else (e.g. the reseller): say so, change nothing.
            if (!sameCo) said.push(`note: ${sn} went out on ${fmtDay(dayKeyOf(new Date(s.created_at)))} to ${who(s.recipient)}${s.order_number ? ` (order ${s.order_number})` : ''}`);
            break;
          }
          const lists = (await api('GET', `/api/device-lists?q=${encodeURIComponent(sn)}`)) || [];
          const d = lists[0];
          if (d) {
            if (d.customer) put({ company: d.customer }, `from device list ${d.wo} (${sn} is on it)`);
            if (d.wo && !f.order_number.value.trim()) f.order_number.value = d.wo;
            break;
          }
        } catch { /* lookups are a help, not required */ }
      }
      // The saved customer with that company or email fills in the rest of the address.
      const key = cust.email.value.trim() || cust.company.value.trim();
      if (key && empty('street1')) {
        try {
          const k = key.toLowerCase();
          const hits = (await api('GET', `/api/customers?q=${encodeURIComponent(key)}`))
            .filter((c) => (c.email || '').toLowerCase() === k || (c.company || '').toLowerCase() === k);
          if (hits.length === 1) put(hooks.pickToAddress(hits[0]), `from saved customer ${who(hits[0])}`);
          else if (hits.length > 1) said.push(`${hits.length} saved customers match "${key}": pick one below`);
        } catch { /* optional */ }
      }
      return said;
    }
    async function fillFromEmail() {
      const r = parseRmaEmail(emailText.value);
      clear(emailMsg);
      if (!emailText.value.trim()) { emailMsg.append(msg('warn', 'Paste the email first.')); return; }
      // Serials in the email are offered, not added: scan the device in your hand (or tap to add).
      const fresh = r.serials.filter((sn) => !items.some((i) => i.serial.toUpperCase() === sn));
      if (r.tracking.length && !f.inbound_tracking.value.trim()) f.inbound_tracking.value = r.tracking.join(' ');
      if (r.arrived) { f.received_on.value = r.arrived; f.received_on.disabled = false; stage = 'received'; f.awaiting.checked = false; drawSteps(); }
      if (!f.request.value.trim()) f.request.value = r.request;
      if (r.caseNumber && !f.rma_number.value.trim()) { f.rma_number.value = r.caseNumber; f.rma_number.classList.remove('missing'); }
      const custFound = await fillCustomer(r, emailText.value);
      const found = [
        r.serials.length ? `${plural(r.serials.length, 'serial')} in the email (not added: scan the device, or tap it below)` : 'No serial number in the email',
        r.tracking.length ? `tracking ${r.tracking.join(', ')}` : null,
        r.arrived ? `arrived ${r.arrivedText} (${fmtDay(r.arrived)}): set as the Received date` : null,
        r.caseNumber ? `case # ${r.caseNumber}` : 'no RMA / case number in the email: type yours',
      ].filter(Boolean).join(' · ');
      emailMsg.append(msg(r.serials.length ? 'ok' : 'warn', found + '.'));
      if (fresh.length) {
        const chips = fresh.map((sn) => el('button', { class: 'btn small', type: 'button', onclick: (e) => { addSerials(sn); e.target.remove(); if (!sugg.querySelector('button.sn')) sugg.remove(); } }, `+ ${sn}`));
        chips.forEach((c) => c.classList.add('sn'));
        const sugg = el('div', { class: 'msg info rma-sugg' }, 'Serials in the email: ', ...chips,
          fresh.length > 1 ? el('button', { class: 'btn small', type: 'button', onclick: () => { addSerials(fresh.join(' ')); sugg.remove(); } }, 'Add all') : '');
        emailMsg.append(sugg);
      }
      emailMsg.append(custFound.length ? msg('ok', `Customer filled in: ${custFound.join('; ')}. Check it before saving.`)
        : msg('warn', 'No customer in the email, and the serial was not found on a label or device list: pick the customer below.'));
      // Already on another RMA? (BeWhere may write again about the same device.)
      for (const sn of r.serials) {
        try {
          const hit = (await api('GET', `/api/rmas?stage=&q=${encodeURIComponent(sn)}`)).rmas.filter((x) => x.items.some((i) => i.serial.toUpperCase() === sn));
          if (hit.length) emailMsg.append(msg('warn', `${sn} is already on ${hit.map((x) => `${x.rma_number} (${NAMES[x.stage]})`).join(', ')}. Open that RMA instead if it is the same return.`));
        } catch { /* the check is a help, not required */ }
      }
      scan.focus({ preventScroll: true });
    }

    // Tags beside the steps.
    f.awaiting = el('input', { type: 'checkbox', checked: !!data.awaiting, onchange: () => {
      if (f.awaiting.checked) stage = 'received';
      f.received_on.disabled = f.awaiting.checked;
      if (!f.awaiting.checked && !f.received_on.value) f.received_on.value = todayKey();
      drawSteps();
    } });
    f.ivan = el('input', { type: 'checkbox', checked: !!data.ivan, onchange: () => { ivanNotes.classList.toggle('hidden', !f.ivan.checked && !f.ivan_notes.value); } });
    f.ivan_notes = el('textarea', { rows: 3 }, data.ivan_notes || '');
    const ivanNotes = el('label', { class: data.ivan || data.ivan_notes ? '' : 'hidden' }, 'What Ivan was asked, ticket #, answer', f.ivan_notes);
    f.received_on = el('input', { type: 'date', max: todayKey(), value: receivedDay(), disabled: !!data.awaiting, onchange: () => drawSteps() });
    const tagsBox = el('div', { class: 'rma-tags' },
      el('label', { class: 'rma-recv' }, el('span', {}, 'Received on'), f.received_on),
      el('label', { class: 'check' }, f.awaiting, el('span', {}, 'Not arrived yet (waiting for the device)')),
      el('label', { class: 'check' }, f.ivan, el('span', {}, 'Ivan is helping on this one')));
    const ivanBox = ivanNotes;
    const out = el('div');
    // Log: what happened, newest first. Add your own lines ("Emailed BeWhere support", with the day).
    const QUICK_LOG = ['Emailed BeWhere support', 'BeWhere support replied', 'Emailed the customer', 'Called the customer', 'Shipped the device to BeWhere', 'Waiting on BeWhere'];
    const logList = el('ul', { class: 'rma-loglist' });
    const logDate = el('input', { type: 'date', max: todayKey(), value: todayKey(), 'aria-label': 'Day it happened' });
    const logText = el('input', { placeholder: 'What happened, e.g. Emailed BeWhere support', autocomplete: 'off', list: `rma-logq-${uid}`,
      onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); addLogBtn.click(); } } });
    const addLogBtn = el('button', { class: 'btn small primary', type: 'button', onclick: (e) => busy(e.target, async () => {
      const m = logText.value.trim();
      if (!m) { logText.focus(); return; }
      if (!data.id) { toast('Save the RMA first, then add to its log.'); return; }
      const r = await api('POST', `/api/rmas/${data.id}/log`, { m, on: logDate.value });
      data.log = r.log; logText.value = ''; logDate.value = todayKey(); drawLog();
      toast('Added to the log');
    }) }, 'Add to log');
    function drawLog() {
      const all = (data.log || []).slice().sort((a, b) => b.t - a.t);
      logList.replaceChildren(...(all.length ? all.slice(0, logAll ? all.length : 6).map((l) => el('li', { class: l.manual ? 'manual' : '' },
        el('span', { class: 'muted small' }, l.logged ? fmtDay(dayKey(l.t)) : fmtDate(l.t)), ' ', l.m, l.by ? el('span', { class: 'muted small' }, ` · ${l.by}`) : ''))
        : [el('li', { class: 'muted small' }, 'Nothing yet.')]),
      all.length > 6 && !logAll ? el('li', {}, el('button', { class: 'linkish small', type: 'button', onclick: () => { logAll = true; drawLog(); } }, `Show all ${all.length}`)) : '');
    }
    let logAll = false;
    const logBlock = el('section', { class: 'rma-block rma-logblock' },
      el('h3', {}, 'Log'),
      isNew ? el('p', { class: 'muted small' }, 'After you save, add what happened here (e.g. “Emailed BeWhere support”).')
        : [el('div', { class: 'rma-quicklog' }, ...QUICK_LOG.map((q) => el('button', { class: 'btn small ghost', type: 'button', onclick: () => { logText.value = q; logText.focus(); } }, q))),
          el('div', { class: 'rma-logadd' }, logDate, logText, addLogBtn),
          el('datalist', { id: `rma-logq-${uid}` }, QUICK_LOG.map((q) => el('option', { value: q })))],
      logList);
    drawLog();
    const current = () => ({ ...data, ...readForm(stage) });

    // Less used details: folded away under More.
    f.priority = el('select', {}, Object.entries(PRIORITY).map(([v, t]) => el('option', { value: v, selected: v === (data.priority || 'normal') }, t)));
    input('order_number'); input('inbound_tracking'); input('resolution'); input('batch', { placeholder: 'Not in a batch' });
    f.notes = el('textarea', { rows: 3 }, data.notes || '');
    const filled = [data.priority && data.priority !== 'normal' && PRIORITY[data.priority], data.order_number && `order ${data.order_number}`, data.reason, data.inbound_tracking && 'return tracking', data.resolution && 'outcome', data.notes && 'notes'].filter(Boolean);
    const moreBox = el('details', { class: 'rma-more' }, el('summary', {}, 'More', filled.length ? el('span', { class: 'muted small' }, ` · ${filled.join(', ')}`) : ''),
      el('div', { class: 'grid' },
        el('label', {}, 'Priority', f.priority),
        el('label', {}, 'Original order #', f.order_number),
        el('label', {}, 'Customer reported', el('input', { list: `rma-why-${uid}`, value: data.reason || '', autocomplete: 'off', oninput: (e) => { data.reason = e.target.value; } })),
        el('label', {}, 'Return tracking (customer\u2019s own label)', f.inbound_tracking),
        el('label', { class: 'span2' }, 'Outcome from BeWhere support (replace, credit…)', f.resolution),
        // Set by "Ship together"; shown only when the RMA is in a batch.
        el('label', { class: data.batch ? 'span2' : 'span2 hidden' }, 'Shipping batch', f.batch),
        el('label', { class: 'span2' }, 'Notes', f.notes)),
      el('datalist', { id: `rma-why-${uid}` }, REASONS.map((d) => el('option', { value: d }))));

    // Buttons: Save → the next step, Save, and More.
    const nextStep = () => (f.awaiting.checked ? 'arrived' : NEXT[stage]);
    const mainBtn = el('button', { class: 'btn primary', onclick: (e) => busy(e.target, async () => {
      if (stage === 'inspected' && !f.awaiting.checked && items.length) await copyReport(current(), null);
      await save(true);
    }) });
    drawMain = () => {
      const n = nextStep();
      mainBtn.classList.toggle('hidden', !n);
      mainBtn.textContent = n === 'arrived' ? 'Save · it arrived' : stage === 'inspected' ? 'Save · send report to BeWhere' : `Save · mark ${NAMES[n]?.toLowerCase()}`;
    };
    const moreActions = moreMenu([
      el('button', { type: 'button', onclick: (e) => copyReport(current(), e.target) }, 'Copy report for BeWhere'),
      // Saves first, so the file has what is on screen.
      el('button', { type: 'button', onclick: (e) => busy(e.target, async () => {
        const saved = await save(false, { keepOpen: true });
        const a = el('a', { href: `/api/rmas/${saved.id}/devices.xlsx`, download: '' }); document.body.append(a); a.click(); a.remove();
        if (isNew) openEditor(saved);
      }) }, 'Save & export devices to Excel'),
      el('button', { type: 'button', onclick: (e) => printLabel(e.target, false) }, 'Save & print issue label'),
      el('button', { type: 'button', onclick: (e) => printLabel(e.target, true) }, 'Print one label per device'),
      !isNew ? el('button', { type: 'button', onclick: () => returnLabel(current()) }, 'Return label') : null,
      !isNew ? el('button', { type: 'button', onclick: () => shipBack(current()) }, 'Ship to customer') : null,
      !isNew ? el('button', { type: 'button', onclick: () => shipOn(current()) }, 'Ship these devices…') : null,
      !isNew && hooks.isAdmin() ? el('button', { class: 'danger', type: 'button', onclick: (e) => busy(e.target, async () => {
        if (!confirm(`Delete ${data.rma_number}? Its history is lost. Labels already bought are not affected.`)) return;
        await api('DELETE', `/api/rmas/${data.id}`);
        toast(`${data.rma_number} deleted`);
        close(); load();
      }) }, 'Delete RMA') : null,
    ]);

    formBody.replaceChildren(...[
      el('section', { class: 'rma-block' },
        el('h3', {}, 'Case & devices'),
        el('label', { class: 'rma-num' }, 'RMA / case # (yours or BeWhere\u2019s, required)', input('rma_number', { required: true, placeholder: 'e.g. the case number from BeWhere' })),
        stepsBox,
        tagsBox,
        el('div', { class: 'rma-scanrow' }, scanDevice, scan),
        scanMsg,
        el('div', { class: 'rma-count' }, countEl),
        itemsBox,
        askBox,
        ivanBox),
      el('section', { class: 'rma-block' },
        el('h3', {}, 'Customer'), picker,
        el('div', { class: 'grid' },
          el('label', {}, 'Company', custIn('company')),
          el('label', {}, 'Contact name', custIn('name'))),
        addrDetails),
      moreBox,
      !isNew ? tracking(data) : null,
      out,
      el('div', { class: 'hrow-actions rma-actions' },
        mainBtn,
        el('button', { class: 'btn', onclick: (e) => busy(e.target, () => save(false)) }, 'Save'),
        moreActions),
      logBlock,
    ].filter(Boolean));

    editor.replaceChildren(...[
      el('div', { class: 'card-head' }, el('h2', {}, isNew ? 'New RMA' : `${data.rma_number} · ${who(data.customer)}`),
        el('button', { class: 'btn ghost small', onclick: close }, 'Close')),
      emailBox,
      formBody,
      el('datalist', { id: devList }, [...new Set([...hooks.devices(), ...getPrefixes().map((p) => p.meaning)])].map((d) => el('option', { value: d }))),
      el('datalist', { id: resList }, ['Won\'t power on', 'Not reporting', 'No GPS fix', 'Battery won\'t charge', 'Cracked case', 'Water damage', 'Works normally'].map((d) => el('option', { value: d }))),
    ].filter(Boolean));
    drawSteps();
    editor.classList.remove('hidden');
    editor.scrollIntoView({ behavior: 'smooth', block: 'start' });
    (formBody.classList.contains('hidden') ? emailText : scan).focus({ preventScroll: true });

    // Opened = the day it arrived (Received on); an RMA waiting for its device keeps the day it was made.
    function openedOn() {
      const rec = !f.awaiting.checked && f.received_on.value;
      if (!rec) return data.opened_on || todayKey();
      return isNew || !data.opened_on || rec < data.opened_on ? rec : data.opened_on;
    }
    function readForm(st) {
      if (scan.value.trim()) { addSerials(scan.value); scan.value = ''; }
      return {
        rma_number: f.rma_number.value.trim(), opened_on: openedOn(), received_on: f.awaiting.checked ? '' : f.received_on.value, stage: st, order_number: f.order_number.value.trim(),
        customer: Object.fromEntries(Object.entries(cust).map(([k, v]) => [k, v.value.trim()])),
        items: items.map((i) => ({ serial: String(i.serial || '').trim(), device: String(i.device || '').trim(), result: i.result || '', finding: String(i.finding || '').trim() })),
        reason: String(data.reason || '').trim(), resolution: f.resolution.value.trim(), inbound_tracking: f.inbound_tracking.value.trim(),
        ivan_notes: f.ivan_notes.value.trim(), notes: f.notes.value.trim(),
        awaiting: f.awaiting.checked && st === 'received', ivan: f.ivan.checked,
        priority: f.priority.value, batch: f.batch.value.trim(), request: f.request.value.trim(),
      };
    }

    async function save(advance, { keepOpen = false } = {}) {
      clear(out);
      if (!f.rma_number.value.trim()) {
        f.rma_number.classList.add('missing'); f.rma_number.focus();
        out.append(msg('bad', 'Enter the RMA or case number first.'));
        throw new Error('Enter the RMA or case number first.');
      }
      const body = readForm(advance && !(f.awaiting.checked) ? NEXT[stage] || stage : stage);
      if (advance && f.awaiting.checked) { body.awaiting = false; }
      try {
        const saved = isNew ? await api('POST', '/api/rmas', body) : await api('PUT', `/api/rmas/${data.id}`, body);
        if (pending.length) await uploadPending(saved.id);
        toast(`${saved.rma_number} saved · ${NAMES[saved.stage]}`);
        if (keepOpen) { load(); return saved; }
        close(); load();
        return saved;
      } catch (e) { out.append(msg('bad', e.message)); throw e; }
    }

    // Save first so the label shows what is on screen. The tab is opened during
    // the click (Safari blocks tabs opened after waiting), then pointed at the PDF.
    async function printLabel(btn, perDevice) {
      const win = window.open('', '_blank');
      try {
        const saved = await busy(btn, () => save(false, { keepOpen: true }));
        const url = `/api/rmas/${saved.id}/issue-label?view=1${perDevice ? '&per=device' : ''}`;
        if (win) win.location = url; else window.location.href = url;
        if (isNew) openEditor(saved);
      } catch { win?.close(); }
    }
  }
  function close() { editor.classList.add('hidden'); clear(editor); }

  return {
    load,
    /** Start an RMA from a shipment in History: customer and order # filled in. */
    startFrom(s) {
      return openEditor(null, {
        stage: 'received', awaiting: true,
        customer: { ...s.recipient },
        order_number: s.order_number || '',
      });
    },
  };
}
