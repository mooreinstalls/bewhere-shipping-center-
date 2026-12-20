// Default business data. Everything here is editable later in Settings;
// these values are only written into an empty database on first start.

export const DEFAULT_ADDRESSES = {
  // Where packages are physically picked up / dropped off, and where
  // undeliverable packages and return labels go back to.
  physical_origin: {
    name: 'BeWhere', company: 'BeWhere',
    street1: '275 Geiger Rd', street2: '',
    city: 'Douglassville', state: 'PA', zip: '19518', country: 'US',
    phone: '', email: '',
  },
  // The sender printed on outbound labels.
  printed_sender: {
    name: 'BeWhere', company: 'BeWhere',
    street1: '1958 Butler Pike', street2: 'Suite 506',
    city: 'Conshohocken', state: 'PA', zip: '19428', country: 'US',
    phone: '', email: '',
  },
};

// BeWired+ (measured Dec 2026: 6 × 4.5 × 2.25 in, 0.75 lb, logo on the big face).
// Added to existing databases once by db.js if no device has that name.
export const BEWIRED = { code: 'BeWired+', length: 6, width: 4.5, height: 2.25, weight: 0.75,
  aliases: ['BeWired', 'BeWired+', 'Be Wired', 'Be Wired+', 'B4 BeWired+', 'B4 BeWired', 'BeWired+ High Powered', 'BeWired+ FirstNet'] };

// Dimensions in inches, weight in lb. Every device box has its logo on its
// biggest face (the 3D packing view lays them flat, logo up).
export const DEFAULT_DEVICES = [
  { code: 'BeMini', length: 3.5, width: 3.5, height: 1.5, weight: 0.25, aliases: ['Be Mini', 'BeMini'] },
  { code: 'BeSol+', length: 6, width: 4.5, height: 2.5, weight: 0.8, aliases: ['BeSol', 'BeSol+', 'Be Sol+', 'B4 BeSol+', 'B4 BeSol'] },
  { code: 'BeTen', length: 6, width: 2.75, height: 1.7, weight: 0.5, aliases: ['BeTen', 'BeTen+', 'Be Ten', 'B4 BeTen+', 'B4 BeTen'] },
  { code: 'BeBat', length: 4.75, width: 4, height: 1, weight: 0.45, aliases: ['BeBat', 'Be Bat'] },
  BEWIRED,
];

// Factory cartons. weight null = TBD (the app computes an estimate and
// flags it as needing confirmation; it never silently invents a number).
export const DEFAULT_CARTONS = [
  { device: 'BeMini', quantity: 30, length: 15.5, width: 11.5, height: 5, weight: null },
  { device: 'BeSol+', quantity: 20, length: 16, width: 4, height: 18, weight: 19 },
  { device: 'BeTen', quantity: 40, length: 18, width: 12.5, height: 7, weight: 23 },
  { device: 'BeBat', quantity: 40, length: 13, width: 19, height: 6, weight: 20 },
];

export const DEFAULT_BOXES = [
  [18, 4, 4], [12, 10, 5], [10, 8, 5], [10, 8, 6], [10, 6, 4], [10, 6, 5],
  [16, 6, 6], [12, 12, 12], [15, 12, 4], [16, 10, 6], [18, 14, 4], [15, 12, 8],
].map(([length, width, height]) => ({ length, width, height }));

// Confirmed by hand. These always take priority over computed suggestions.
export const DEFAULT_RULES = [
  { device: 'BeMini', max_quantity: 7, box: [10, 6, 4], note: 'Confirmed: 7 BeMini fit in 10×6×4' },
  { device: 'BeSol+', max_quantity: 4, box: [10, 8, 5], note: 'Confirmed: 4 BeSol+ fit in 10×8×5' },
  { device: 'BeSol+', max_quantity: 15, box: [16, 10, 6], note: 'Confirmed: 15 BeSol+ fit in 16×10×6' },
  { device: 'BeSol+', max_quantity: 12, box: [16, 10, 6], note: 'Confirmed: 10 or 12 BeSol+ fit in 16×10×6' },
  { device: 'BeTen', max_quantity: 20, box: [15, 12, 4], note: 'Confirmed: 20 BeTen fit in 15×12×4' },
];

export const DEFAULT_SETTINGS = {
  // Which address prints as the sender on outbound labels.
  // 'printed_sender' = Conshohocken printed, Douglassville as return address.
  // 'physical_origin' = Douglassville for both.
  sender_mode: 'printed_sender',
  label_file_type: 'PDF_4x6', // or 'ZPLII' for direct thermal printing
  box_tare_lb: 0.3, // packaging weight added per box when not using a factory carton
  dunnage_factor: 1.25, // volume slack for mixed-device boxes
  carrier_preference: 'cheapest', // cheapest | ups | fedex
  service_fee_per_package: 3, // BeWhere's service fee added to each package's price (not charged by Shippo)
  live_purchases_enabled: false, // admin must switch on, and only after a test label succeeded
};
