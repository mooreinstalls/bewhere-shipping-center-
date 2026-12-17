// RMA issue label: 4×6 in pages for the thermal printer, listing each returned
// device with its serial, result and what was found. Goes in the box (for
// example when devices are sent on to BeWhere in Canada), or one per device to
// stick on each unit.
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

const W = 288; const H = 432; const M = 16; // 4×6 in at 72 pt/in, margin
const BLACK = rgb(0, 0, 0);

// The built-in PDF fonts only cover Windows-1252: swap common Unicode
// punctuation and drop anything else rather than fail the whole label.
const CP1252_EXTRA = new Set('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ');
function safe(s) {
  return String(s ?? '')
    .replace(/[\u2192\u2794\u27a1]/g, '->').replace(/[\u2713\u2714]/g, 'OK').replace(/\u00d7/g, 'x')
    .replace(/\s+/g, ' ')
    .split('').map((c) => (c.charCodeAt(0) <= 0xff || CP1252_EXTRA.has(c) ? c : '?')).join('')
    .trim();
}

function wrap(text, font, size, width) {
  const out = [];
  for (const para of String(text).split('\n')) {
    let line = '';
    for (const word of safe(para).split(' ')) {
      const tryLine = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(tryLine, size) <= width) { line = tryLine; continue; }
      if (line) out.push(line);
      // A single word longer than the line (a long serial): break it.
      let w = word;
      while (font.widthOfTextAtSize(w, size) > width) {
        let n = w.length;
        while (n > 1 && font.widthOfTextAtSize(w.slice(0, n), size) > width) n--;
        out.push(w.slice(0, n)); w = w.slice(n);
      }
      line = w;
    }
    out.push(line);
  }
  return out;
}

const day = (ms) => (ms ? new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '');

/**
 * @param r RMA (as getRma returns it)
 * @param {{perDevice?: boolean}} opts perDevice: one label per device instead of one list
 */
export async function rmaIssueLabel(r, { perDevice = false } = {}) {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`${r.rma_number} - issue label`);
  const reg = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const cust = [r.customer?.company, r.customer?.name].filter(Boolean).join(' - ') || '-';
  const received = day(r.stage_at?.received) || r.opened_on || '';
  const items = r.items.length ? r.items : [{ serial: '', device: '', result: '', finding: '' }];

  let page; let y;
  const pages = [];
  const newPage = () => { page = pdf.addPage([W, H]); pages.push(page); y = H - M; };
  const text = (s, { font = reg, size = 9, x = M, width = W - 2 * M, gap = 2 } = {}) => {
    for (const line of wrap(s, font, size, width)) {
      if (y - size < M + 14) { newPage(); header(true); }
      y -= size;
      page.drawText(line, { x, y, size, font, color: BLACK });
      y -= gap;
    }
  };
  const rule = (t = 1) => { y -= 4; page.drawRectangle({ x: M, y, width: W - 2 * M, height: t, color: BLACK }); y -= 6; };

  function header(cont = false) {
    page.drawRectangle({ x: 0, y: H - 40, width: W, height: 40, color: BLACK });
    page.drawText(safe(r.rma_number), { x: M, y: H - 27, size: 18, font: bold, color: rgb(1, 1, 1) });
    const tag = cont ? 'continued' : 'RETURNED DEVICE ISSUES';
    page.drawText(tag, { x: W - M - bold.widthOfTextAtSize(tag, 8), y: H - 24, size: 8, font: bold, color: rgb(1, 1, 1) });
    y = H - 40 - 8;
  }

  function topFacts() {
    text(`Customer: ${cust}`, { font: bold, size: 10 });
    if (r.order_number) text(`Original order #: ${r.order_number}`);
    if (received) text(`Received: ${received}`);
    if (r.reason) text(`Customer reported: ${r.reason}`);
  }

  if (perDevice) {
    items.forEach((i, n) => {
      newPage(); header();
      topFacts();
      rule(2);
      text(`Device ${n + 1} of ${items.length}${i.device ? ` - ${i.device}` : ''}`, { font: bold, size: 11 });
      text('Serial / IMEI', { size: 8 });
      text(i.serial || '-', { font: bold, size: 20, gap: 6 });
      text('Result', { size: 8 });
      text(i.result || 'Not inspected yet', { font: bold, size: 16, gap: 6 });
      if (i.finding) { text('What was found', { size: 8 }); text(i.finding, { size: 12, gap: 3 }); }
    });
  } else {
    newPage(); header();
    topFacts();
    const counts = {};
    for (const i of items) counts[i.result || 'not inspected'] = (counts[i.result || 'not inspected'] || 0) + 1;
    text(`Devices: ${items.length} (${Object.entries(counts).map(([k, v]) => `${v} ${k.toLowerCase()}`).join(', ')})`, { font: bold });
    rule(2);
    items.forEach((i, n) => {
      if (y < M + 44) { newPage(); header(true); }
      text(`${n + 1}. ${[i.device, i.serial && `SN ${i.serial}`].filter(Boolean).join('   ') || 'Device'}`, { font: bold, size: 10 });
      text(`${i.result || 'Not inspected yet'}${i.finding ? `: ${i.finding}` : ''}`, { x: M + 12, width: W - 2 * M - 12, size: 9 });
      y -= 3;
    });
    if (r.notes) { rule(); text('Notes', { font: bold, size: 8 }); text(r.notes, { size: 9 }); }
  }

  // Footer on every page: page x of n.
  pages.forEach((p, n) => {
    const f = `${safe(r.rma_number)} - page ${n + 1} of ${pages.length}`;
    p.drawText(f, { x: W - M - reg.widthOfTextAtSize(f, 7), y: M - 6, size: 7, font: reg, color: BLACK });
  });
  return Buffer.from(await pdf.save());
}
