let backendUrl = null;

function wireHover(id, normalSrc, hoverSrc) {
  const el = document.getElementById(id);
  if (!el) return;
  el.addEventListener('mouseenter', () => { el.src = hoverSrc; });
  el.addEventListener('mouseleave', () => { el.src = normalSrc; });
}

async function ensureBackend() {
  backendUrl = await UI.backendUrl();
  for (let i = 0; i < 30; i++) {
    try {
      const r = await fetch(`${backendUrl}/health`);
      if (r.ok) return true;
    } catch (_) {}
    await new Promise((res) => setTimeout(res, 300));
  }
  return false;
}

function fill(id, text) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = text || '—';
  el.classList.toggle('empty', !text);
}

async function refreshInfo() {
  const res = await fetch(`${backendUrl}/info`);
  if (!res.ok) throw new Error(`Backend error (${res.status})`);
  const data = await res.json();

  fill('archContent', [
    `Detector: ${data.models.detector || '—'}`,
    `Recognizer: ${data.models.recognizer || '—'}`,
    `Detection Size: ${data.models.det_size || '—'}`,
    `Context ID: ${String(data.models.ctx_id ?? '—')}`
  ].join('\n'));

  const identities = Number(data.database.identities ?? 0);
  const images = Number(data.database.images ?? 0);
  fill('accuracyContent', [
    `Configured Match`,
    `Threshold: ${String(data.models.threshold ?? '—')}`,
    `Skip Frames: ${String(data.models.skip_frames ?? '—')}`
  ].join('\n'));

  fill('perfContent', [
    `Python: ${data.runtime.python || '—'}`,
    `Platform: ${data.runtime.platform || '—'}`,
    `OpenCV: ${data.versions.opencv || '—'}`,
    `NumPy: ${data.versions.numpy || '—'}`,
    `InsightFace: ${data.versions.insightface || '—'}`
  ].join('\n'));

  fill('trainContent', [
    `Database Path: ${data.database.path || '—'}`,
    '',
    `Current dataset contains ${identities} identities and ${images} imported images.`,
    'Use the Import Dataset page to expand the training gallery used by backend_V2.',
    'Recommended dataset quality: unique filenames and multiple samples per subject.'
  ].join('\n'));

  fill('capContent', [
    '* Live Multi-Face Tracking',
    '* Identity Recognition',
    '* Image & Video Analysis',
    '* Dataset Integration'
  ].join('\n'));

  return data;
}

window.addEventListener('DOMContentLoaded', async () => {
  UI.wireWindowControls();

  // ── Wire hovers ──────────────────────────────────────────────────────────
  wireHover('btn-back',    'img/Back Button ver 2 (B4).png', 'img/Back Button ver 2 (After).png');
  wireHover('btn-refresh', 'img/Refresh Button (B4).png',    'img/Refresh Button (After).png');

  // ── Navigation ───────────────────────────────────────────────────────────
  document.getElementById('btn-back').addEventListener('click', () => UI.navigate('home.html'));

  const ok = await ensureBackend();
  if (!ok) {
    fill('archContent', 'Backend offline');
    fill('accuracyContent', 'Unable to load');
    fill('perfContent', 'Unable to load');
    fill('trainContent', 'Unable to load');
    fill('capContent', 'Unable to load');
    return;
  }

  try { await refreshInfo(); } catch (e) { console.error(e); }
  document.getElementById('btn-refresh').addEventListener('click', async () => {
    try { await refreshInfo(); } catch (e) { console.error(e); }
  });
});