// ── State ─────────────────────────────────────────────────────────────────────

// Each entry: { deviceId, label, images, stream, videoEl, canvasEl, placeholderEl, toggleBtn, isActive }
let cameraStates     = [];
let activeCamIdx     = 0;      // index into cameraStates for the recognition target
let running          = false;
let backendUrl       = null;
let tickTimer        = null;
let recognitionToken = 0;
let inFlight         = false;
let overlayAnimFrame = null;   // rAF handle used to mirror recognition canvas into overlay

// ── Face card helpers ─────────────────────────────────────────────────────────

function isKnownFace(face) {
  const name = String(face?.name || '').trim();
  return !!name && name.toUpperCase() !== 'UNKNOWN';
}

function renderFaceCards(faces) {
  const count = document.getElementById('facesTitle');
  const list  = document.getElementById('facesList');
  count.textContent = String(faces.length);
  count.style.color = faces.length > 0 ? '#ef1d23' : '#888';
  list.innerHTML = '';
  if (!faces.length) {
    list.className   = 'empty-center';
    list.textContent = 'Recognition results appear here.';
    return;
  }
  list.className = 'face-results';
  faces.forEach((f, idx) => {
    const pct   = Math.max(0, Math.min(100, Math.round((f.confidence || 0) * 100)));
    const known = isKnownFace(f);
    const div   = document.createElement('div');
    div.className = `face-item ${known ? 'face-item-known' : 'face-item-unknown'}`;
    const camTag = f._camLabel ? ` · ${UI.esc(f._camLabel)}` : '';
    div.innerHTML = `
      <div class="face-head">FACE ${String(idx + 1).padStart(2, '0')} · ${UI.esc(f.name || 'UNKNOWN')}${camTag}</div>
      <div class="conf-wrap"><div class="conf-bar" style="width:${pct}%"></div></div>
      <div class="conf-text">${pct}% SIMILARITY</div>
    `;
    list.appendChild(div);
  });
}

// ── Overlay (always drawn on the active recognition camera) ───────────────────

function drawOverlay(_faces) {
  // Face bounding boxes are already drawn directly into the MJPEG stream by the
  // backend camera worker.  Drawing them again on the canvas overlay would
  // produce doubled boxes, so this function is intentionally a no-op.
}

// ── Recognition ───────────────────────────────────────────────────────────────

async function recognizeOnce() {
  // Fetch recognition results from ALL active cameras and merge them.
  // Each result set is tagged with the camera label so the UI can show
  // which camera detected each face.
  const activeCams = cameraStates.filter(c => c.isActive);
  if (!activeCams.length) return { faces: [] };

  const allFaces = [];
  await Promise.all(activeCams.map(async (cam) => {
    try {
      const res = await fetch(`${backendUrl}/recognition/results/${cam.camId}`);
      if (!res.ok) return;
      const data = await res.json();
      for (const face of (data.faces || [])) {
        face._camLabel = cam.label;   // tag with camera name for display
        allFaces.push(face);
      }
    } catch (_) {}
  }));

  return { faces: allFaces };
}

function setRunButton(isRunning) {
  const btn = document.getElementById('btn-run');
  if (btn) btn.src = isRunning ? 'img/Run Recognition (After).png' : 'img/Run Recognition (B4).png';
}

async function ensureBackend() {
  backendUrl = await UI.backendUrl();
  for (let i = 0; i < 30; i++) {
    try {
      const r = await fetch(`${backendUrl}/health`);
      if (r.ok) return true;
    } catch (_) {}
    await new Promise(res => setTimeout(res, 300));
  }
  return false;
}

// ── Camera list from config.json (via backend) ────────────────────────────────
// Camera display uses the backend's MJPEG streams exclusively.
// Browser camera enumeration (getUserMedia / enumerateDevices) is NOT used —
// this completely eliminates ordering mismatches caused by USB camera plug-in/out,
// and fixes "extra cameras showing the wrong feed" when source index exceeds the
// number of browser-visible devices.

