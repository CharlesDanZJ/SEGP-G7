const ALLOWED_REVIEW_FILE_EXTENSIONS = ['.mp4', '.avi', '.mov', '.webm', '.mkv', '.m4v'];

const API = '';
const BLANK_FEED_PLACEHOLDER = `data:image/svg+xml;utf8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720"><rect width="1280" height="720" fill="%230b1220"/><circle cx="640" cy="320" r="56" fill="%23223348"/><rect x="510" y="400" rx="18" ry="18" width="260" height="82" fill="%23223348"/><text x="640" y="610" text-anchor="middle" font-family="Arial, sans-serif" font-size="34" fill="%2391a0b8">Camera inactive</text></svg>')}`;

function updateClock() {
  document.getElementById('clockEl').textContent = new Date().toLocaleTimeString();
}
setInterval(updateClock, 1000);
updateClock();

function setProviderPill(message, isError = false) {
  const pill = document.getElementById('providerPill');
  pill.textContent = message;
  pill.style.color = isError ? '#b10d11' : '#b10d11';
}

function setEmptyState(el, message) {
  el.innerHTML = `<div class="empty">${message}</div>`;
}


function getErrorMessage(data, fallback = 'Request failed.') {
  if (!data) return fallback;
  if (typeof data === 'string') return data;
  if (typeof data.detail === 'string') return data.detail;
  if (Array.isArray(data.detail)) {
    return data.detail.map((item) => {
      if (typeof item === 'string') return item;
      const field = Array.isArray(item.loc) ? item.loc.join(' -> ') : 'field';
      return `${field}: ${item.msg || 'Invalid value'}`;
    }).join('\n');
  }
  if (data.detail && typeof data.detail === 'object') {
    return JSON.stringify(data.detail);
  }
  if (data.message) return data.message;
  return fallback;
}


document.querySelectorAll('.header-nav-btn').forEach((el) => {
  el.addEventListener('click', () => {
    document.querySelectorAll('.header-nav-btn').forEach((n) => n.classList.remove('active'));
    document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
    el.classList.add('active');
    document.getElementById('view-' + el.dataset.view).classList.add('active');
    if (el.dataset.view === 'people') loadPeople();
  });
});

async function initDashboardMeta() {
  try {
    const res = await fetch(`${API}/health`);
    const data = await res.json();
    setProviderPill(`${data.backend} ready`);
  } catch {
    setProviderPill('Backend unavailable', true);
  }
}

async function initCameras() {
  const grid = document.getElementById('camGrid');
  try {
    const res = await fetch(`${API}/cameras`);
    const cameras = await res.json();
    if (!Array.isArray(cameras) || cameras.length === 0) {
      setEmptyState(grid, 'No cameras configured in config.json.');
      return;
    }
    grid.innerHTML = cameras.map((cam) => `
      <article class="cam-card" data-camera-id="${cam.id}">
        <div class="cam-header">
          <button class="cam-maximize-btn" data-camera-id="${cam.id}" data-camera-name="${cam.name}" title="Maximize">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="5,1 1,1 1,5"/><polyline points="11,1 15,1 15,5"/>
              <polyline points="1,11 1,15 5,15"/><polyline points="15,11 15,15 11,15"/>
            </svg>
          </button>
          <span class="cam-name">${cam.name}</span>
          <span class="cam-status state-idle" id="camStatus-${cam.id}"><span class="dot"></span><span class="status-label">Stopped</span></span>
        </div>
        <img class="cam-feed feed-inactive" id="camFeed-${cam.id}" data-stream-url="${API}/stream/${cam.id}" src="${BLANK_FEED_PLACEHOLDER}" alt="${cam.name}" />
      </article>`).join('');
  } catch {
    setEmptyState(grid, 'Unable to load camera configuration.');
  }
}

