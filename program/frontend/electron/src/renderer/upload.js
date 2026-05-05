let backendUrl = null;

let mode = 'none';
let stream = null;
let tickTimer = null;
let running = false;
let recognitionToken = 0;
let inFlight = false;
let recognitionController = null;
let isScrubbingTimeline = false;
let resumePlaybackAfterScrub = false;

function wireHover(id, normalSrc, hoverSrc) {
  const btn = document.getElementById(id);
  if (!btn) return;
  btn.addEventListener('mouseenter', () => { btn.src = hoverSrc; });
  btn.addEventListener('mouseleave', () => { btn.src = normalSrc; });
}

function isKnownFace(face) {
  const name = String(face?.name || '').trim();
  return !!name && name.toUpperCase() !== 'UNKNOWN';
}

function renderFaceCards(faces) {
  const list = document.getElementById('facesList');
  list.innerHTML = '';

  if (!faces.length) {
    list.className = 'empty-center';
    list.textContent = 'Upload File to Begin Analysis';
    return;
  }

  list.className = 'face-results';
  faces.forEach((f, idx) => {
    const pct = Math.max(0, Math.min(100, Math.round((f.confidence || 0) * 100)));
    const card = document.createElement('div');
    const known = isKnownFace(f);
    card.className = `face-item ${known ? 'face-item-known' : 'face-item-unknown'}`;
    card.innerHTML = `
      <div class="face-head">FACE ${String(idx + 1).padStart(2, '0')} · ${UI.esc(f.name || 'UNKNOWN')}</div>
      <div class="conf-wrap"><div class="conf-bar" style="width:${pct}%"></div></div>
      <div class="conf-text">${pct}% SIMILARITY</div>
    `;
    list.appendChild(card);
  });
}

function drawOverlay(faces, w, h) {
  const canvas = document.getElementById('overlay');
  const ctx = canvas.getContext('2d');
  canvas.width = w;
  canvas.height = h;
  ctx.clearRect(0, 0, w, h);

  ctx.lineWidth = 3;
  ctx.font = '18px Arial';
  faces.forEach((f) => {
    const [x1, y1, x2, y2] = f.box;
    const color = isKnownFace(f) ? '#1f9d55' : '#ef1d23';
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
    ctx.fillText(`${f.name} ${Math.round((f.confidence || 0) * 100)}%`, x1, Math.max(22, y1 - 8));
  });
}


function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function syncVideoTimeline() {
  const timeline = document.getElementById('videoTimeline');
  const seek = document.getElementById('videoSeek');
  const current = document.getElementById('videoCurrentTime');
  const duration = document.getElementById('videoDuration');
  const video = document.getElementById('mediaVideo');
  if (!timeline || !seek || !current || !duration || !video) return;

  if (mode !== 'video') {
    timeline.style.display = 'none';
    seek.value = '0';
    current.textContent = '00:00';
    duration.textContent = '00:00';
    return;
  }

  timeline.style.display = 'grid';
  const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
  const cur = Number.isFinite(video.currentTime) && video.currentTime > 0 ? video.currentTime : 0;
  current.textContent = formatTime(cur);
  duration.textContent = formatTime(dur);
  seek.disabled = dur <= 0;
  seek.value = dur > 0 ? String(Math.min(1000, Math.max(0, Math.round((cur / dur) * 1000)))) : '0';
}