async function getCamerasFromConfig() {
  try {
    const url = await UI.backendUrl();
    const res = await fetch(`${url}/cameras`);
    if (res.ok) {
      const cams = await res.json();
      if (cams.length > 0) return cams;
    }
  } catch (_) {}
  // Fallback: backend not yet reachable.
  return [{ id: 0, name: 'CAM 1', source: 0 }];
}

// ── Icon set per camera slot ──────────────────────────────────────────────────
// CAM 1 uses the primary 'Camera' icon; all others use 'Camera2'.
// Hovered CAM 1 shows Camera2 to indicate it is clickable.

function toggleImages(idx) {
  const base = idx === 0 ? 'Camera' : 'Camera2';
  const alt  = idx === 0 ? 'Camera2' : 'Camera2';
  return {
    onNormal:  `img/${base} (Open).png`,
    onHover:   `img/${alt} (Open).png`,
    offNormal: `img/${base} (Closed).png`,
    offHover:  `img/${alt} (Closed).png`,
  };
}

// ── Sync camera states to the Camera Controls popup ──────────────────────────
// Called whenever a camera is started or stopped so the popup stays in sync.

function syncCameraStatesToPopup() {
  if (!window.electronAPI?.sendCamStateUpdate) return;
  const states = cameraStates.map((cam, idx) => ({
    idx,
    label:    cam.label,
    isActive: cam.isActive,
  }));
  window.electronAPI.sendCamStateUpdate(states);
}

// ── Box sizing ────────────────────────────────────────────────────────────────
// Every camera box is always the same fixed height regardless of how many
// cameras are configured. The .camera-list container scrolls vertically when
// the total height exceeds the available space, so all cameras stay the same
// size whether there is 1 or 10.

function updateCameraBoxSizes() {
  cameraStates.forEach(cam => {
    const box = cam.imgEl.closest('.camera-box');
    if (box) box.style.cssText = 'height:415px; flex-shrink:0; cursor:pointer;';
  });
}

// ── Camera full-screen overlay ────────────────────────────────────────────────

function openCameraOverlay(camState) {
  const overlay      = document.getElementById('camOverlay');
  const overlayImg   = document.getElementById('camOverlayImg');
  const overlayLabel = document.getElementById('camOverlayLabel');

  overlayLabel.textContent = camState.label;

  // Reuse the same MJPEG URL already loaded in the camera box.
  // The backend already draws face boxes into the stream, so no canvas mirroring needed.
  if (overlayImg) overlayImg.src = camState.imgEl.src;

  overlay.classList.remove('hidden');
}

function closeCameraOverlay() {
  const overlay    = document.getElementById('camOverlay');
  const overlayImg = document.getElementById('camOverlayImg');
  if (!overlay) return;
  overlay.classList.add('hidden');
  if (overlayImg) overlayImg.src = '';
}

// ── Re-label all cameras after a removal ─────────────────────────────────────

function renumberCameras() {
  cameraStates.forEach((cam, i) => {
    const newLabel  = `CAM ${i + 1}`;
    const newImages = toggleImages(i);   // recalculate correct icon for the new slot index
    cam.label  = newLabel;
    cam.images = newImages;

    // Update the in-feed tag
    const tag = cam.imgEl.closest('.camera-box')?.querySelector('.cam-tag');
    if (tag) tag.textContent = newLabel;

    // Update the toggle button label and icon
    const lbl = cam.toggleBtn.closest('.cam-toggle-col')?.querySelector('.cam-label');
    if (lbl) lbl.textContent = newLabel;
    cam.toggleBtn.alt = newLabel;
    cam.toggleBtn.src = cam.toggleBtn.dataset.state === 'on' ? newImages.onNormal : newImages.offNormal;
  });
}

// ── Wire a single toggle button ───────────────────────────────────────────────
// Uses the state object reference so clicking always targets the right index
// even after cameras are added or removed and indices shift.

