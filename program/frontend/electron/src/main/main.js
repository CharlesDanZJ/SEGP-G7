const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');

let mainWindow = null;
let backendProc = null;
let cameraPopupWindow = null;

const BACKEND_HOST = '127.0.0.1';
const BACKEND_PORT = 8000;


function getPlaybackTempDir() {
  const dir = path.join(os.tmpdir(), 'face-search-electron-preview');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function cleanupPlaybackTempDir() {
  try {
    const dir = getPlaybackTempDir();
    for (const name of fs.readdirSync(dir)) {
      if (name.startsWith('preview_') && name.endsWith('.mp4')) {
        try { fs.unlinkSync(path.join(dir, name)); } catch (_) {}
      }
    }
  } catch (_) {}
}

function guessFfmpeg() {
  if (process.env.FFMPEG_PATH && process.env.FFMPEG_PATH.trim()) return process.env.FFMPEG_PATH.trim();
  return 'ffmpeg';
}

function transcodeVideoForPlayback(inputPath) {
  return new Promise((resolve, reject) => {
    if (!inputPath) return reject(new Error('No input video path provided.'));
    const ffmpeg = guessFfmpeg();
    const playbackDir = getPlaybackTempDir();
    const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
    const token = crypto.createHash('md5').update(inputPath + String(Date.now())).digest('hex').slice(0, 8);
    const outputPath = path.join(playbackDir, `preview_${stamp}_${token}.mp4`);

    const args = [
      '-y',
      '-i', inputPath,
      '-movflags', '+faststart',
      '-pix_fmt', 'yuv420p',
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '23',
      '-c:a', 'aac',
      '-b:a', '128k',
      outputPath,
    ];

    const proc = spawn(ffmpeg, args, { stdio: 'pipe', windowsHide: true });
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr += String(d); });
    proc.on('error', (err) => {
      reject(new Error(`FFmpeg failed to start. ${err.message}`));
    });
    proc.on('exit', (code) => {
      if (code === 0 && fs.existsSync(outputPath)) {
        resolve(outputPath);
      } else {
        try { if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath); } catch (_) {}
        reject(new Error(stderr || `FFmpeg exited with code ${code}`));
      }
    });
  });
}

function getBackendUrl() {
  return `http://${BACKEND_HOST}:${BACKEND_PORT}`;
}

function guessPython() {
  // Priority:
  // 1) BACKEND_PYTHON env var (recommended to point to your venv python)
  // 2) python (mac/linux)
  // 3) py -3 (windows launcher)
  if (process.env.BACKEND_PYTHON && process.env.BACKEND_PYTHON.trim()) return process.env.BACKEND_PYTHON.trim();
  if (process.platform === 'win32') return 'py';
  return 'python';
}

function startBackendV2() {
  const backendDir = path.join(__dirname, '..', '..', '..', '..', 'backend_V2');
  const python = guessPython();

  let args = [path.join(backendDir, 'run_api.py'), '--host', BACKEND_HOST, '--port', String(BACKEND_PORT)];
  if (python === 'py') {
    args = ['-3', ...args];
  }

  backendProc = spawn(python, args, {
    cwd: backendDir,
    stdio: 'pipe',
    env: { ...process.env }
  });

  backendProc.stdout.on('data', (d) => console.log('[backend_V2]', String(d)));
  backendProc.stderr.on('data', (d) => console.error('[backend_V2]', String(d)));

  backendProc.on('exit', (code) => {
    console.log('[backend_V2] exited with code', code);
    backendProc = null;
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 978,
    height: 720,
    minWidth: 978,
    minHeight: 720,
    resizable: true,
    maximizable: true,
    frame: true,
    fullscreenable: true,
    autohidemenubar: true,
    webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: false
        }
  });

  mainWindow.setMenu(null);
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'home.html'));
}

app.whenReady().then(() => {
  cleanupPlaybackTempDir();
  startBackendV2();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (backendProc) backendProc.kill();
  cleanupPlaybackTempDir();
  if (process.platform !== 'darwin') app.quit();
});

// ----- IPC -----
ipcMain.handle('backend:getUrl', async () => getBackendUrl());

ipcMain.on('window:min', () => mainWindow && mainWindow.minimize());
ipcMain.on('window:max', () => {
  if (!mainWindow) return;
  if (mainWindow.isMaximized()) mainWindow.unmaximize();
  else mainWindow.maximize();
});
ipcMain.on('window:close', () => {
  if (backendProc) backendProc.kill();
  if (mainWindow) mainWindow.close();
});

ipcMain.handle('dialog:openFile', async (_evt, filters) => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    filters: filters || []
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths[0];
});

ipcMain.handle('dialog:openDirectory', async (_evt, defaultPath) => {
  const result = await dialog.showOpenDialog(mainWindow, {
    defaultPath: defaultPath || 'C:\\Users\\User\\Downloads',
    properties: ['openDirectory']
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths[0];
});

ipcMain.handle('shell:openPath', async (_evt, p) => {
  if (!p) return false;
  await shell.openPath(p);
  return true;
});

ipcMain.handle('video:preparePlayback', async (_evt, inputPath) => {
  return await transcodeVideoForPlayback(inputPath);
});

// ----- Camera Popup -----
ipcMain.handle('cam:openPopup', async () => {
  if (cameraPopupWindow && !cameraPopupWindow.isDestroyed()) {
    cameraPopupWindow.focus();
    return;
  }
  cameraPopupWindow = new BrowserWindow({
    width: 978,
    height: 720,
    minWidth: 978,
    minHeight: 720,
    resizable: true,
    maximizable: true,
    frame: true,
    fullscreenable: true,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  cameraPopupWindow.setMenu(null);
  cameraPopupWindow.loadFile(path.join(__dirname, '..', 'renderer', 'cameras.html'));
  cameraPopupWindow.on('closed', () => { cameraPopupWindow = null; });
});

// Popup sends a toggle command → forward to main window renderer
ipcMain.on('cam:toggle', (_evt, idx) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('cam:toggle', idx);
  }
});

// Main window renderer pushes a state update → forward to popup
ipcMain.on('cam:stateUpdate', (_evt, states) => {
  if (cameraPopupWindow && !cameraPopupWindow.isDestroyed()) {
    cameraPopupWindow.webContents.send('cam:stateUpdate', states);
  }
});

// Popup requests current states → forward to main window renderer
ipcMain.on('cam:requestStates', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('cam:requestStates');
  }
});