function wireVideoTimeline() {
  const video = document.getElementById('mediaVideo');
  const seek = document.getElementById('videoSeek');
  if (!video || !seek) return;

  ['loadedmetadata', 'durationchange', 'timeupdate', 'seeked', 'ended', 'play', 'pause'].forEach((evt) => {
    video.addEventListener(evt, syncVideoTimeline);
  });

  const applySeek = () => {
    if (mode !== 'video') return;
    const dur = Number.isFinite(video.duration) ? video.duration : 0;
    if (dur <= 0) return;
    const ratio = Number(seek.value || 0) / 1000;
    video.currentTime = dur * ratio;
    syncVideoTimeline();
  };

  const beginScrub = () => {
    if (mode !== 'video') return;
    isScrubbingTimeline = true;
    resumePlaybackAfterScrub = !video.paused && !video.ended;
    if (resumePlaybackAfterScrub) {
      video.pause();
    }
  };

  const endScrub = async () => {
    if (!isScrubbingTimeline) return;
    applySeek();
    isScrubbingTimeline = false;
    const shouldResume = resumePlaybackAfterScrub;
    resumePlaybackAfterScrub = false;
    if (shouldResume && mode === 'video') {
      try {
        await video.play();
      } catch (_) {}
    }
  };

  seek.addEventListener('pointerdown', beginScrub);
  seek.addEventListener('mousedown', beginScrub);
  seek.addEventListener('touchstart', beginScrub, { passive: true });
  seek.addEventListener('input', applySeek);
  seek.addEventListener('change', endScrub);
  seek.addEventListener('pointerup', endScrub);
  seek.addEventListener('mouseup', endScrub);
  seek.addEventListener('touchend', endScrub);
  seek.addEventListener('keydown', beginScrub);
  seek.addEventListener('keyup', endScrub);
  seek.addEventListener('blur', endScrub);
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



function canVideoElementLikelyPlay(filePath) {
  const ext = (filePath.split('.').pop() || '').toLowerCase();
  const video = document.createElement('video');
  const guesses = {
    mp4: 'video/mp4',
    m4v: 'video/mp4',
    webm: 'video/webm',
    mov: 'video/quicktime',
    avi: 'video/x-msvideo',
    mkv: 'video/x-matroska'
  };
  const mime = guesses[ext];
  if (!mime) return false;
  return video.canPlayType(mime) !== '';
}

function fileUrlFromPath(filePath) {
  return `file://${filePath.replace(/\\/g, '/')}`;
}

function probeNativeVideoPlayback(filePath, timeoutMs = 3500) {
  return new Promise((resolve) => {
    const probe = document.createElement('video');
    let settled = false;
    let timer = null;

    const finish = (ok) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      probe.pause();
      probe.removeAttribute('src');
      probe.load();
      resolve(ok);
    };

    probe.preload = 'auto';
    probe.muted = true;
    probe.playsInline = true;

    probe.addEventListener('loadeddata', () => finish(true), { once: true });
    probe.addEventListener('canplay', () => finish(true), { once: true });
    probe.addEventListener('error', () => finish(false), { once: true });
    probe.addEventListener('stalled', () => finish(false), { once: true });
    probe.addEventListener('abort', () => finish(false), { once: true });

    timer = setTimeout(() => finish(false), timeoutMs);
    probe.src = fileUrlFromPath(filePath);
    probe.load();
  });
}

async function prepareVideoSourceForPlayback(filePath) {
  const ext = (filePath.split('.').pop() || '').toLowerCase();
  const maybeNative = ['mp4', 'avi', 'mov', 'webm', 'mkv', 'm4v'];

  if (maybeNative.includes(ext)) {
    const quickGuess = canVideoElementLikelyPlay(filePath);
    const nativeOk = quickGuess ? await probeNativeVideoPlayback(filePath, 2500) : await probeNativeVideoPlayback(filePath, 1500);
    if (nativeOk) {
      return filePath;
    }
  }

  UI.setStatusPill('statusPill', 'PREPARING VIDEO...', 'pill-blue');
  try {
    return await window.electronAPI.prepareVideoForPlayback(filePath);
  } catch (err) {
    throw new Error(
      `Electron could not play this video natively and FFmpeg conversion was unavailable or failed. ${err.message}`
    );
  }
}

