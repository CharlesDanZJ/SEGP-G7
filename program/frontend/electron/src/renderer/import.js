let backendUrl = null;
let selectedFolder = null;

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

async function importDataset(folderPath) {
  const res = await fetch(`${backendUrl}/import_dataset`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ folder_path: folderPath })
  });
  if (!res.ok) throw new Error(`Backend error (${res.status})`);
  return await res.json();
}

function nowStamp() {
  return new Date().toLocaleString([], {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit'
  });
}

function renderHistory(title, detail, dateText, ok = true, pending = false) {
  const box = document.getElementById('statusBox');
  if (!box) return;

  if (pending) {
    // In-progress state: yellow, no tick
    box.className = 'history-entry';
    box.style.borderColor = '#c9a227';
    box.style.background = '#fffbe6';
    box.innerHTML = `
      <div class="history-icon" style="background:#c9a227;"></div>
      <div class="history-main">
        <div class="history-title" style="color:#7a5f00;">${UI.esc(title)}</div>
        <div class="history-detail">${UI.esc(detail)}</div>
      </div>
      <div class="history-date">${UI.esc(dateText)}</div>
    `;
    return;
  }

  if (!ok) {
    // Error state: red with !
    box.className = 'history-entry';
    box.style.borderColor = '#c24848';
    box.style.background = '#efc1c1';
    box.innerHTML = `
      <div class="history-icon" style="background:#c24848;">!</div>
      <div class="history-main">
        <div class="history-title" style="color:#a92828;">${UI.esc(title)}</div>
        <div class="history-detail">${UI.esc(detail)}</div>
      </div>
      <div class="history-date">${UI.esc(dateText)}</div>
    `;
    return;
  }

  // Success state: green with tick
  box.removeAttribute('style');
  box.className = 'history-entry';
  box.innerHTML = `
    <div class="history-icon">✓</div>
    <div class="history-main">
      <div class="history-title">${UI.esc(title)}</div>
      <div class="history-detail">${UI.esc(detail)}</div>
    </div>
    <div class="history-date">${UI.esc(dateText)}</div>
  `;
}

window.addEventListener('DOMContentLoaded', async () => {
  UI.wireWindowControls();

  // ── Wire hovers ──────────────────────────────────────────────────────────
  wireHover('btn-browse',   'img/Browse Button (B4).png',       'img/Browse Button (After).png');
  wireHover('btn-open-loc', 'img/Open Dataset Button (B4).png',  'img/Open Dataset Button (After).png');
  wireHover('btn-back',     'img/Back Button ver 2 (B4).png',         'img/Back Button ver 2 (After).png');

  // ── Navigation ───────────────────────────────────────────────────────────
  document.getElementById('btn-back').addEventListener('click', () => UI.navigate('home.html'));

  const ok = await ensureBackend();
  if (!ok) {
    renderHistory('BACKEND OFFLINE', 'Unable to import dataset.', nowStamp(), false);
    return;
  }

  document.getElementById('btn-browse').addEventListener('click', async () => {
    const folder = await window.electronAPI.openDirectory('C:\\Users\\User\\Downloads');
    if (!folder) return;

    selectedFolder = folder;
    document.getElementById('folderPath').textContent = folder;
    renderHistory('IMPORTING', 'Processing selected dataset folder...', nowStamp(), true, true);

    try {
      const data = await importDataset(folder);
      renderHistory('LAST IMPORT', `SUCCESSFULLY IMPORTED ${data.imported_images} IMAGES`, nowStamp(), true);
    } catch (e) {
      console.error(e);
      renderHistory('IMPORT FAILED', 'Check console or dataset structure.', nowStamp(), false);
    }
  });

  document.getElementById('btn-open-loc').addEventListener('click', async () => {
    try {
      const info = await fetch(`${backendUrl}/info`).then(r => r.json());
      await window.electronAPI.openPath(info.database.path);
    } catch (e) {
      console.error(e);
    }
  });
});