// Thin Shippo REST client. The API key lives only in the server environment
// (SHIPPO_API_KEY) and never reaches the browser.
import { getSetting } from './db.js';

const BASE = 'https://api.goshippo.com';

export function shippoKey() {
  const k = process.env.SHIPPO_API_KEY || '';
  return k.trim();
}
export function isTestMode() {
  return !shippoKey() || shippoKey().startsWith('shippo_test_');
}

export class ShippoError extends Error {
  constructor(message, status, body) { super(message); this.status = status; this.body = body; }
}

async function call(method, path, body) {
  const key = shippoKey();
  if (!key) throw new ShippoError('SHIPPO_API_KEY is not configured on the server.', 500);
  if (process.env.SHIPPO_REQUIRE_TEST === 'true' && !key.startsWith('shippo_test_')) {
    throw new ShippoError('Live Shippo key refused: SHIPPO_REQUIRE_TEST=true. Remove that setting to go live.', 400);
  }
  const res = await fetch(BASE + path, {
    method,
    headers: { Authorization: `ShippoToken ${key}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(60_000),
  });
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
  if (!res.ok) {
    const detail = typeof data === 'object' ? JSON.stringify(data).slice(0, 600) : String(data);
    throw new ShippoError(`Shippo ${method} ${path} failed (${res.status}): ${detail}`, res.status, data);
  }
  return data;
}

// ---------- carrier accounts ----------
const SUPPORTED = new Set(['ups', 'fedex']);

function envList(name) {
  return (process.env[name] || '').split(',').map((s) => s.trim()).filter(Boolean);
}

function looksLikeInXpress(acct) {
  const hay = JSON.stringify([acct.account_id, acct.metadata, acct.parameters?.account_nickname, acct.carrier_name]).toLowerCase();
  return hay.includes('inxpress') || hay.includes('in xpress');
}

/** All UPS/FedEx accounts on the Shippo account, annotated with why each is or isn't usable. */
export async function listCarrierAccounts() {
  const all = [];
  let page = 1;
  for (;;) {
    const data = await call('GET', `/carrier_accounts?results=100&page=${page}`);
    all.push(...(data.results || []));
    if (!data.next || page > 10) break;
    page++;
  }
  const excluded = new Set(envList('SHIPPO_EXCLUDED_ACCOUNTS'));
  const selected = new Set(getSetting('carrier_accounts') || []);
  const names = getSetting('carrier_account_names') || {};
  return all
    .filter((a) => SUPPORTED.has(String(a.carrier).toLowerCase()))
    .map((a) => {
      let blocked = null;
      if (excluded.has(a.object_id) || excluded.has(a.account_id)) blocked = 'Excluded by SHIPPO_EXCLUDED_ACCOUNTS';
      else if (looksLikeInXpress(a)) blocked = 'InXpress account — excluded';
      else if (a.active === false) blocked = 'Inactive in Shippo';
      return {
        object_id: a.object_id, carrier: a.carrier, account_id: a.account_id,
        nickname: names[a.object_id] || shippoTitle(a), shippo_title: shippoTitle(a),
        custom_name: names[a.object_id] || '', test: a.test,
        shippo_managed: !!a.is_shippo_account,
        blocked, selected: !blocked && selected.has(a.object_id),
      };
    });
}

/** The title given to an account in Shippo. Shippo keeps it in different fields per carrier. */
function shippoTitle(a) {
  const p = a.parameters || {};
  const cands = [p.account_nickname, p.nickname, p.account_name, p.title, p.description,
    a.title, a.description, a.nickname, typeof a.metadata === 'string' ? a.metadata : null];
  const t = cands.find((v) => typeof v === 'string' && v.trim() && v.trim().length <= 60 && !/^[[{]/.test(v.trim()));
  return t ? t.trim() : '';
}

/** The account ids rates may come from: chosen in Settings, minus anything blocked. */
export async function usableAccounts() {
  const accts = (await listCarrierAccounts()).filter((a) => a.selected);
  if (!accts.length) {
    throw new ShippoError('No UPS/FedEx account is selected. Open Settings → Carrier accounts and tick the UPS/FedEx accounts to use.', 400);
  }
  return accts;
}
export async function usableAccountIds() {
  return (await usableAccounts()).map((a) => a.object_id);
}

/** A short name for a carrier account, shown next to its rates. */
export function accountLabel(a) {
  const carrier = String(a.carrier || '').toUpperCase();
  if (a.nickname) return `${carrier} · ${a.nickname}`;
  if (a.shippo_managed) return `Shippo's ${carrier} account`;
  const id = String(a.account_id || '');
  return `Your ${carrier} account${id && !/^\*+$/.test(id) ? ` ${id}` : ''}`;
}

// ---------- addresses ----------
export function toShippoAddress(a) {
  return {
    name: a.name || '', company: a.company || '',
    street1: a.street1 || '', street2: a.street2 || '',
    city: a.city || '', state: a.state || '', zip: a.zip || '', country: a.country || 'US',
    phone: a.phone || '', email: a.email || '',
  };
}

export async function validateAddress(a) {
  const data = await call('POST', '/addresses', { ...toShippoAddress(a), validate: true });
  const v = data.validation_results || {};
  return {
    is_valid: v.is_valid ?? null,
    messages: (v.messages || []).map((m) => m.text || m.code),
    suggestion: {
      name: data.name, company: data.company, street1: data.street1, street2: data.street2,
      city: data.city, state: data.state, zip: data.zip, country: data.country,
      phone: data.phone, email: data.email,
    },
    is_residential: data.is_residential ?? null,
  };
}

// ---------- shipments & rates ----------
export function toShippoParcel(p) {
  return {
    length: String(p.length), width: String(p.width), height: String(p.height), distance_unit: 'in',
    weight: String(p.weight), mass_unit: 'lb',
  };
}

function simplifyRate(r) {
  return {
    object_id: r.object_id,
    carrier: r.provider,
    service: r.servicelevel?.name,
    service_token: r.servicelevel?.token,
    amount: r.amount, currency: r.currency,
    estimated_days: r.estimated_days ?? null,
    duration_terms: r.duration_terms || '',
    carrier_account: r.carrier_account,
    attributes: r.attributes || [],
  };
}

/**
 * Creates a Shippo shipment and returns its rates, restricted to the selected
 * UPS/FedEx accounts.
 * @param o { from, to, returnTo, parcels, reference, isReturn }
 */
export async function rateShipment(o) {
  const accts = await usableAccounts();
  const accounts = accts.map((a) => a.object_id);
  const labels = new Map(accts.map((a) => [a.object_id, { label: accountLabel(a), shippo_managed: a.shippo_managed }]));
  const body = {
    address_from: toShippoAddress(o.from),
    address_to: toShippoAddress(o.to),
    parcels: o.parcels.map(toShippoParcel),
    carrier_accounts: accounts,
    async: false,
    extra: {},
  };
  if (o.returnTo) body.address_return = toShippoAddress(o.returnTo);
  // A later ship date: carriers quote (and date the label) for that day.
  if (o.shipDate) body.shipment_date = new Date(`${o.shipDate}T12:00:00`).toISOString();
  if (o.reference) body.extra.reference_1 = String(o.reference).slice(0, 35);
  // Shippo: for return labels, keep from/to as for the outbound shipment;
  // Shippo/the carrier swaps them. Do not swap manually.
  if (o.isReturn) body.extra.is_return = true;
  // Crossing a border: create the customs items and declaration first, then
  // attach the declaration to the shipment (UPS/FedEx rate and label with it).
  if (o.customs) {
    const itemIds = [];
    for (const item of o.customs.items) itemIds.push((await call('POST', '/customs/items', item)).object_id);
    const decl = await call('POST', '/customs/declarations', { ...o.customs.declaration, items: itemIds });
    body.customs_declaration = decl.object_id;
  }

  // UPS/FedEx sometimes answer "Too Many Requests" (busy, especially Shippo's
  // shared test accounts). Wait and ask again a couple of times before giving up.
  const allowed = new Set(accounts);
  let data, rates, messages;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, attempt * 2500));
    data = await call('POST', '/shipments', body);
    rates = (data.rates || [])
      .filter((r) => allowed.has(r.carrier_account))
      .map(simplifyRate)
      .map((r) => ({ ...r, account_label: labels.get(r.carrier_account)?.label || '', account_shippo: !!labels.get(r.carrier_account)?.shippo_managed }))
      .sort((a, b) => Number(a.amount) - Number(b.amount));
    messages = [...new Set((data.messages || []).map((m) => `${m.source || ''}: ${m.text || m.code || ''}`.trim()))];
    const throttled = messages.some((m) => /too many requests|rate limit|429/i.test(m));
    if (rates.length || !throttled) break;
  }
  messages = messages.map((m) => (/too many requests/i.test(m)
    ? `${m.split(':')[0]} is busy right now (too many requests). Wait a minute and click Compare rates again.`
    : m));
  return { shipment_id: data.object_id, rates, messages: [...new Set(messages)] };
}