function resetMedia() {
  const video = document.getElementById('mediaVideo');
  const img = document.getElementById('mediaImg');
  const ph = document.getElementById('mediaPlaceholder');
  ph.style.display = 'flex';
  video.style.display = 'none';
  img.style.display = 'none';
  img.src = '';

  stopWebcam();
  stopLoop();
  mode = 'none';
  running = false;
  recognitionToken++;
  inFlight = false;
  if (recognitionController) {
    recognitionController.abort();
    recognitionController = null;
  }
  setRunButton('idle');
  renderFaceCards([]);
  UI.setStatusPill('statusPill', 'AWAITING FILE', 'pill-yellow');
  const c = document.getElementById('overlay');
  c.getContext('2d').clearRect(0, 0, c.width, c.height);
  updateMediaControls();
  syncVideoTimeline();
}

function stopLoop() {
  if (tickTimer) clearInterval(tickTimer);
  tickTimer = null;
}

function stopWebcam() {
  const video = document.getElementById('mediaVideo');
  if (stream) {
    stream.getTracks().forEach((t) => t.stop());
    stream = null;
  }
  if (video.srcObject) video.srcObject = null;
}

function setRunButton(state = 'idle') {
  const btn = document.getElementById('btn-run');
  if (!btn) return;

  if (mode === 'none') {
    btn.src = 'img/Run Recognition (Null).png';
    btn.style.pointerEvents = 'none';
    btn.style.cursor = 'default';
    return;
  }

  btn.style.pointerEvents = 'auto';
  btn.style.cursor = 'pointer';

  if (state === 'processing' || state === 'running') {
    btn.src = 'img/Run Recognition (After).png';
  } else {
    btn.src = 'img/Run Recognition (B4).png';
  }
}

function setButtonVisible(btn, visible) {
  if (!btn) return;
  btn.style.display = visible ? '' : 'none';
  btn.style.pointerEvents = visible ? 'auto' : 'none';
}

function updateMediaControls() {
  const btnPlay   = document.getElementById('btn-play');
  const btnPause  = document.getElementById('btn-pause');
  const btnStop   = document.getElementById('btn-stop');
  const btnDelete = document.getElementById('btn-delete');

  if (mode === 'image') {
    setButtonVisible(btnPlay,   false);
    setButtonVisible(btnPause,  false);
    setButtonVisible(btnStop,   false);
    setButtonVisible(btnDelete, true);
  } else if (mode === 'video') {
    setButtonVisible(btnPlay,   true);
    setButtonVisible(btnPause,  true);
    setButtonVisible(btnStop,   true);
    setButtonVisible(btnDelete, false);
  } else {
    setButtonVisible(btnPlay,   false);
    setButtonVisible(btnPause,  false);
    setButtonVisible(btnStop,   false);
    setButtonVisible(btnDelete, false);
  }
  syncVideoTimeline();
}

async function captureBlobFromElement() {
  const video = document.getElementById('mediaVideo');
  const img = document.getElementById('mediaImg');
  const tmp = document.createElement('canvas');

  if (mode === 'image') {
    tmp.width = img.naturalWidth || 960;
    tmp.height = img.naturalHeight || 540;
    tmp.getContext('2d').drawImage(img, 0, 0);
  } else {
    tmp.width = video.videoWidth || 960;
    tmp.height = video.videoHeight || 540;
    tmp.getContext('2d').drawImage(video, 0, 0, tmp.width, tmp.height);
  }
  return await new Promise((resolve) => tmp.toBlob(resolve, 'image/jpeg', 0.9));
}

async function recognizeOnce(signal) {
  const blob = await captureBlobFromElement();
  if (!blob) return { faces: [] };

  const fd = new FormData();
  fd.append('file', blob, 'frame.jpg');

  const res = await fetch(`${backendUrl}/recognize_frame`, {
    method: 'POST',
    body: fd,
    signal
  });

  if (!res.ok) throw new Error(`Backend error (${res.status})`);
  return await res.json();
}

