// Device list tab: portal device export → "WO# - Devices.xlsx" with only the
// columns needed to assign devices to a customer account.
export function initDeviceList({ $, el, clear, msg, table, busy, api, toast }) {
  const dev = { file: null, list: null };
  const devName = () => `${$('#devWo').value.trim().replace(/[\\/:*?"<>|]/g, '')} - Devices.xlsx`;
  function renderDevList() {
    const box = clear($('#devPreview'));
    const msgs = clear($('#devMsgs'));
    const wo = $('#devWo').value.trim();
    $('#devClear').classList.toggle('hidden', !dev.file);
    $('#devDownload').disabled = !(dev.list && dev.list.rows.length && wo);
    $('#devDownload').textContent = wo ? `Download “${devName()}”` : 'Download device list';
    if (!dev.list) return;
    for (const w of dev.list.warnings) msgs.append(msg('warn', w));
    if (!wo) msgs.append(msg('info', 'Enter the work order # to download.'));
    box.append(el('p', { class: 'small muted' }, `${dev.list.rows.length} device(s) from ${dev.file.name}`),
      table(dev.list.columns, dev.list.rows.map((r) => el('tr', {}, r.map((v) => el('td', {}, v))))));
  }
  async function loadDevFile(f) {
    if (!f) return;
    dev.file = f; dev.list = null;
    const form = new FormData();
    form.append('file', f, f.name);
    try { dev.list = await api('POST', '/api/device-list', undefined, { form }); }
    catch (e) { dev.file = null; renderDevList(); $('#devMsgs').append(msg('bad', e.message)); return; }
    renderDevList();
  }
  $('#devFile').addEventListener('change', (e) => { loadDevFile(e.target.files[0]); e.target.value = ''; });
  const devDz = $('#devDrop');
  ['dragenter', 'dragover'].forEach((ev) => devDz.addEventListener(ev, (e) => { e.preventDefault(); devDz.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => devDz.addEventListener(ev, () => devDz.classList.remove('over')));
  devDz.addEventListener('drop', (e) => { e.preventDefault(); loadDevFile(e.dataTransfer.files[0]); });
  $('#devWo').addEventListener('input', renderDevList);
  $('#devClear').addEventListener('click', () => { dev.file = null; dev.list = null; renderDevList(); });
  $('#devDownload').addEventListener('click', (e) => busy(e.target, async () => {
    const form = new FormData();
    form.append('file', dev.file, dev.file.name);
    form.append('wo', $('#devWo').value.trim());
    const res = await fetch('/api/device-list?format=xlsx', { method: 'POST', body: form, credentials: 'same-origin' });
    if (!res.ok) { let m = `Download failed (${res.status})`; try { m = (await res.json()).error || m; } catch { /* not json */ } throw new Error(m); }
    const url = URL.createObjectURL(await res.blob());
    const a = el('a', { href: url, download: devName() });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
    toast(`Downloaded ${devName()}`);
  }));
}
