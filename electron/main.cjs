
const { app, BrowserWindow } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const isDev = !app.isPackaged;
const useProductionUi =
  app.isPackaged || process.env.EPLANER_PRODUCTION_UI === '1';

let mainWindow = null;
let backendProcess = null;

const backendDirectory = isDev
  ? path.join(__dirname, '..', 'backend')
  : path.join(process.resourcesPath, 'backend');

const backendPath = path.join(backendDirectory, 'src', 'index.js');


function prepareDatabase() {
  const dataDirectory = path.join(
    app.getPath('appData'),
    'EPlanerVisual'
  );

  const databasePath = path.join(dataDirectory, 'dev.db');

  const sourceDatabasePath = path.join(
    backendDirectory,
    'prisma',
    'installer-seed.db'
  );

  fs.mkdirSync(dataDirectory, { recursive: true });

  if (!fs.existsSync(databasePath)) {
    if (!fs.existsSync(sourceDatabasePath)) {
      throw new Error(
        `Исходная база данных не найдена: ${sourceDatabasePath}`
      );
    }

    fs.copyFileSync(sourceDatabasePath, databasePath);
    console.log('База данных скопирована:', databasePath);
  }

  return `file:${databasePath.replace(/\\/g, '/')}`;
}


function startBackend(databaseUrl) {
  backendProcess = spawn(
    process.execPath,
    [backendPath],
    {
      cwd: backendDirectory,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        PORT: '3000',
        DATABASE_URL: databaseUrl
      },
      stdio: 'inherit',
      windowsHide: true
    }
  );

  backendProcess.on('error', (error) => {
    console.error('Backend startup error:', error);
  });

  backendProcess.on('exit', (code) => {
    console.log(`Backend stopped with code ${code}`);
  });
}

async function waitForBackend() {
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      const response = await fetch('http://localhost:3000/api/health');

      if (response.ok) {
        return;
      }
    } catch {
      // Backend ещё запускается.
    }

    await new Promise(resolve => setTimeout(resolve, 500));
  }

  throw new Error('Backend не запустился за отведённое время.');
}

async function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1000,
    minHeight: 650,
    title: 'EPlanerVisual',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  if (useProductionUi) {
    const frontendPath = path.join(
      __dirname,
      '..',
      'frontend',
      'dist',
      'index.html'
    );

    await mainWindow.loadFile(frontendPath);
  } else {
    await mainWindow.loadURL('http://localhost:5173');
    mainWindow.webContents.openDevTools();
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(async () => {
  try {
    const databaseUrl = prepareDatabase();

    console.log('Используется база данных:', databaseUrl);

    startBackend(databaseUrl);
    await waitForBackend();
    await createWindow();
  } catch (error) {
    console.error(error);
    app.quit();
  }
});

app.on('before-quit', () => {
  if (backendProcess && !backendProcess.killed) {
    backendProcess.kill();
  }
});

app.on('window-all-closed', () => {
  app.quit();
});
