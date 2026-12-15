// Order intake: turns pasted text, screenshots, photos and PDFs into a
// recipient address + device list. Two layers:
//   1. A local parser for labeled "Field: value" lines (no AI, instant).
//   2. Claude, for everything else (free text, images, PDFs).
// Missing information is reported as missing — never filled in by guessing.
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { resolveDevice } from './packing.js';

export const REQUIRED_ADDRESS_FIELDS = ['name', 'street1', 'city', 'state', 'zip', 'country'];
const ADDRESS_FIELDS = ['name', 'company', 'street1', 'street2', 'city', 'state', 'zip', 'country', 'phone', 'email'];


// ---------- 1. local labeled-field parser ----------
// Reads "Label: value" lines exactly as written (BeWhere order emails/PDFs and
// similar). It splits a one-line address only when it ends in "state ZIP";
// anything it cannot split cleanly is left for a person to enter.
const LABELS = {
  order_number: ['po', 'po#', 'po #', 'po number', 'po no', 'purchase order', 'order', 'order #', 'order#', 'order number', 'order no', 'order id'],
  name: ['customer contact name', 'contact name', 'ship to name', 'ship to contact', 'recipient name', 'recipient', 'attention', 'attn', 'name', 'full name'],
  company: ['customer name', 'customer', 'company', 'company name', 'business name', 'organization', 'ship to company'],
  phone: ['customer contact cell', 'customer contact phone', 'contact cell', 'contact phone', 'phone', 'phone number', 'cell', 'mobile', 'telephone', 'tel'],
  email: ['customer contact email', 'contact email', 'email', 'email address', 'e-mail'],
  full_address: ['shipping address', 'ship to address', 'ship to', 'delivery address', 'ship address'],
  street1: ['address', 'address 1', 'address line 1', 'address line one', 'street', 'street address'],
  street2: ['address 2', 'address line 2', 'address line two', 'suite', 'apt', 'unit'],
  city: ['city', 'town'],
  state: ['state', 'state/province', 'province', 'region'],
  zip: ['zip', 'zip code', 'zip/postal code', 'postal code', 'postcode'],
  country: ['country'],
};
const LABEL_TO_FIELD = new Map();
for (const [field, names] of Object.entries(LABELS)) for (const n of names) LABEL_TO_FIELD.set(n, field);
const normLabel = (s) => s.toLowerCase().replace(/\(.*?\)/g, '').replace(/[^a-z0-9#/ ]/g, ' ').replace(/\s+/g, ' ').trim();

const US_STATES = {
  alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA', colorado: 'CO', connecticut: 'CT', delaware: 'DE',
  'district of columbia': 'DC', florida: 'FL', georgia: 'GA', hawaii: 'HI', idaho: 'ID', illinois: 'IL', indiana: 'IN', iowa: 'IA',
  kansas: 'KS', kentucky: 'KY', louisiana: 'LA', maine: 'ME', maryland: 'MD', massachusetts: 'MA', michigan: 'MI', minnesota: 'MN',
  mississippi: 'MS', missouri: 'MO', montana: 'MT', nebraska: 'NE', nevada: 'NV', 'new hampshire': 'NH', 'new jersey': 'NJ',
  'new mexico': 'NM', 'new york': 'NY', 'north carolina': 'NC', 'north dakota': 'ND', ohio: 'OH', oklahoma: 'OK', oregon: 'OR',
  pennsylvania: 'PA', 'rhode island': 'RI', 'south carolina': 'SC', 'south dakota': 'SD', tennessee: 'TN', texas: 'TX', utah: 'UT',
  vermont: 'VT', virginia: 'VA', washington: 'WA', 'west virginia': 'WV', wisconsin: 'WI', wyoming: 'WY', 'puerto rico': 'PR',
};
const STATE_CODES = new Set(Object.values(US_STATES));
/** "Ga" → "GA", "Georgia" → "GA"; anything else returned unchanged. */
export function normalizeState(s) {
  const t = String(s || '').trim().replace(/\.$/, '');
  if (STATE_CODES.has(t.toUpperCase()) && t.length === 2) return t.toUpperCase();
  return US_STATES[t.toLowerCase()] || t;
}

/** Splits "street[, street2], city, state[,] ZIP[, USA]" — or returns null. */
export function splitAddress(value) {
  let v = String(value || '').trim().replace(/\s+/g, ' ').replace(/[.;]$/, '');
  let country = '';
  const c = v.match(/,?\s*(USA|U\.S\.A\.|US|United States(?: of America)?)$/i);
  if (c) { country = 'US'; v = v.slice(0, c.index).trim(); }
  const m = v.match(/^(.*),\s*([^,]+?)\s*,?\s+([A-Za-z][A-Za-z .]*?)\s*,?\s*(\d{5}(?:-\d{4})?)$/)
    || v.match(/^(.*),\s*([^,]+?)\s*,\s*([A-Za-z][A-Za-z .]*?)\s*,?\s*(\d{5}(?:-\d{4})?)$/);
  if (!m) return null;
  const state = normalizeState(m[3]);
  if (!STATE_CODES.has(state)) return null;
  const streetParts = m[1].split(',').map((x) => x.trim()).filter(Boolean);
  if (!streetParts.length) return null;
  return {
    street1: streetParts[0], street2: streetParts.slice(1).join(', '),
    city: m[2].trim(), state, zip: m[4], country,
  };
}

const IGNORE_RE = /\b(subscription|subscr\.?|monthly fee|annual plan|service plan|data plan|shipping(?! ?(?:address|to\b|contact|method|instructions))|freight|delivery fee|handling|sales tax|tax|vat|gst|subtotal|total|discount)\b/i;
const DEVICE_LABEL_RE = /device|sku|product|item|qty|quantity|hardware|model/i;

/** For spreadsheets: which order field a column/row heading names, if any. */
export function fieldForLabel(text) { return LABEL_TO_FIELD.get(normLabel(String(text || ''))) || null; }
export const isDeviceHeading = (text) => DEVICE_LABEL_RE.test(String(text || '')) && !/qty|quantity/i.test(String(text || ''));
export const isQtyHeading = (text) => /^\s*(qty|quantity|units?|count|#\s*of\s*units)\b/i.test(String(text || ''));

function findQuantity(value) {
  const v = String(value);
  return v.match(/\((\d{1,4})\)/)?.[1]                    // "(2)"
    || v.match(/(?:qty|quantity)\s*[:#=]?\s*(\d{1,4})/i)?.[1] // "Qty: 2"
    || v.match(/(\d{1,4})\s*[x×]\s/i)?.[1]                 // "2 x BeMini"
    || v.match(/[x×]\s*(\d{1,4})\b/i)?.[1]                 // "BeMini x2"
    || v.match(/^\s*(\d{1,4})\s+\D/)?.[1]                  // "2 BeMini"
    || null;
}

function findDevice(text, devices) {
  const lower = String(text).toLowerCase();
  let best = null;
  for (const d of devices) {
    for (const n of [d.code, ...(d.aliases || [])]) {
      const nl = n.toLowerCase();
      const i = lower.indexOf(nl);
      if (i === -1) continue;
      const before = lower[i - 1];
      if (before && /[a-z0-9]/.test(before)) continue; // part of a longer word
      if (!best || nl.length > best.len) best = { device: d.code, len: nl.length };
    }
  }
  return best?.device || null;
}

export function parseLabeled(text, devices) {
  const recipient = {};
  let order_number = '';
  const items = [];
  const ignored = [];
  const notes = [];
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    // "PO# - ABC123" / "PO: ABC123"
    const po = line.match(/^(?:P\.?O\.?\s*(?:#|number|no\.?)?|order\s*(?:#|number|no\.?))\s*[-:]\s*(\S.*)$/i);
    if (po) { if (!order_number) order_number = po[1].trim(); continue; }

    const m = line.match(/^([^:]{1,70}?)\s*:\s*(.+)$/);
    const label = m ? normLabel(m[1]) : '';
    const value = m ? m[2].trim() : line;
    const field = m ? LABEL_TO_FIELD.get(label) : undefined;

    if (field) {
      if (field === 'order_number') { if (!order_number) order_number = value; continue; }
      if (field === 'full_address') {
        const parts = splitAddress(value);
        if (parts) { for (const [k, v] of Object.entries(parts)) if (v && !recipient[k]) recipient[k] = v; }
        else { if (!recipient.street1) recipient.street1 = value; notes.push(`Could not split the address “${value}” — check street, city, state and ZIP.`); }
        continue;
      }
      if (field === 'state') { if (!recipient.state) recipient.state = normalizeState(value); continue; }
      // "Honolulu Board of Water Supply - Attn: Brian Medeiros" → company + contact (both written out, nothing guessed).
      if (field === 'name') {
        const attn = value.match(/^(.+?)\s*(?:[-–—,/|]\s*)?\b(?:attn|attention|c\/o)\b[:.]?\s*(.+)$/i);
        if (attn && attn[1].trim() && attn[2].trim()) {
          if (!recipient.company) recipient.company = attn[1].trim();
          if (!recipient.name) recipient.name = attn[2].trim();
          continue;
        }
      }
      if (field === 'email') { const e = value.match(/[^\s<>()]+@[^\s<>()]+\.[a-z]{2,}/i); if (!recipient.email && e) recipient.email = e[0]; continue; }
      if (!recipient[field]) recipient[field] = value;
      continue;
    }

    // Device lines: labeled ("Device Type/ SKU / Qty: BeMini (2)") or free ("3 x BeSol+").
    const scope = m && DEVICE_LABEL_RE.test(label) ? value : line;
    const device = findDevice(scope, devices);
    if (device && !(m && !DEVICE_LABEL_RE.test(label) && label.length > 25)) {
      if (IGNORE_RE.test(line) && !m) { ignored.push(line); continue; }
      const qty = findQuantity(scope);
      items.push({ product_text: line, device, quantity: qty ? Number(qty) : null });
      continue;
    }
    if (IGNORE_RE.test(line)) ignored.push(line);
  }
  return { order_number, recipient, items, ignored_lines: ignored, notes };
}

// ---------- 2. Claude extraction ----------
const SYSTEM = `You extract shipping information from BeWhere customer orders for a shipping clerk.

Inputs may be pasted text, screenshots, photos of paperwork, or PDFs, and one order may be spread across several of them.

Rules:
- Extract the SHIP-TO recipient (not the billing contact unless it is the only address, and never BeWhere's own address in Douglassville or Conshohocken, PA).
- Prefer clearly labeled BeWhere order fields (e.g. "Ship To", "Address", "City", "State", "Zip", "Order #", product/quantity tables).
- NEVER guess, infer, autocomplete or "fix" address information. If a field is not visibly present, return an empty string and list the field in missing_fields. Do not derive a ZIP from a city, a state from a ZIP, or a street from a business name.
- Copy values exactly as written (you may trim whitespace and expand nothing).
- Country: use a 2-letter ISO code only if the country is written or the address is unmistakably a US address with a US state and ZIP; otherwise leave it empty and list it as missing.
- Products: list every physical device line. Map each to one of the device codes: BeMini, BeSol+, BeTen, BeBat. "B4 BeSol+" maps to BeSol+, "B4 BeTen+" and "BeTen+" map to BeTen. Use UNKNOWN if it is not clearly one of these. quantity is the number of units; use 0 if it is not shown.
- Ignore subscription fees, service/data plans, shipping charges, taxes, discounts and totals; list those lines in ignored_lines.
- "BeSol+ First Net Bundle", "BeSol+ FirstNet" and "BeSol+ Asset Tracker" are BeSol+ devices. "BEWSUPP New Account" is an account/support fee, not a device: ignore it.
- A contact written as "<organization> - Attn: <person>" means company = the organization and name = the person.
- AT&T Fleet Management (AFM) order sheets: the ship-to is the "Shipping Address" block (Ship to Name, Address 1, City, State, Zip), the company is "Company/Customer Name", and devices are the "Asset Device" rows with their QTY. Ignore FAN/BAN numbers, AT&T contacts, service plans and data plans.
- Put anything the clerk should double-check (illegible text, conflicting addresses, multiple ship-to addresses) in warnings.`;

function buildSchema(codes) {
  const str = z.string();
  return z.object({
    order_number: str,
    recipient: z.object(Object.fromEntries(ADDRESS_FIELDS.map((f) => [f, str]))),
    items: z.array(z.object({
      product_text: str,
      device: z.enum([...codes, 'UNKNOWN']),
      quantity: z.number().int(),
    })),
    ignored_lines: z.array(str),
    missing_fields: z.array(str),
    warnings: z.array(str),
  });
}

export function aiAvailable() { return !!process.env.ANTHROPIC_API_KEY; }

/**
 * @param text   pasted order text
 * @param files  [{ mimetype, buffer, originalname }]
 */
export async function extractWithAI(text, files, devices) {
  const client = new Anthropic();
  const content = [];
  for (const f of files) {
    const data = f.buffer.toString('base64');
    if (f.mimetype === 'application/pdf') {
      content.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data }, title: f.originalname });
    } else if (['image/jpeg', 'image/png', 'image/gif', 'image/webp'].includes(f.mimetype)) {
      content.push({ type: 'image', source: { type: 'base64', media_type: f.mimetype, data } });
    }
  }
  content.push({
    type: 'text',
    text: text?.trim()
      ? `Pasted order text:\n<order_text>\n${text}\n</order_text>\n\nExtract the order from the text and any attached files.`
      : 'Extract the order from the attached files.',
  });

  let response;
  try {
    response = await client.beta.messages.parse({
    model: process.env.ANTHROPIC_MODEL || 'claude-opus-5-5',
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'medium', format: betaZodOutputFormat(buildSchema(devices.map((d) => d.code))) },
    system: SYSTEM,
    messages: [{ role: 'user', content }],
    });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) {
      throw new Error('AI reading is off: the ANTHROPIC_API_KEY on the server was rejected. Create a key at console.anthropic.com → API Keys (it starts with sk-ant-api) and replace it in Render → Environment.');
    }
    if (e instanceof Anthropic.RateLimitError) throw new Error('AI reading is busy right now. Try again in a minute.');
    if (e instanceof Anthropic.BadRequestError && /credit|billing/i.test(e.message)) {
      throw new Error('AI reading is off: the Anthropic account has no credit. Add credit at console.anthropic.com → Billing.');
    }
    if (e instanceof Anthropic.APIConnectionError) throw new Error('Could not reach the AI service. Try again.');
    throw new Error(`AI reading failed (${e.status || 'error'}). The fields below come from the text only.`);
  }
  if (response.stop_reason === 'refusal') throw new Error('The AI declined to read this order. Enter it manually.');
  if (!response.parsed_output) throw new Error('The AI response could not be read. Enter the order manually.');
  return response.parsed_output;
}

// ---------- merge + safety checks ----------
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Combines local + AI results and adds checks:
 *  - required fields that are empty → missing
 *  - for text-only input, any AI value that does not appear in the pasted
 *    text → flagged as "unverified" so the clerk confirms it.
 */
export function finalize({ local, ai, text, hadFiles, devices }) {
  const recipient = {};
  const unverified = [];
  let autoCountry = false;
  for (const f of ADDRESS_FIELDS) {
    const lv = local?.recipient?.[f] || '';
    const av = ai?.recipient?.[f] || '';
    recipient[f] = lv || av || '';
    if (!lv && av && !hadFiles && text && !norm(text).includes(norm(av))) unverified.push(f);
  }
  if (!recipient.country && /^\d{5}(-\d{4})?$/.test(recipient.zip) && /^[A-Z]{2}$/i.test(recipient.state)) {
    // Explicit, rule-based: US state code + 5-digit ZIP. Flagged so it's visible.
    recipient.country = 'US';
    autoCountry = true;
  }

  // Items: AI list if present (it sees images); otherwise local.
  const src = ai?.items?.length ? ai.items : (local?.items || []);
  const items = src.map((it) => {
    const d = it.device && it.device !== 'UNKNOWN' ? resolveDevice(it.device, devices) : resolveDevice(it.product_text, devices);
    return {
      product_text: it.product_text || '',
      device: d ? d.code : null,
      quantity: it.quantity > 0 ? it.quantity : null,
    };
  });

  const missing = new Set(REQUIRED_ADDRESS_FIELDS.filter((f) => !recipient[f]));
  for (const m of ai?.missing_fields || []) if (ADDRESS_FIELDS.includes(m) && !recipient[m]) missing.add(m);
  const warnings = [...(local?.notes || []), ...(ai?.warnings || [])];
  if (autoCountry) warnings.push('Country was not written; set to US because a US state code and 5-digit ZIP were given — confirm.');
  if (unverified.length) warnings.push(`Not found word-for-word in the pasted text — confirm: ${unverified.join(', ')}`);
  if (items.some((i) => !i.device)) warnings.push('Some products were not recognized as a BeWhere device.');
  if (items.some((i) => !i.quantity)) warnings.push('Some quantities are missing.');
  if (!items.length) warnings.push('No devices found — add them manually.');

  return {
    order_number: local?.order_number || ai?.order_number || '',
    recipient,
    items,
    missing_fields: [...missing],
    unverified_fields: unverified,
    ignored_lines: [...new Set([...(local?.ignored_lines || []), ...(ai?.ignored_lines || [])])],
    warnings,
    used_ai: !!ai,
  };
}
