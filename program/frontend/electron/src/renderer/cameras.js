// cameras.js — Camera Controls popup window
// Requests current camera states from the main Live Scan window on load,
// renders a toggle button for each camera, and sends toggle commands back.

// ── Render ────────────────────────────────────────────────────────────────────

function renderPopupGrid(states) {
  const grid = document.getElementById('camPopupGrid');
  if (!grid) return;
  grid.innerHTML = '';

  states.forEach((state) => {
    const idx  = state.idx;
    const base = idx === 0 ? 'Camera' : 'Camera2';

    const onNormal  = `img/${base} (Open).png`;
    const offNormal = `img/${base} (Closed).png`;

    // ── Card ──
    const card = document.createElement('div');
    card.className = 'cam-popup-card';

    // ── Toggle image ──
    const img = document.createElement('img');
    img.className        = 'cam-toggle-img';
    img.alt              = state.label;
    img.dataset.state    = state.isActive ? 'on' : 'off';
    img.dataset.idx      = String(idx);
    img.src              = state.isActive ? onNormal : offNormal;

    img.addEventListener('mouseenter', () => {
      // Swap to slight highlight — reuse same image (no separate hover asset needed)
      img.style.opacity = '0.8';
    });
    img.addEventListener('mouseleave', () => {
      img.style.opacity = '1';
    });
    img.addEventListener('click', () => {
      if (window.electronAPI?.sendCamToggle) {
        window.electronAPI.sendCamToggle(Number(img.dataset.idx));
      }
    });

    // ── Label ──
    const lbl = document.createElement('span');
    lbl.className   = 'cam-label';
    lbl.textContent = state.label;

    card.append(img, lbl);
    grid.appendChild(card);
  });
}

// ── Entry point ───────────────────────────────────────────────────────────────

window.addEventListener('DOMContentLoaded', () => {
  // Listen for state updates pushed from the main window.
  if (window.electronAPI?.onCamStateUpdate) {
    window.electronAPI.onCamStateUpdate((states) => {
      renderPopupGrid(states);
    });
  }

  // Ask the main window for the current state right away.
  if (window.electronAPI?.requestCamStates) {
    window.electronAPI.requestCamStates();
  }
});