function currentDimensions() {
  const video = document.getElementById('mediaVideo');
  const img = document.getElementById('mediaImg');
  if (mode === 'image') return [img.naturalWidth || 960, img.naturalHeight || 540];
  return [video.videoWidth || 960, video.videoHeight || 540];
}

async function loadFile(fileData) {
  if (!fileData) return;

  resetMedia();
  const filePath = typeof fileData === 'string' ? fileData : fileData.path;
  const IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'bmp', 'webp', 'gif'];
  const VIDEO_EXTENSIONS = ['mp4', 'mov', 'webm', 'mkv', 'm4v'];
  const ext = (filePath.split('.').pop() || '').toLowerCase();
  const isImage = IMAGE_EXTENSIONS.includes(ext);
  const isVideo = VIDEO_EXTENSIONS.includes(ext);

  if (!isImage && !isVideo) {
    alert('Unsupported file type. Supported image files: .jpg .jpeg .png .bmp .webp .gif | Supported video files: .mp4 .mov .webm .mkv .m4v');
    resetMedia();
    return;
  }

  const ph = document.getElementById('mediaPlaceholder');
  ph.style.display = 'none';

  if (isVideo) {
    const playablePath = await prepareVideoSourceForPlayback(filePath);
    const mediaUrl = fileUrlFromPath(playablePath);
    const video = document.getElementById('mediaVideo');
    video.style.display = 'block';
    video.src = mediaUrl;
    video.load();
    mode = 'video';
    syncVideoTimeline();
    UI.setStatusPill('statusPill', 'VIDEO READY', 'pill-gray');
  } else {
    const mediaUrl = fileUrlFromPath(filePath);
    const img = document.getElementById('mediaImg');
    img.style.display = 'block';
    img.src = mediaUrl;
    mode = 'image';
    syncVideoTimeline();
    UI.setStatusPill('statusPill', 'IMAGE READY', 'pill-gray');
  }

  setRunButton('idle');
  updateMediaControls();
  syncVideoTimeline();
}

