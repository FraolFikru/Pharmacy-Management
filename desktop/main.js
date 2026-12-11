// SEER Pharmacy for Windows: one window, one sign-in, and the Counter,
// Inventory and Owner apps the signed-in person may open.
//
// The apps are the same builds as the websites, packed into the installer and
// served from seer://app/<app>/. Being one address, they share the sign-in
// (localStorage "pm.session") and the language / theme choice. The shell
// (seer://app/shell/) is the sign-in screen and, once signed in, the bar on top
// with a tab for each app. New versions arrive through GitHub Releases.
const { app, BaseWindow, WebContentsView, Menu, ipcMain, powerMonitor, protocol, shell } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const ORIGIN = "seer://app";
const WEB = path.join(__dirname, "web");
const APP_IDS = ["counter", "inventory", "owner"];
const BAR_HEIGHT = 52;

protocol.registerSchemesAsPrivileged([
  { scheme: "seer", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

if (!app.requestSingleInstanceLock()) app.quit();
app.setAppUserModelId("et.seer.pharmacy"); // Windows notifications (fridge temperature reminders)

let win = null;
let shellView = null;
const views = {}; // app id -> WebContentsView, kept while signed in so a half-done sale survives a tab switch
const lastShown = {}; // app id -> when it was last on screen
// An app nobody has looked at for this long is closed to free memory (each open
// app is a whole browser page), unless it has unsaved work. Its tab reopens it.
const UNLOAD_AFTER_MS = Number(process.env.SEER_UNLOAD_MINUTES || 10) * 60_000;
let allowed = [];
let active = null;
let signedIn = false;

// ---------------------------------------------------------------- files
const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon",
  ".woff2": "font/woff2", ".woff": "font/woff", ".webmanifest": "application/manifest+json",
};

function fileFor(urlPath) {
  const rel = decodeURIComponent(urlPath).replace(/^\/+/, "");
  const [first] = rel.split("/");
  // /logo-light.png, /favicon.png ...: the same in every app.
  let file = ["shell", ...APP_IDS].includes(first) ? path.join(WEB, rel) : path.join(WEB, "counter", rel);
  if (!path.resolve(file).startsWith(path.resolve(WEB))) return null;
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
  return fs.existsSync(file) ? file : null;
}

function serve() {
  protocol.handle("seer", (req) => {
    const file = fileFor(new URL(req.url).pathname);
    if (!file) return new Response("Not found", { status: 404 });
    return new Response(fs.readFileSync(file), {
      headers: { "content-type": TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream", "cache-control": "no-cache" },
    });
  });
}

// ---------------------------------------------------------------- window
function layout() {
  if (!win) return;
  const { width, height } = win.getContentBounds();
  shellView.setBounds({ x: 0, y: 0, width, height: signedIn ? BAR_HEIGHT : height });
  for (const [id, v] of Object.entries(views)) {
    v.setBounds({ x: 0, y: BAR_HEIGHT, width, height: Math.max(0, height - BAR_HEIGHT) });
    v.setVisible(signedIn && id === active);
  }
}

function guard(wc) {
  // Links to websites open in the normal browser, never inside the app.
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  wc.on("will-navigate", (e, url) => {
    if (!url.startsWith(`${ORIGIN}/`)) {
      e.preventDefault();
      if (/^https?:/i.test(url)) void shell.openExternal(url);
    }
  });
  wc.on("before-input-event", (e, input) => {
    if (input.type !== "keyDown") return;
    const ctrl = input.control || input.meta;
    const key = input.key.toLowerCase();
    let handled = true;
    if (ctrl && /^[1-3]$/.test(key) && allowed[Number(key) - 1]) openApp(allowed[Number(key) - 1]);
    else if (key === "f5" || (ctrl && key === "r")) activeView()?.webContents.reload();
    else if (key === "f11") win.setFullScreen(!win.isFullScreen());
    else if (ctrl && (key === "=" || key === "+")) zoom(0.5);
    else if (ctrl && key === "-") zoom(-0.5);
    else if (ctrl && key === "0") zoom(null);
    else if (ctrl && input.shift && key === "i") (activeView() ?? shellView).webContents.toggleDevTools();
    else handled = false;
    if (handled) e.preventDefault();
  });
}

const activeView = () => (signedIn && active ? views[active] : null);

function zoom(step) {
  for (const v of Object.values(views)) {
    const wc = v.webContents;
    wc.setZoomLevel(step === null ? 0 : Math.min(3, Math.max(-3, wc.getZoomLevel() + step)));
  }
}

function openApp(id) {
  if (!signedIn || !allowed.includes(id)) return;
  if (!views[id]) {
    const v = new WebContentsView({ webPreferences: { contextIsolation: true, sandbox: true, spellcheck: false } });
    v.setBackgroundColor("#141415");
    guard(v.webContents);
    win.contentView.addChildView(v);
    void v.webContents.loadURL(`${ORIGIN}/${id}/index.html`);
    views[id] = v;
  }
  if (active && active !== id) lastShown[active] = Date.now();
  active = id;
  lastShown[id] = Date.now();
  layout();
  views[id].webContents.focus();
  shellView.webContents.send("desktop:active", id);
}

function closeApp(id) {
  const v = views[id];
  if (!v) return;
  win.contentView.removeChildView(v);
  v.webContents.close();
  delete views[id];
  delete lastShown[id];
}

/** Close apps that have been hidden for a while and have nothing unsaved. */
async function unloadIdleApps() {
  if (!signedIn) return;
  for (const id of Object.keys(views)) {
    if (id === active || Date.now() - (lastShown[id] ?? 0) < UNLOAD_AFTER_MS) continue;
    const wc = views[id].webContents;
    let unsaved = true; // if we can't ask, keep it
    try {
      unsaved = await wc.executeJavaScript("typeof window.seerHasUnsavedWork === 'function' ? window.seerHasUnsavedWork() : false", true);
    } catch { /* keep it */ }
    if (!unsaved && views[id] && id !== active) closeApp(id);
  }
}
setInterval(() => void unloadIdleApps(), Math.min(60_000, Math.max(5_000, UNLOAD_AFTER_MS / 4)));

function closeApps() {
  for (const id of Object.keys(views)) {
    const v = views[id];
    win.contentView.removeChildView(v);
    v.webContents.close();
    delete views[id];
  }
}

function createWindow() {
  win = new BaseWindow({
    width: 1366, height: 860, minWidth: 900, minHeight: 600, show: false,
    title: "SEER Pharmacy", backgroundColor: "#141415", icon: path.join(__dirname, "web", "shell", "icon.png"),
  });
  shellView = new WebContentsView({
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true, spellcheck: false },
  });
  shellView.setBackgroundColor("#141415");
  guard(shellView.webContents);
  win.contentView.addChildView(shellView);
  void shellView.webContents.loadURL(`${ORIGIN}/shell/index.html`);
  shellView.webContents.once("did-finish-load", () => {
    win.maximize();
    win.show();
    shellView.webContents.focus();
  });
  win.on("resize", layout);
  win.on("maximize", layout);
  win.on("unmaximize", layout);
  win.on("enter-full-screen", layout);
  win.on("leave-full-screen", layout);
  win.on("closed", () => { win = null; });
  layout();
}

// ---------------------------------------------------------------- shell <-> main
ipcMain.on("desktop:signed-in", (_e, apps) => {
  allowed = APP_IDS.filter((a) => Array.isArray(apps) && apps.includes(a));
  if (!allowed.length) return;
  signedIn = true;
  openApp(allowed.includes(active) ? active : allowed[0]);
});
ipcMain.on("desktop:signed-out", () => {
  signedIn = false;
  allowed = [];
  closeApps();
  layout();
  shellView.webContents.focus();
});
ipcMain.on("desktop:open", (_e, id) => openApp(id));
ipcMain.on("desktop:reload", () => activeView()?.webContents.reload());
ipcMain.handle("desktop:info", () => ({ version: app.getVersion(), packaged: app.isPackaged }));

// ---------------------------------------------------------------- updates
// New versions come from the GitHub Releases page. The app checks when it
// starts and every 30 minutes, downloads in the background, and installs
// straight away once nobody has touched the PC for 2 minutes (so it never
// restarts in the middle of a sale). "Update ready — restart" installs now.
const IDLE_SECONDS = 120;
let updateReady = false;
function checkUpdates() {
  if (!app.isPackaged) return;
  let autoUpdater;
  try { ({ autoUpdater } = require("electron-updater")); } catch { return; }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  const install = () => autoUpdater.quitAndInstall(true, true); // silent, then open the app again
  autoUpdater.on("update-downloaded", (info) => {
    updateReady = true;
    shellView?.webContents.send("desktop:update", info.version);
    const waitForIdle = setInterval(() => {
      if (powerMonitor.getSystemIdleTime() >= IDLE_SECONDS) {
        clearInterval(waitForIdle);
        install();
      }
    }, 15_000);
  });
  autoUpdater.on("error", () => undefined); // offline or no release yet: try again later
  const check = () => { if (!updateReady) autoUpdater.checkForUpdates().catch(() => undefined); };
  void check();
  setInterval(check, 30 * 60 * 1000);
  ipcMain.on("desktop:install-update", () => {
    if (updateReady) install();
  });
}

// ---------------------------------------------------------------- start
app.on("second-instance", () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  serve();
  createWindow();
  checkUpdates();
});

app.on("window-all-closed", () => app.quit());
