// Customs for shipments that cross a border (e.g. devices sent to BeWhere in
// Canada). UPS/FedEx need a customs declaration attached to the shipment before
// rating; Shippo builds the commercial invoice from it.
//
// A customs object as the browser sends it and it is stored on the shipment:
// { contents_type, contents_explanation, non_delivery, signer, duties, aes_itn,
//   items: [{ description, tariff_number, origin_country, quantity, value, weight }] }
// value is the total for that line in USD; weight the line's total net weight in lb.

export const CONTENTS_TYPES = {
  RETURN_MERCHANDISE: 'Returned goods (repair / warranty / RMA)',
  MERCHANDISE: 'Merchandise (sold goods)',
  SAMPLE: 'Sample',
  GIFT: 'Gift',
  DOCUMENTS: 'Documents',
  OTHER: 'Other',
};
const EEI_LIMIT_USD = 2500; // per Schedule B line, US exports outside Canada

const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
const str = (v, max) => String(v ?? '').trim().slice(0, max);
const cc = (a) => String(a?.country || 'US').trim().toUpperCase() || 'US';

/** Where the goods really go from/to: on a return label the customer ships to us. */
export function legs(from, to, isReturn) {
  return isReturn ? { origin: to, dest: from } : { origin: from, dest: to };
}
export function needsCustoms(from, to) {
  return cc(from) !== cc(to);
}

/**
 * Checks what the browser sent. Throws a plain message naming what is missing:
 * nothing about customs is ever guessed.
 */
export function cleanCustoms(raw, { from, to, isReturn = false }) {
  if (!needsCustoms(from, to)) return null;
  const { origin, dest } = legs(from, to, isReturn);
  const where = `${cc(origin)} → ${cc(dest)}`;
  if (!raw || typeof raw !== 'object') throw bad(`This shipment crosses a border (${where}). Fill in the Customs section before comparing rates.`);
  const type = Object.hasOwn(CONTENTS_TYPES, raw.contents_type) ? raw.contents_type : null;
  if (!type) throw bad('Customs: choose what is in the box (contents type).');
  const explanation = str(raw.contents_explanation, 200);
  if (type === 'OTHER' && !explanation) throw bad('Customs: explain the contents when the type is “Other”.');
  const signer = str(raw.signer, 80);
  if (!signer) throw bad('Customs: enter the name of the person certifying the declaration.');
  const items = (Array.isArray(raw.items) ? raw.items : []).slice(0, 50).map((i, n) => {
    const line = `Customs line ${n + 1}`;
    const o = {
      description: str(i.description, 100),
      tariff_number: str(i.tariff_number, 20).replace(/[^\d.]/g, ''),
      origin_country: str(i.origin_country, 2).toUpperCase(),
      quantity: Math.floor(Number(i.quantity)),
      value: Math.round(Number(i.value) * 100) / 100,
      weight: Math.round(Number(i.weight) * 1000) / 1000,
    };
    if (!o.description) throw bad(`${line}: enter a description (what the item is, e.g. “GPS tracking device”).`);
    if (!/^[A-Z]{2}$/.test(o.origin_country)) throw bad(`${line}: enter the country where the item was made (2 letters, e.g. CN, CA, US).`);
    if (!(o.quantity > 0)) throw bad(`${line}: quantity must be at least 1.`);
    if (!(o.value > 0)) throw bad(`${line}: enter the value in USD (total for this line). Customs needs a value even for returns.`);
    if (!(o.weight > 0)) throw bad(`${line}: enter the net weight in lb (total for this line).`);
    if (o.tariff_number && !/^\d{4}(\.?\d{2}){0,3}$/.test(o.tariff_number)) throw bad(`${line}: the HS / tariff code should be 6–10 digits, like 8526.91.`);
    return o;
  });
  if (!items.length) throw bad('Customs: add at least one line describing what is in the box.');

  const aesItn = str(raw.aes_itn, 20).toUpperCase();
  // US exports: an EEI filing (AES) is needed above $2,500 per line, except to Canada.
  if (cc(origin) === 'US' && cc(dest) !== 'CA' && items.some((i) => i.value > EEI_LIMIT_USD) && !/^X\d{14}$/.test(aesItn)) {
    throw bad(`Customs: a line is worth more than $${EEI_LIMIT_USD}, so US export rules need an AES filing. File it (AESDirect) and enter the ITN (X + 14 digits), or split the value.`);
  }
  return {
    contents_type: type,
    contents_explanation: explanation,
    non_delivery: raw.non_delivery === 'ABANDON' ? 'ABANDON' : 'RETURN',
    signer,
    duties: raw.duties === 'sender' ? 'sender' : 'recipient',
    aes_itn: aesItn,
    items,
  };
}

/** Customs warnings that don't block (shown with the rates). */
export function customsWarnings(c, { from, to, isReturn } = {}) {
  if (!c) return [];
  const w = [];
  const { origin } = legs(from, to, isReturn);
  const total = c.items.reduce((t, i) => t + i.value, 0);
  if (cc(origin) === 'CA' && total > 1400) w.push(`Customs: goods leaving Canada worth over CAD 2,000 (about USD ${total.toFixed(0)} declared) may need a B13A export declaration. Check with the carrier.`);
  const noHs = c.items.filter((i) => !i.tariff_number).length;
  if (noHs) w.push(`Customs: ${noHs} line(s) have no HS / tariff code. UPS/FedEx accept it, but Canadian customs may hold the box. Add it in Settings → Devices.`);
  return w;
}

/** Shippo request bodies: one per customs item, then the declaration that lists them. */
export function shippoCustoms(c, { from, to, isReturn }) {
  const { origin, dest } = legs(from, to, isReturn);
  const items = c.items.map((i) => ({
    description: i.description,
    quantity: i.quantity,
    net_weight: String(i.weight),
    mass_unit: 'lb',
    value_amount: i.value.toFixed(2),
    value_currency: 'USD',
    origin_country: i.origin_country,
    ...(i.tariff_number ? { tariff_number: i.tariff_number } : {}),
  }));
  const declaration = {
    certify: true,
    certify_signer: c.signer,
    contents_type: c.contents_type,
    ...(c.contents_type === 'OTHER' ? { contents_explanation: c.contents_explanation } : {}),
    non_delivery_option: c.non_delivery,
    commercial_invoice: true,
    ...(c.duties === 'sender' ? { incoterm: 'DDP' } : {}),
  };
  if (cc(origin) === 'US') {
    // US export exemption codes: Canada has its own (15 CFR 30.36); elsewhere
    // under $2,500 per line is 30.37(a); above that the AES ITN is required.
    if (c.aes_itn) Object.assign(declaration, { eel_pfc: 'AES_ITN', aes_itn: c.aes_itn });
    else declaration.eel_pfc = cc(dest) === 'CA' ? 'NOEEI_30_36' : 'NOEEI_30_37_a';
  }
  if (cc(origin) === 'CA') declaration.b13a_filing_option = 'NOT_REQUIRED';
  return { items, declaration };
}
