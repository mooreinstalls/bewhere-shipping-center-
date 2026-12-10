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

const IGNORE_RE = /\b(subscription|subscr\.?|monthly|annual plan|service plan|data plan|shipping|freight|delivery fee|handling|tax|vat|gst|subtotal|total|discount)\b/i;

// ---------- 1. local labeled-field parser ----------
const LABELS = {
  order_number: ['order number', 'order #', 'order no', 'order id', 'order', 'po number', 'po #', 'po'],
  name: ['ship to name', 'recipient name', 'recipient', 'contact name', 'attention', 'attn', 'name', 'ship to', 'customer name', 'full name'],
  company: ['company name', 'company', 'business name', 'organization'],
  street1: ['address line 1', 'address 1', 'street address', 'shipping address', 'street', 'address'],
  street2: ['address line 2', 'address 2', 'suite', 'apt', 'unit'],
  city: ['city', 'town'],
  state: ['state/province', 'state', 'province', 'region'],
  zip: ['zip code', 'zip/postal code', 'postal code', 'postcode', 'zip'],
  country: ['country'],
  phone: ['phone number', 'telephone', 'phone', 'mobile', 'tel'],
  email: ['email address', 'e-mail', 'email'],
};

export function parseLabeled(text, devices) {
  const recipient = {};
  let order_number = '';
  const items = [];
  const ignored = [];
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const m = line.match(/^([A-Za-z][A-Za-z0-9 #/.\-]{0,40}?)\s*[:\t]\s*(.+)$/);
    if (m) {
      const label = m[1].toLowerCase().replace(/\s+/g, ' ').trim();
      const value = m[2].trim();
      let matched = false;
      for (const [field, names] of Object.entries(LABELS)) {
        if (names.includes(label)) {
          if (field === 'order_number') { if (!order_number) order_number = value; } else if (!recipient[field]) recipient[field] = value;
          matched = true;
          break;
        }
      }
      if (matched) continue;
    }
    if (IGNORE_RE.test(line)) { ignored.push(line); continue; }
    // Device lines: "3 x BeSol+", "BeSol+ x3", "B4 BeTen+ ... Qty: 2", "BeMini (5)"
    for (const d of devices) {
      const names = [d.code, ...(d.aliases || [])].sort((a, b) => b.length - a.length);
      const hit = names.find((n) => line.toLowerCase().includes(n.toLowerCase()));
      if (!hit) continue;
      const qty = line.match(/(?:qty|quantity)\s*[:#]?\s*(\d+)/i)?.[1]
        || line.match(/(\d+)\s*[x×]\s*/i)?.[1]
        || line.match(/[x×]\s*(\d+)/i)?.[1]
        || line.match(/\((\d+)\)/)?.[1];
      items.push({ product_text: line, device: d.code, quantity: qty ? Number(qty) : null });
      break;
    }
  }
  return { order_number, recipient, items, ignored_lines: ignored };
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

  const response = await client.beta.messages.parse({
    model: process.env.ANTHROPIC_MODEL || 'claude-opus-5-5',
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'medium', format: betaZodOutputFormat(buildSchema(devices.map((d) => d.code))) },
    system: SYSTEM,
    messages: [{ role: 'user', content }],
  });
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
  const warnings = [...(ai?.warnings || [])];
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
