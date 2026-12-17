// Delivery-date helpers shared by the server and the browser.
// Counts business days the way UPS and FedEx do: no Saturdays, Sundays or the
// carriers' US holidays (New Year's, Memorial Day, July 4, Labor Day,
// Thanksgiving, Christmas). Carrier "estimated days" are estimates, so these
// dates are too.

const pad = (n) => String(n).padStart(2, '0');
const key = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function nthWeekday(year, month, weekday, n) { // n = -1 for the last one
  if (n > 0) {
    const d = new Date(year, month, 1);
    d.setDate(1 + ((weekday - d.getDay() + 7) % 7) + (n - 1) * 7);
    return d;
  }
  const d = new Date(year, month + 1, 0);
  d.setDate(d.getDate() - ((d.getDay() - weekday + 7) % 7));
  return d;
}
function observed(d) { // Saturday → Friday, Sunday → Monday
  const o = new Date(d);
  if (o.getDay() === 6) o.setDate(o.getDate() - 1);
  if (o.getDay() === 0) o.setDate(o.getDate() + 1);
  return o;
}
const holidayCache = new Map();
function holidays(year) {
  if (!holidayCache.has(year)) {
    holidayCache.set(year, new Set([
      observed(new Date(year, 0, 1)),
      nthWeekday(year, 4, 1, -1), // Memorial Day
      observed(new Date(year, 6, 4)),
      nthWeekday(year, 8, 1, 1), // Labor Day
      nthWeekday(year, 10, 4, 4), // Thanksgiving
      observed(new Date(year, 11, 25)),
    ].map(key)));
  }
  return holidayCache.get(year);
}
export function isBusinessDay(d) {
  const day = d.getDay();
  return day !== 0 && day !== 6 && !holidays(d.getFullYear()).has(key(d));
}

/** The day a package handed over on `from` (default: now) should arrive. */
export function arrivalDate(businessDays, from = Date.now()) {
  if (businessDays == null || !Number.isFinite(Number(businessDays))) return null;
  const d = new Date(from);
  d.setHours(12, 0, 0, 0);
  while (!isBusinessDay(d)) d.setDate(d.getDate() + 1); // first pickup day
  let left = Math.max(0, Math.round(Number(businessDays)));
  while (left > 0) {
    d.setDate(d.getDate() + 1);
    if (isBusinessDay(d)) left--;
  }
  return d;
}

/** End of that calendar day, as a timestamp: "late" means after this. */
export function endOfDay(t) {
  const d = new Date(t);
  d.setHours(23, 59, 59, 999);
  return d.getTime();
}

export const fmtDay = (d) => (d ? new Date(d).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) : '');

/**
 * Where a bought label stands against its schedule:
 * delivered | delayed | problem | on_schedule | waiting (label made, carrier hasn't scanned it yet)
 * | unknown (no date to compare).
 * The due date counts from the carrier's first scan, not from when the label was made,
 * so a label made today and shipped tomorrow isn't "delayed". A delay cleared by hand
 * (delay_cleared_at) counts as on schedule.
 */
export function deliveryState(s, now = Date.now()) {
  if (s.status !== 'purchased') return null;
  const st = String(s.tracking_status || '').toUpperCase();
  const days = s.selected_rate?.estimated_days;
  const expected = (s.shipped_at && days != null ? arrivalDate(days, s.shipped_at)?.getTime() : null)
    || s.selected_rate?.expected_delivery || null;
  const eta = s.tracking_eta || null;
  const scanned = !!s.shipped_at || !['', 'PRE_TRANSIT', 'UNKNOWN'].includes(st);
  if (!scanned) return { state: 'waiting', expected: null, eta };
  if (st === 'DELIVERED') {
    const at = s.delivered_at || s.tracking_updated_at;
    return { state: 'delivered', expected, eta, late: !!(expected && at && at > endOfDay(expected)) };
  }
  if (st === 'RETURNED' || st === 'FAILURE') return { state: 'problem', expected, eta };
  if (!expected) return { state: 'unknown', expected, eta };
  const due = endOfDay(expected);
  if (now > due || (eta && eta > due)) {
    return s.delay_cleared_at ? { state: 'on_schedule', expected, eta, cleared: true } : { state: 'delayed', expected, eta };
  }
  return { state: 'on_schedule', expected, eta };
}
