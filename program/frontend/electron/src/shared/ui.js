window.UI = {
  async backendUrl() {
    return await window.electronAPI.getBackendUrl();
  },
  navigate(page) {
    window.location.href = page;
  },
  wireWindowControls() {
    const min = document.getElementById('win-min');
    const max = document.getElementById('win-max');
    const close = document.getElementById('win-close');

    if (min) min.addEventListener('click', () => window.electronAPI.winMin());
    if (max) max.addEventListener('click', () => window.electronAPI.winMax());
    if (close) close.addEventListener('click', () => window.electronAPI.winClose());
  },
  applyResolutionScale(designWidth = 1440, designHeight = 1024) {
    const page = document.querySelector('.page');
    if (!page) return;

    const resize = () => {
      const viewportWidth = window.innerWidth;
      const viewportHeight = window.innerHeight;
      const scale = Math.min(viewportWidth / designWidth, viewportHeight / designHeight);
      const scaledWidth = designWidth * scale;
      const scaledHeight = designHeight * scale;

      page.style.width = `${designWidth}px`;
      page.style.height = `${designHeight}px`;
      page.style.position = 'absolute';
      page.style.left = `${Math.max(0, (viewportWidth - scaledWidth) / 2)}px`;
      page.style.top = `${Math.max(0, (viewportHeight - scaledHeight) / 2)}px`;
      page.style.transformOrigin = 'top left';
      page.style.transform = `scale(${scale})`;
    };

    resize();
    window.addEventListener('resize', resize);
  },
  setStatusPill(id, text, state) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = text;
    el.classList.remove('pill-green', 'pill-blue', 'pill-gray', 'pill-red', 'pill-yellow');
    el.classList.add(state);
  },
  esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  }
};

document.addEventListener('DOMContentLoaded', () => {
  window.UI.wireWindowControls();
  window.UI.applyResolutionScale();
});