function wireToggleButton(state, btn) {
  btn.addEventListener('mouseenter', () => {
    btn.src = btn.dataset.state === 'on' ? state.images.onHover : state.images.offHover;
  });
  btn.addEventListener('mouseleave', () => {
    btn.src = btn.dataset.state === 'on' ? state.images.onNormal : state.images.offNormal;
  });
  btn.addEventListener('click', async () => {
    const idx = cameraStates.indexOf(state);   // always resolves to the current index
    if (idx < 0) return;
    if (btn.dataset.state === 'on') {
      await stopCameraAt(idx);
    } else {
      await startCameraAt(idx);
    }
  });
}

// ── Append a single new camera entry (called on initial build and on hot-plug) ─

function appendCamera(cam) {
  const listEl    = document.getElementById('cameraList');
  const togglesEl = document.getElementById('cameraToggles');
  const i      = cameraStates.length;
  const label  = cam.name || `CAM ${i + 1}`;
  const images = toggleImages(i);

  // ── Camera feed box ──
  const box = document.createElement('div');
  box.className = 'camera-box';
  box.style.cssText = 'height:415px; flex-shrink:0; cursor:pointer;';

  const tag = document.createElement('div');
  tag.className   = 'cam-tag';
  tag.textContent = label;

  // MJPEG <img> — shows the backend stream for this camera's exact source index.
  // crossOrigin='anonymous' lets canvas.drawImage() work without tainting the canvas.
  const img = document.createElement('img');
  img.crossOrigin = 'anonymous';
  img.style.display = 'none';

  const canvas = document.createElement('canvas');
  canvas.className = 'overlay';

  const placeholder = document.createElement('div');
  placeholder.className   = 'camera-placeholder';
  placeholder.textContent = '⌁';

  box.append(tag, img, canvas, placeholder);
  box.addEventListener('click', () => {
    const camState = cameraStates.find(c => c.imgEl.closest('.camera-box') === box);
    if (camState && camState.isActive) openCameraOverlay(camState);
  });
  listEl.appendChild(box);

  // ── Toggle column ──
  const col = document.createElement('div');
  col.className = 'cam-toggle-col';

  const lbl = document.createElement('span');
  lbl.className   = 'cam-label';
  lbl.textContent = label;

  const btn = document.createElement('img');
  btn.className     = 'cam-toggle-img';
  btn.alt           = label;
  btn.dataset.state = 'off';
  btn.src           = images.offNormal;

  col.append(lbl, btn);
  togglesEl.appendChild(col);

  // ── State record ──
  const state = {
    camId:         cam.id,
    label,
    images,
    imgEl:         img,
    canvasEl:      canvas,
    placeholderEl: placeholder,
    toggleBtn:     btn,
    isActive:      false,
  };
  cameraStates.push(state);

  wireToggleButton(state, btn);
  return state;
}

// ── Initial full build ────────────────────────────────────────────────────────

function buildCameraUI(cameras) {
  document.getElementById('cameraList').innerHTML    = '';
  document.getElementById('cameraToggles').innerHTML = '';
  cameraStates = [];
  cameras.forEach(cam => appendCamera(cam));
  updateCameraBoxSizes();
}

// ── Per-camera start / stop ───────────────────────────────────────────────────

async function startCameraAt(idx) {
  const cam = cameraStates[idx];
  if (!cam || cam.isActive) return;

  // Ensure we have the backend URL before building the stream URL.
  if (!backendUrl) backendUrl = await UI.backendUrl();

  // Tell the backend to start its camera worker threads (safe to call repeatedly).
  try { await fetch(`${backendUrl}/start_cameras`, { method: 'POST' }); } catch (_) {}

  cam.isActive            = true;
  cam.imgEl.src           = `${backendUrl}/stream/${cam.camId}`;
  cam.imgEl.style.display = 'block';
  cam.placeholderEl.style.display = 'none';
  cam.toggleBtn.dataset.state     = 'on';
  cam.toggleBtn.src               = cam.images.onNormal;

  // If the current recognition target is not running, take over.
  const active = cameraStates[activeCamIdx];
  if (!active || !active.isActive) activeCamIdx = idx;

  syncCameraStatesToPopup();
}

