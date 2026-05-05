window.addEventListener('DOMContentLoaded', () => {
  UI.wireWindowControls();

  document.getElementById('btn-live').addEventListener('click', () => UI.navigate('live.html'));
  document.getElementById('btn-upload').addEventListener('click', () => UI.navigate('upload.html'));
  document.getElementById('btn-import').addEventListener('click', () => UI.navigate('import.html'));
  document.getElementById('btn-info').addEventListener('click', () => UI.navigate('info.html'));
});

const hoverMap = {
  'btn-live':   ['img/Live Scan (B4).png','img/Live Scan (After).png'],
  'btn-upload': ['img/Upload (B4).png','img/Upload (After).png'],
  'btn-import': ['img/Import Dataset (B4).png','img/Import Dataset (After).png'],
  'btn-info':   ['img/Info (AI Model) (B4).png','img/Info (AI Model) (After).png'],
};

Object.entries(hoverMap).forEach(([id, [normal, hover]]) => {
  const el = document.getElementById(id);
  if (!el) return;
  el.addEventListener('mouseenter', () => el.src = hover);
  el.addEventListener('mouseleave', () => el.src = normal);
});