function getCameraStateLabel(state) {
  switch (state) {
    case 'running': return 'Live';
    case 'starting': return 'Starting';
    case 'connecting': return 'Connecting';
    case 'reconnecting': return 'Reconnecting';
    case 'failed': return 'Failed';
    default: return 'Stopped';
  }
}

function updateCameraWorkersSummary(data) {
  const btn = document.getElementById('startCamerasBtn');
  const statusEl = document.getElementById('cameraWorkersStatus');
  if (!data || !statusEl || !btn) return;

  const workersStarted = !!data.workers_started;
  const total = Number.isFinite(data.total) ? data.total : 0;
  const active = Number.isFinite(data.active) ? data.active : 0;
  const failed = Number.isFinite(data.failed) ? data.failed : 0;
  const runningThreads = Number.isFinite(data.running_threads) ? data.running_threads : 0;

  btn.disabled = false;

  if (!workersStarted && runningThreads === 0) {
    btn.textContent = 'Start Camera(s)';
    btn.dataset.action = 'start';
    btn.classList.remove('is-running');
    statusEl.textContent = 'Camera(s) stopped';
    statusEl.className = 'cam-workers-badge';
    return;
  }

  btn.textContent = 'Stop Camera(s)';
  btn.dataset.action = 'stop';
  btn.classList.add('is-running');

  let message = `${active}/${total} camera(s) active`;
  let className = 'cam-workers-badge is-ok';
  if (failed > 0) {
    message += ` · ${failed} failed`;
    className = 'cam-workers-badge is-warn';
  } else if (active === 0) {
    message = 'Connecting...';
    className = 'cam-workers-badge is-pending';
  }

  statusEl.textContent = message;
  statusEl.className = className;
}

function applyCameraStatuses(data) {
  if (!data || !Array.isArray(data.cameras)) return;
  updateCameraWorkersSummary(data);

  data.cameras.forEach((cam) => {
    const statusEl = document.getElementById(`camStatus-${cam.camera_id}`);
    const feedEl = document.getElementById(`camFeed-${cam.camera_id}`);
    if (!statusEl || !feedEl) return;

    const state = cam.state || 'idle';
    statusEl.className = `cam-status state-${state}`;
    const labelEl = statusEl.querySelector('.status-label');
    if (labelEl) labelEl.textContent = getCameraStateLabel(state);
    const isRunning = state === 'running';
    feedEl.classList.toggle('feed-inactive', !isRunning);
    const streamUrl = feedEl.dataset.streamUrl || `${API}/stream/${cam.camera_id}`;
    if (isRunning) {
      if (!feedEl.dataset.live || feedEl.src !== streamUrl) {
        feedEl.src = `${streamUrl}?t=${Date.now()}`;
        feedEl.dataset.live = '1';
      }
    } else if (feedEl.dataset.live) {
      feedEl.src = BLANK_FEED_PLACEHOLDER;
      feedEl.dataset.live = '';
    }

    // Keep maximize overlay in sync if it's currently showing this camera
    const maximizeFeed = document.getElementById('camMaximizeFeed');
    if (maximizeFeed && maximizeFeed.dataset.cameraId === String(cam.camera_id)) {
      const newSrc = isRunning ? `${streamUrl}?t=${Date.now()}` : BLANK_FEED_PLACEHOLDER;
      if (maximizeFeed.src !== newSrc) maximizeFeed.src = newSrc;
    }
  });
}

async function refreshCameraStatus() {
  try {
    const res = await fetch(`${API}/camera_status`);
    if (!res.ok) throw new Error('status');
    const data = await res.json();
    applyCameraStatuses(data);
  } catch {
    const statusEl = document.getElementById('cameraWorkersStatus');
    if (statusEl) {
      statusEl.textContent = 'Unable to read camera worker status.';
      statusEl.className = 'camera-workers-status is-warn';
    }
  }
}

const allEvents = [];
const liveEventsEl = document.getElementById('liveEvents');
const eventsTableEl = document.getElementById('eventsTable');