async function stopCameraAt(idx) {
  const cam = cameraStates[idx];
  if (!cam) return;
  cam.isActive            = false;
  cam.imgEl.src           = '';
  cam.imgEl.style.display = 'none';
  cam.placeholderEl.style.display = 'flex';
  cam.toggleBtn.dataset.state     = 'off';
  cam.toggleBtn.src               = cam.images.offNormal;
  cam.canvasEl.getContext('2d').clearRect(0, 0, cam.canvasEl.width, cam.canvasEl.height);

  if (idx === activeCamIdx) {
    const next = cameraStates.findIndex((c, i) => i !== idx && c.isActive);
    if (next >= 0) {
      activeCamIdx = next;
    } else if (running) {
      running = false; recognitionToken++; inFlight = false;
      if (tickTimer) clearInterval(tickTimer); tickTimer = null;
      setRunButton(false); renderFaceCards([]);
    }
  }

  // When the last active camera is turned off, stop the backend workers so the
  // physical camera (and its LED) is fully released by OpenCV.
  const anyActive = cameraStates.some(c => c.isActive);
  if (!anyActive && backendUrl) {
    try { await fetch(`${backendUrl}/stop_cameras`, { method: 'POST' }); } catch (_) {}
  }

  syncCameraStatesToPopup();
}

async function stopAllCameras() {
  if (tickTimer) clearInterval(tickTimer);
  tickTimer = null; running = false; recognitionToken++; inFlight = false;
  closeCameraOverlay();
  cameraStates.forEach(cam => {
    cam.imgEl.src           = '';
    cam.imgEl.style.display = 'none';
    cam.isActive = false;
  });
  // Disable recognition drawing + stop camera workers before navigating away.
  if (backendUrl) {
    try { await fetch(`${backendUrl}/recognition/disable`, { method: 'POST' }); } catch (_) {}
    try { await fetch(`${backendUrl}/stop_cameras`, { method: 'POST' }); } catch (_) {}
  }
}

// ── Hot-plug: remove a camera that was physically disconnected ────────────────

async function removeCameraAt(idx) {
  const cam = cameraStates[idx];
  if (!cam) return;

  // Save a reference to the next active camera (if any) before mutating the array.
  const nextActiveCam = cameraStates.find((c, i) => i !== idx && c.isActive) || null;

  // Stop the feed silently.
  const camSrc = cam.imgEl.src;
  cam.isActive            = false;
  cam.imgEl.src           = '';
  cam.imgEl.style.display = 'none';

  // If this camera's stream is currently shown in the overlay, close it first.
  const overlayImg = document.getElementById('camOverlayImg');
  if (overlayImg && camSrc && overlayImg.src === camSrc) {
    closeCameraOverlay();
  }
  cam.imgEl.closest('.camera-box')?.remove();
  cam.toggleBtn.closest('.cam-toggle-col')?.remove();

  // Remove from state array.
  cameraStates.splice(idx, 1);

  // Update activeCamIdx using the saved object reference (safe after splice).
  if (nextActiveCam) {
    activeCamIdx = cameraStates.indexOf(nextActiveCam);
  } else {
    activeCamIdx = 0;
    if (running) {
      running = false; recognitionToken++; inFlight = false;
      if (tickTimer) clearInterval(tickTimer); tickTimer = null;
      setRunButton(false); renderFaceCards([]);
    }
  }

  renumberCameras();
  updateCameraBoxSizes();
}

// ── Hot-plug: react to any camera being connected or disconnected ─────────────

// ── Entry point ───────────────────────────────────────────────────────────────

