document.getElementById('f').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = document.getElementById('err');
  err.textContent = '';
  const p1 = document.getElementById('p1').value;
  if (p1 !== document.getElementById('p2').value) { err.textContent = 'The passwords do not match.'; return; }
  const res = await fetch('/api/setup/hash', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: p1 }) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { err.textContent = data.error || 'Something went wrong.'; return; }
  document.getElementById('hash').value = data.hash;
  document.getElementById('out').classList.remove('hidden');
  document.getElementById('p1').value = '';
  document.getElementById('p2').value = '';
});
document.getElementById('copy').addEventListener('click', async () => {
  const t = document.getElementById('hash');
  t.select();
  try { await navigator.clipboard.writeText(t.value); } catch { document.execCommand('copy'); }
  document.getElementById('copy').textContent = 'Copied';
});