function renderEventsTable() {
  if (allEvents.length === 0) {
    setEmptyState(eventsTableEl, 'No recognition events yet.');
    return;
  }
  eventsTableEl.innerHTML = allEvents.map((ev) => `
    <div class="tl-item">
      <span class="tl-time">${ev.timestamp}</span>
      <span class="tl-name">${ev.name}</span>
      <span class="tag${ev.source === 'review' ? ' tag-review' : ''}">${ev.camera_name}</span>
    </div>`).join('');
}

function renderEvent(ev) {
  allEvents.unshift(ev);
  liveEventsEl.insertAdjacentHTML('afterbegin', `
    <div class="event-item">
      <div class="event-name">${ev.name}</div>
      <div class="event-meta">${ev.camera_name} • ${ev.timestamp}</div>
    </div>`);
  while (liveEventsEl.children.length > 30) {
    liveEventsEl.lastChild.remove();
  }
  renderEventsTable();
}

function initEventStream() {
  try {
    const evtSource = new EventSource(`${API}/events`);
    evtSource.onmessage = (e) => {
      try { renderEvent(JSON.parse(e.data)); } catch {}
    };
    evtSource.onerror = () => {
      if (!liveEventsEl.children.length) setEmptyState(liveEventsEl, 'Waiting for live detections...');
      if (allEvents.length === 0) renderEventsTable();
    };
  } catch {
    setEmptyState(liveEventsEl, 'Unable to subscribe to live events.');
    renderEventsTable();
  }
}

async function loadPeople() {
  const grid = document.getElementById('peopleGrid');
  try {
    const res = await fetch(`${API}/people`);
    const people = await res.json();
    if (!people.length) {
      setEmptyState(grid, 'No people in database yet.');
      return;
    }
    grid.innerHTML = people.map((name) => `
      <div class="person-card">
        <button class="person-del" data-name="${name}" title="Remove">✕</button>
        <div class="person-avatar">👤</div>
        <div class="person-name">${name}</div>
      </div>`).join('');

    grid.querySelectorAll('.person-del').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm(`Remove ${btn.dataset.name} from database?`)) return;
        await fetch(`${API}/people/${encodeURIComponent(btn.dataset.name)}`, { method: 'DELETE' });
        loadPeople();
      });
    });
  } catch {
    setEmptyState(grid, 'Unable to load people list.');
  }
}

const personFolderInput = document.getElementById('personFolderInput');
const selectedFolderNameEl = document.getElementById('selectedFolderName');

function getSelectedPersonFolderName() {
  const files = Array.from(personFolderInput.files || []);
  if (!files.length) return '';
  const rel = files[0].webkitRelativePath || files[0].name || '';
  const parts = rel.split('/').filter(Boolean);
  return parts.length ? parts[0] : '';
}

function resetPersonFolderModal() {
  personFolderInput.value = '';
  selectedFolderNameEl.textContent = 'No folder selected';
}

personFolderInput.addEventListener('change', () => {
  const folderName = getSelectedPersonFolderName();
  selectedFolderNameEl.textContent = folderName || 'No folder selected';
});

document.getElementById('addPersonBtn').addEventListener('click', () => {
  resetPersonFolderModal();
  document.getElementById('addModal').classList.add('open');
});
document.getElementById('cancelAddBtn').addEventListener('click', () => {
  document.getElementById('addModal').classList.remove('open');
  resetPersonFolderModal();
});
document.getElementById('confirmAddBtn').addEventListener('click', async () => {
  const files = Array.from(personFolderInput.files || []).filter((file) => file.type.startsWith('image/') || /\.(jpe?g|png|bmp|webp)$/i.test(file.name));
  const folderName = getSelectedPersonFolderName();
  if (!folderName || !files.length) {
    alert('Please select one person folder that contains image files.');
    return;
  }

  const fd = new FormData();
  fd.append('folder_name', folderName);
  files.forEach((file) => fd.append('files', file, file.name));

  const res = await fetch(`${API}/people/import_folder`, { method: 'POST', body: fd });
  const data = await res.json();
  if (!res.ok) {
    alert(getErrorMessage(data, 'Error importing folder.'));
    return;
  }

  document.getElementById('addModal').classList.remove('open');
  resetPersonFolderModal();
  alert(data.message || 'Person folder imported successfully.');
  loadPeople();
});