window.addEventListener('DOMContentLoaded', async () => {
  UI.wireWindowControls();

  // 1. Wire navigation and buttons immediately — before any async work —
  //    so they are always clickable regardless of how long camera setup takes.

  // Overlay: clicking anywhere closes it.
  document.getElementById('camOverlay').addEventListener('click', closeCameraOverlay);

  // "All Camera Buttons" — open camera controls popup.
  const popupBtn = document.getElementById('btn-cam-popup');
  if (popupBtn) {
    popupBtn.addEventListener('click', () => {
      if (window.electronAPI?.openCameraPopup) window.electronAPI.openCameraPopup();
    });
  }

  // Listen for toggle commands forwarded from the camera popup via main.js.
  if (window.electronAPI?.onCamToggle) {
    window.electronAPI.onCamToggle(async (idx) => {
      const cam = cameraStates[idx];
      if (!cam) return;
      if (cam.isActive) {
        await stopCameraAt(idx);
      } else {
        await startCameraAt(idx);
      }
      // syncCameraStatesToPopup() is already called inside start/stopCameraAt
    });
  }

  // Popup requests the current camera states (e.g. on load).
  if (window.electronAPI?.onCamRequestStates) {
    window.electronAPI.onCamRequestStates(() => {
      syncCameraStatesToPopup();
    });
  }

  // Back button.
  const backBtn = document.getElementById('btn-back');
  backBtn.addEventListener('mouseenter', () => { backBtn.src = 'img/Back Button (After).png'; });
  backBtn.addEventListener('mouseleave', () => { backBtn.src = 'img/Back Button (B4).png'; });
  backBtn.addEventListener('click', async () => { await stopAllCameras(); UI.navigate('home.html'); });

  // Run Recognition button.
  const runBtn = document.getElementById('btn-run');
  runBtn.addEventListener('mouseenter', () => { if (!running) runBtn.src = 'img/Run Recognition (After).png'; });
  runBtn.addEventListener('mouseleave', () => { if (!running) runBtn.src = 'img/Run Recognition (B4).png'; });
  runBtn.addEventListener('click', async () => {
    if (!cameraStates.some(c => c.isActive)) return;

    if (!backendUrl) {
      const ok = await ensureBackend();
      if (!ok) { console.error('Backend not reachable.'); return; }
    }

    if (running) {
      running = false; recognitionToken++; inFlight = false;
      if (tickTimer) clearInterval(tickTimer); tickTimer = null;
      setRunButton(false); renderFaceCards([]); drawOverlay([]);
      // Tell the backend to stop drawing face boxes on the MJPEG streams.
      if (backendUrl) fetch(`${backendUrl}/recognition/disable`, { method: 'POST' }).catch(() => {});
      return;
    }

    // Fire-and-forget: reload gallery + tell backend to start drawing face boxes.
    if (backendUrl) {
      fetch(`${backendUrl}/reload_gallery`, { method: 'POST' }).catch(() => {});
      fetch(`${backendUrl}/recognition/enable`, { method: 'POST' }).catch(() => {});
    }

    running = true; recognitionToken++;
    setRunButton(true);
    if (tickTimer) clearInterval(tickTimer);

    tickTimer = setInterval(async () => {
      if (inFlight) return;
      if (!cameraStates.some(c => c.isActive)) return;

      inFlight = true;
      const myToken = recognitionToken;
      try {
        const data  = await recognizeOnce();
        if (!running || myToken !== recognitionToken) return;
        const faces = data.faces || [];
        renderFaceCards(faces); drawOverlay(faces);
      } catch (e) {
        if (!running || myToken !== recognitionToken) return;
        console.error(e);
      } finally {
        if (myToken === recognitionToken) inFlight = false;
      }
    }, 450);
  });

  // 2. Now load the admin-configured cameras from config.json (async — buttons
  //    are already live so the user can navigate away at any point).
  const devices = await getCamerasFromConfig();

  // 3. Build the camera list and toggle buttons from the config.
  buildCameraUI(devices);

  // 4. Auto-start CAM 1.
  try { await startCameraAt(0); } catch (err) { console.error('Auto-start CAM 1 failed:', err); }

  // 5. Connect to backend in the background.
  renderFaceCards([]);
  ensureBackend().then(ok => { if (!ok) console.error('Backend not reachable after retries.'); });

  window.addEventListener('beforeunload', () => stopAllCameras());
});