window.addEventListener('DOMContentLoaded', async () => {
  UI.wireWindowControls();
  wireVideoTimeline();

  // ── Wire hovers ──────────────────────────────────────────────────────────
  // Update these filenames to match your exact hover asset names
  wireHover('btn-add',    'img/Add File Button.png',          'img/Add File Button (After).png');
  wireHover('btn-play',   'img/Play Button.png',              'img/Play Button (After).png');
  wireHover('btn-pause',  'img/Pause Button.png',             'img/Pause Button (After).png');
  wireHover('btn-stop',   'img/Stop Button.png',              'img/Stop Button (After).png');
  wireHover('btn-delete', 'img/Delete Button (B4).png',            'img/Delete Button (After).png');
  wireHover('btn-back',   'img/Back Button ver 2 (B4).png',   'img/Back Button ver 2 (After).png');

  // ── Navigation ───────────────────────────────────────────────────────────
  document.getElementById('btn-back').addEventListener('click', () => UI.navigate('home.html'));

  // ── Click preview area to open file ─────────────────────────────────────
  document.getElementById('previewWrap').addEventListener('click', () => document.getElementById('btn-add').click());

  const ok = await ensureBackend();
  if (!ok) {
    UI.setStatusPill('statusPill', 'BACKEND OFFLINE', 'pill-red');
    return;
  }
  resetMedia();

  // ── Add File ─────────────────────────────────────────────────────────────
  document.getElementById('btn-add').addEventListener('click', async () => {
    const file = await window.electronAPI.openFile([
      {
        name: 'Supported Media',
        extensions: ['jpg', 'jpeg', 'png', 'bmp', 'webp', 'gif', 'mp4', 'mov', 'webm', 'mkv', 'm4v']
      },
      { name: 'Videos', extensions: ['mp4', 'mov', 'webm', 'mkv', 'm4v'] },
      { name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'bmp', 'webp', 'gif'] },
      { name: 'All Files', extensions: ['*'] }
    ]);
    if (!file) return;
    try {
      await loadFile(file);
    } catch (err) {
      console.error(err);
      alert(err.message || String(err));
      resetMedia();
    }
  });

  // ── Delete (image mode only) ─────────────────────────────────────────────
  document.getElementById('btn-delete').addEventListener('click', () => {
    resetMedia();
  });

  // ── Play (video only) ────────────────────────────────────────────────────
  document.getElementById('btn-play').addEventListener('click', () => {
    if (mode !== 'video') return;
    const video = document.getElementById('mediaVideo');
    video.play();
    syncVideoTimeline();
    UI.setStatusPill('statusPill', 'PLAYING VIDEO', 'pill-blue');
  });

  // ── Pause (video only) ───────────────────────────────────────────────────
  document.getElementById('btn-pause').addEventListener('click', () => {
    if (mode !== 'video') return;
    const video = document.getElementById('mediaVideo');
    video.pause();
    syncVideoTimeline();
    UI.setStatusPill('statusPill', 'VIDEO PAUSED', 'pill-yellow');
  });

  // ── Stop (video only) ────────────────────────────────────────────────────
  document.getElementById('btn-stop').addEventListener('click', () => {
    if (mode !== 'video') return;
    const video = document.getElementById('mediaVideo');
    video.pause();
    video.currentTime = 0;
    syncVideoTimeline();
    UI.setStatusPill('statusPill', 'VIDEO STOPPED', 'pill-gray');
  });

  // ── Run Recognition ──────────────────────────────────────────────────────
  document.getElementById('btn-run').addEventListener('click', async () => {
    if (mode === 'none') return;

    // IMAGE MODE: one-shot
    if (mode === 'image') {
      if (inFlight) return;
      inFlight = true;
      setRunButton('processing');

      try {
        const data = await recognizeOnce();
        const [w, h] = currentDimensions();
        const faces = data.faces || [];
        renderFaceCards(faces);
        drawOverlay(faces, w, h);
        UI.setStatusPill(
          'statusPill',
          faces.length
            ? `${faces.length} FACE${faces.length > 1 ? 'S' : ''} DETECTED`
            : 'NO FACE DETECTED',
          faces.length ? 'pill-green' : 'pill-gray'
        );
      } catch (e) {
        console.error(e);
        UI.setStatusPill('statusPill', 'BACKEND ERROR', 'pill-red');
      } finally {
        inFlight = false;
        setRunButton('idle');
      }
      return;
    }

    // VIDEO MODE: toggle
    if (running) {
      running = false;
      recognitionToken++;
      inFlight = false;
      stopLoop();
      setRunButton('idle');
      renderFaceCards([]);
      const [w, h] = currentDimensions();
      drawOverlay([], w, h);
      UI.setStatusPill('statusPill', 'VIDEO READY', 'pill-gray');
      return;
    }

    running = true;
    recognitionToken++;
    setRunButton('running');
    stopLoop();

    tickTimer = setInterval(async () => {
      if (inFlight) return;
      inFlight = true;
      const myToken = recognitionToken;

      try {
        const data = await recognizeOnce();
        if (!running || myToken !== recognitionToken) return;

        const faces = data.faces || [];
        const [w, h] = currentDimensions();
        renderFaceCards(faces);
        drawOverlay(faces, w, h);
        UI.setStatusPill(
          'statusPill',
          faces.length
            ? `${faces.length} FACE${faces.length > 1 ? 'S' : ''} DETECTED`
            : 'SCANNING',
          faces.length ? 'pill-green' : 'pill-blue'
        );
      } catch (e) {
        if (!running || myToken !== recognitionToken) return;
        console.error(e);
        UI.setStatusPill('statusPill', 'BACKEND ERROR', 'pill-red');
      } finally {
        if (myToken === recognitionToken) inFlight = false;
      }
    }, 500);
  });
});