/** Buys a label for a rate. Returns tracking + every label URL (multi-piece safe). */
export async function purchaseRate(rateId, labelFileType = 'PDF_4x6') {
  const t = await call('POST', '/transactions', { rate: rateId, label_file_type: labelFileType, async: false });
  if (t.status !== 'SUCCESS') {
    const msgs = (t.messages || []).map((m) => m.text || m.code).join('; ');
    throw new ShippoError(`Label purchase failed: ${msgs || t.status}`, 400, t);
  }
  // Multi-parcel shipments produce one transaction per parcel.
  let labels = [t.label_url];
  let trackingNumbers = [t.tracking_number];
  try {
    const all = await call('GET', `/transactions?rate=${encodeURIComponent(rateId)}&results=50`);
    const ok = (all.results || []).filter((x) => x.status === 'SUCCESS');
    if (ok.length > 1) {
      labels = ok.map((x) => x.label_url);
      trackingNumbers = ok.map((x) => x.tracking_number);
    }
  } catch { /* single label is fine */ }
  return {
    transaction_id: t.object_id,
    tracking_number: t.tracking_number,
    tracking_numbers: trackingNumbers,
    tracking_url: t.tracking_url_provider,
    label_url: t.label_url,
    label_urls: labels,
    commercial_invoice_url: t.commercial_invoice_url || null,
  };
}

export async function refundLabel(transactionId) {
  return call('POST', '/refunds', { transaction: transactionId, async: false });
}

export async function getTracking(carrier, trackingNumber) {
  const data = await call('GET', `/tracks/${encodeURIComponent(String(carrier).toLowerCase())}/${encodeURIComponent(trackingNumber)}`);
  const s = data.tracking_status || {};
  return {
    status: s.status || 'UNKNOWN',
    details: s.status_details || '',
    date: s.status_date || null,
    eta: data.eta || null,
    history: (data.tracking_history || []).map((h) => ({ status: h.status, details: h.status_details, date: h.status_date, location: h.location })),
  };
}