let reviewUploadController = null;
let reviewUploadInFlight = false;

function cancelInFlightReviewUpload() {
  if (reviewUploadInFlight && reviewUploadController) {
    try { reviewUploadController.abort(); } catch {}
  }
}

window.addEventListener('beforeunload', cancelInFlightReviewUpload);
window.addEventListener('pagehide', cancelInFlightReviewUpload);

document.getElementById('reviewFile').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;

  const lowerName = (file.name || '').toLowerCase();
  const isAllowedReviewFile = ALLOWED_REVIEW_FILE_EXTENSIONS.some((ext) => lowerName.endsWith(ext));
  if (!isAllowedReviewFile) {
    alert('Unsupported review video format. Supported formats: MP4, AVI, MOV, WEBM, MKV, M4V.');
    e.target.value = '';
    return;
  }

  // Stop any running player before starting a new job
  reviewPause();
  reviewPlayer.jobId = null;
  reviewPlayer.frameCount = 0;
  const _audioReset = reviewGetAudio();
  if (_audioReset) { _audioReset.src = ''; }

  const progressEl = document.getElementById('reviewProgress');
  const resultEl = document.getElementById('reviewResult');
  const progressFill = document.getElementById('progressFill');
  const reviewPct = document.getElementById('reviewPct');
  const statusText = document.getElementById('reviewStatusText');

  progressEl.classList.remove('hidden');
  resultEl.classList.add('hidden');
  progressFill.style.width = '0%';
  reviewPct.textContent = '';
  statusText.textContent = 'Uploading video...';

  const fd = new FormData();
  fd.append('file', file);

  reviewUploadController = new AbortController();
  reviewUploadInFlight = true;

  try {
    const uploadRes = await fetch(`${API}/review/upload`, { method: 'POST', body: fd, signal: reviewUploadController.signal });
    const uploadData = await uploadRes.json();
    if (!uploadRes.ok) {
      throw new Error(getErrorMessage(uploadData, 'Unable to upload review video.'));
    }

    statusText.textContent = 'Upload complete. Starting review...';

    const startRes = await fetch(`${API}/review/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ upload_id: uploadData.upload_id })
    });
    const startData = await startRes.json();
    if (!startRes.ok) {
      throw new Error(getErrorMessage(startData, 'Unable to start review job.'));
    }

    const jobId = startData.job_id;
    reviewUploadInFlight = false;
    reviewUploadController = null;

    const poll = setInterval(async () => {
      const r = await fetch(`${API}/review/${jobId}`);
      const d = await r.json();
      const pct = d.total > 0 ? Math.round((d.progress / d.total) * 100) : 0;
      progressFill.style.width = pct + '%';
      reviewPct.textContent = pct + '%';
      statusText.textContent = d.status === 'done'
        ? 'Complete'
        : `Processing frame ${d.progress} / ${d.total}`;

      if (d.status === 'done') {
        clearInterval(poll);
        showReviewResult(jobId, d.events, d.fps, d.skip, d.frame_count);
      }
    }, 500);
  } catch (err) {
    reviewUploadInFlight = false;
    reviewUploadController = null;
    progressFill.style.width = '0%';
    if (err && err.name === 'AbortError') {
      statusText.textContent = 'Upload canceled.';
      reviewPct.textContent = '';
      return;
    }
    statusText.textContent = err.message || 'Unable to upload review video.';
    alert(err.message || 'Unable to upload review video.');
  }
});

// ── Frame-by-frame review player ──────────────────────────────────────────────
const reviewPlayer = {
  jobId: null,
  frameCount: 0,
  fps: 25,
  skip: 5,
  currentFrame: 0,
  playing: false,
  timer: null,
  intervalMs: 200,
};

function reviewFmtTime(sec) {
  sec = Math.max(0, sec);
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function reviewGetAudio() {
  return document.getElementById('reviewAudioEl');
}

function reviewFrameToTime(idx) {
  return (idx + 1) * reviewPlayer.skip / reviewPlayer.fps;
}

function reviewShowFrame(idx, syncAudio) {
  if (!reviewPlayer.jobId || reviewPlayer.frameCount === 0) return;
  idx = Math.max(0, Math.min(idx, reviewPlayer.frameCount - 1));
  reviewPlayer.currentFrame = idx;
  document.getElementById('reviewVideoEl').src =
    `${API}/review/${reviewPlayer.jobId}/frame/${idx}`;
  const seek = document.getElementById('reviewSeekBar');
  if (seek) seek.value = idx;
  const currentSec = reviewFrameToTime(idx);
  const totalSec = reviewPlayer.frameCount * reviewPlayer.skip / reviewPlayer.fps;
  const label = document.getElementById('reviewTimeLabel');
  if (label) label.textContent = `${reviewFmtTime(currentSec)} / ${reviewFmtTime(totalSec)}`;

  // Seek audio when explicitly requested (manual seek / play start)
  if (syncAudio) {
    const audio = reviewGetAudio();
    if (audio && audio.readyState >= 1) {
      audio.currentTime = currentSec;
    }
  }
}

function reviewPlay() {
  if (reviewPlayer.playing) return;
  reviewPlayer.playing = true;
  document.getElementById('reviewPlayPauseBtn').innerHTML = '&#9646;&#9646;';

  // Sync and start audio
  const audio = reviewGetAudio();
  if (audio && audio.src) {
    audio.currentTime = reviewFrameToTime(reviewPlayer.currentFrame);
    audio.play().catch(() => {}); // silently ignore autoplay policy errors
  }

  reviewPlayer.timer = setInterval(() => {
    // If audio is loaded and playing, derive frame from audio time for perfect sync
    if (audio && audio.src && !audio.paused && audio.readyState >= 2) {
      const targetFrame = Math.min(
        reviewPlayer.frameCount - 1,
        Math.max(0, Math.round(audio.currentTime * reviewPlayer.fps / reviewPlayer.skip) - 1)
      );
      if (targetFrame !== reviewPlayer.currentFrame) {
        reviewShowFrame(targetFrame, false);
      }
      return;
    }
    // Fallback: advance by one frame on each tick
    if (reviewPlayer.currentFrame >= reviewPlayer.frameCount - 1) {
      reviewPause();
      return;
    }
    reviewShowFrame(reviewPlayer.currentFrame + 1, false);
  }, reviewPlayer.intervalMs);
}

function reviewPause() {
  if (!reviewPlayer.playing) return;
  reviewPlayer.playing = false;
  document.getElementById('reviewPlayPauseBtn').innerHTML = '&#9654;';
  clearInterval(reviewPlayer.timer);
  reviewPlayer.timer = null;
  const audio = reviewGetAudio();
  if (audio) audio.pause();
}

// Stop player when audio ends naturally
document.getElementById('reviewAudioEl').addEventListener('ended', () => {
  if (reviewPlayer.playing) {
    reviewPause();
    reviewShowFrame(reviewPlayer.frameCount - 1, false);
  }
});

function reviewTogglePlayPause() {
  if (reviewPlayer.playing) {
    reviewPause();
  } else {
    if (reviewPlayer.currentFrame >= reviewPlayer.frameCount - 1) {
      reviewShowFrame(0);
    }
    reviewPlay();
  }
}

document.getElementById('reviewSeekBar').addEventListener('input', (e) => {
  reviewPause();
  reviewShowFrame(parseInt(e.target.value, 10), true); // true = sync audio position
});

document.getElementById('reviewPlayPauseBtn').addEventListener('click', reviewTogglePlayPause);

function showReviewResult(jobId, events, fps, skip, frameCount) {
  // Stop any running playback
  reviewPause();

  reviewPlayer.jobId = jobId;
  reviewPlayer.fps = fps || 25;
  reviewPlayer.skip = skip || 5;
  reviewPlayer.frameCount = frameCount || 0;
  reviewPlayer.currentFrame = 0;

  // Playback speed: real-time per annotated frame (capped at min 80ms / max 500ms)
  const realMs = Math.round((reviewPlayer.skip / reviewPlayer.fps) * 1000);
  reviewPlayer.intervalMs = Math.min(500, Math.max(80, realMs));

  const seek = document.getElementById('reviewSeekBar');
  if (seek) { seek.min = 0; seek.max = Math.max(0, frameCount - 1); seek.value = 0; }
  document.getElementById('reviewPlayPauseBtn').innerHTML = '&#9654;';

  // Load audio from the original video file
  const audio = reviewGetAudio();
  if (audio) {
    audio.src = `${API}/review/${jobId}/source`;
    audio.load();
  }

  document.getElementById('reviewResult').classList.remove('hidden');

  if (frameCount > 0) {
    reviewShowFrame(0, false);
    reviewPlay();
  }

  // Add review detections to the shared Event Log so it covers both sources
  if (events && events.length > 0) {
    const reviewLogItems = events.map((ev) => ({
      timestamp: ev.timestamp_fmt,
      name: ev.name,
      camera_name: 'Review Footage',
      source: 'review',
    }));
    allEvents.unshift(...reviewLogItems);
    renderEventsTable();
  }

  const tl = document.getElementById('reviewTimeline');
  if (!events || events.length === 0) {
    setEmptyState(tl, 'No known faces detected in this footage.');
    return;
  }
  tl.innerHTML = events.map((ev) => {
    const frameIdx = Math.max(0, Math.round(ev.timestamp_sec * reviewPlayer.fps / reviewPlayer.skip) - 1);
    return `
    <div class="tl-item seekable-event" data-frame="${frameIdx}" title="Click to jump here">
      <span class="tl-time">${ev.timestamp_fmt}</span>
      <span class="tl-name">${ev.name}</span>
      <span class="tl-score">SIMILARITY ${Math.round(ev.score * 100)}%</span>
    </div>`;
  }).join('');

  tl.querySelectorAll('.seekable-event').forEach((item) => {
    item.style.cursor = 'pointer';
    item.addEventListener('click', () => {
      const frameIdx = parseInt(item.dataset.frame, 10);
      if (!isNaN(frameIdx)) {
        reviewPause();
        reviewShowFrame(frameIdx, true); // true = sync audio position
      }
    });
  });
}

const dropzone = document.getElementById('reviewDropzone');
dropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropzone.style.borderColor = 'var(--accent)';
});
dropzone.addEventListener('dragleave', () => {
  dropzone.style.borderColor = '';
});
dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropzone.style.borderColor = '';
  const file = e.dataTransfer.files[0];
  if (file) {
    const dt = new DataTransfer();
    dt.items.add(file);
    document.getElementById('reviewFile').files = dt.files;
    document.getElementById('reviewFile').dispatchEvent(new Event('change'));
  }
});

document.getElementById('startCamerasBtn').addEventListener('click', async () => {
  const btn = document.getElementById('startCamerasBtn');
  const statusEl = document.getElementById('cameraWorkersStatus');
  const action = btn.dataset.action === 'stop' ? 'stop' : 'start';
  const endpoint = action === 'stop' ? 'stop_cameras' : 'start_cameras';
  const pendingLabel = action === 'stop' ? 'Stopping...' : 'Starting...';
  const pendingMessage = action === 'stop'
    ? 'Requesting backend to stop camera workers...'
    : 'Requesting backend to start camera workers...';
  const errorFallback = action === 'stop'
    ? 'Unable to stop camera workers.'
    : 'Unable to start camera workers.';

  btn.disabled = true;
  btn.textContent = pendingLabel;
  if (statusEl) {
    statusEl.textContent = action === 'stop' ? 'Stopping...' : 'Starting...';
    statusEl.className = 'cam-workers-badge is-pending';
  }

  try {
    const res = await fetch(`${API}/${endpoint}`, { method: 'POST' });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(getErrorMessage(data, errorFallback));
    }
    // Enable/disable face box drawing on the MJPEG streams so that the
    // dashboard shows bounding boxes around detected faces.
    if (action === 'start') {
      fetch(`${API}/reload_gallery`, { method: 'POST' }).catch(() => {});
      fetch(`${API}/recognition/enable`, { method: 'POST' }).catch(() => {});
    } else {
      fetch(`${API}/recognition/disable`, { method: 'POST' }).catch(() => {});
    }
    applyCameraStatuses(data);
    setTimeout(refreshCameraStatus, 700);
  } catch (err) {
    btn.disabled = false;
    if (btn.dataset.action === 'stop') {
      btn.textContent = 'Stop Camera(s)';
      btn.classList.add('is-running');
    } else {
      btn.textContent = 'Start Camera(s)';
      btn.classList.remove('is-running');
    }
    if (statusEl) {
      statusEl.textContent = err.message || errorFallback;
      statusEl.className = 'cam-workers-badge is-warn';
    }
    alert(err.message || errorFallback);
  }
});


// ── Camera maximize overlay ───────────────────────────────────────────────────
function openCamMaximize(camId, camName) {
  const overlay = document.getElementById('camMaximizeOverlay');
  const nameEl = document.getElementById('camMaximizeName');
  const feedEl = document.getElementById('camMaximizeFeed');
  const sourceFeed = document.getElementById(`camFeed-${camId}`);

  nameEl.textContent = camName;
  feedEl.dataset.cameraId = camId;
  feedEl.alt = camName;

  const isLive = sourceFeed && sourceFeed.dataset.live === '1';
  const streamUrl = sourceFeed
    ? sourceFeed.dataset.streamUrl || `${API}/stream/${camId}`
    : `${API}/stream/${camId}`;
  feedEl.src = isLive ? `${streamUrl}?t=${Date.now()}` : BLANK_FEED_PLACEHOLDER;

  overlay.classList.add('open');
  document.body.style.overflow = 'hidden';
}

function closeCamMaximize() {
  const overlay = document.getElementById('camMaximizeOverlay');
  const feedEl = document.getElementById('camMaximizeFeed');
  overlay.classList.remove('open');
  feedEl.src = '';
  feedEl.dataset.cameraId = '';
  document.body.style.overflow = '';
}

// Event delegation: maximize buttons inside the cam grid
document.getElementById('camGrid').addEventListener('click', (e) => {
  const btn = e.target.closest('.cam-maximize-btn');
  if (!btn) return;
  openCamMaximize(btn.dataset.cameraId, btn.dataset.cameraName);
});

document.getElementById('camMaximizeClose').addEventListener('click', closeCamMaximize);

// Click dark backdrop to close
document.getElementById('camMaximizeOverlay').addEventListener('click', (e) => {
  if (e.target === e.currentTarget) closeCamMaximize();
});

// Escape key to close
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeCamMaximize();
});

initDashboardMeta();
initCameras();
initEventStream();
renderEventsTable();
setEmptyState(liveEventsEl, 'Waiting for live detections...');
refreshCameraStatus();
setInterval(refreshCameraStatus, 3000);
