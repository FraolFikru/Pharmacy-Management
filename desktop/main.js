// SEER Pharmacy for Windows: one window, one sign-in, and the Counter,
// Inventory and Owner apps the signed-in person may open.
//
// The apps are the same builds as the websites, packed into the installer and
// served from seer://app/<app>/. Being one address, they share the sign-in
// (localStorage "pm.session") and the language / theme choice. The shell
// (seer://app/shell/) is the sign-in screen and, once signed in, the bar on top
// with a tab for each app. New versions arrive through GitHub Releases.
//
// One installer serves every pharmacy: each PC is told its pharmacy's server
// once (see "the pharmacy's server" below).
const { app, BaseWindow, WebContentsView, Menu, ipcMain, net, protocol, shell } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { normalizeServer, isPharmacyHealth } = require("./server");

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
  if (!path.resolve(file).startsWith(path.resolve(WEB) + path.sep)) return null; // nothing outside web/
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
  return fs.existsSync(file) ? file : null;
}

// ---------------------------------------------------------------- the pharmacy's server
// Every pharmacy has its own server (and its own database), so none is built
// in. The first time, the shell asks for this PC's pharmacy server; it is kept
// in userData/server.json and handed to the shell and the apps as they load
// (/runtime-config.js). Moving a pharmacy to another host = change it once here,
// or nothing at all if the address is the pharmacy's own domain name.
const serverFile = () => path.join(app.getPath("userData"), "server.json");
let server = null; // e.g. "https://api.mypharmacy.et"

function loadServer() {
  try {
    const saved = normalizeServer(JSON.parse(fs.readFileSync(serverFile(), "utf8")).apiUrl);
    server = saved.ok ? saved.url : null;
  } catch {
    server = null; // not set up yet
  }
}

function saveServer(url) {
  fs.mkdirSync(path.dirname(serverFile()), { recursive: true });
  fs.writeFileSync(serverFile(), `${JSON.stringify({ apiUrl: url }, null, 2)}\n`);
  server = url;
}

// Copies installed before the address could be set (1.0.x) all had the first
// pharmacy's server built in. A PC that already ran one (it has saved data)
// keeps that server, so the update changes nothing at its counter; a new PC
// asks. Safe to delete once that pharmacy's PCs have updated.
const SERVER_OF_1_0 = "https://pharmacy-management-0dwy.onrender.com";
function keepServerOfOlderInstall() {
  if (fs.existsSync(serverFile())) return;
  if (fs.existsSync(path.join(app.getPath("userData"), "Local Storage"))) saveServer(SERVER_OF_1_0);
}

/** Try an address typed on this PC: it must answer /api/health like a SEER Pharmacy server. */
async function checkServer(input) {
  const typed = normalizeServer(input);
  if (!typed.ok) return typed;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 75_000); // a free server can take up to a minute to wake
  try {
    const res = await net.fetch(`${typed.url}/api/health`, { signal: ctrl.signal });
    const body = await res.json().catch(() => null);
    return res.ok && isPharmacyHealth(body) ? typed : { ok: false, reason: "not-pharmacy" };
  } catch {
    return { ok: false, reason: ctrl.signal.aborted ? "timeout" : "unreachable" };
  } finally {
    clearTimeout(timer);
  }
}

/** A page as served: the shell may only reach this PC's server; an app learns it before it starts. */
function withServer(file, html) {
  if (file === path.join(WEB, "shell", "index.html")) {
    return html.replace("__API_ORIGIN__", server ? new URL(server).origin : "'none'");
  }
  return html.replace("<head>", '<head>\n    <script src="/runtime-config.js"></script>');
}

function serve() {
  protocol.handle("seer", (req) => {
    const { pathname } = new URL(req.url);
    if (pathname === "/runtime-config.js") {
      return new Response(`window.SEER_CONFIG = ${JSON.stringify({ apiUrl: server })};\n`, {
        headers: { "content-type": TYPES[".js"], "cache-control": "no-store" },
      });
    }
    const file = fileFor(pathname);
    if (!file) return new Response("Not found", { status: 404 });
    const body = path.basename(file) === "index.html" ? withServer(file, fs.readFileSync(file, "utf8")) : fs.readFileSync(file);
    return new Response(body, {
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

let zoomLevel = 0; // the same for every app, also one opened later
function zoom(step) {
  zoomLevel = step === null ? 0 : Math.min(3, Math.max(-3, zoomLevel + step));
  for (const v of Object.values(views)) v.webContents.setZoomLevel(zoomLevel);
}

function openApp(id) {
  if (!signedIn || !allowed.includes(id)) return;
  if (!views[id]) {
    const v = new WebContentsView({ webPreferences: { contextIsolation: true, sandbox: true, spellcheck: false } });
    v.setBackgroundColor("#141415");
    guard(v.webContents);
    win.contentView.addChildView(v);
    v.webContents.on("did-finish-load", () => v.webContents.setZoomLevel(zoomLevel));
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
  for (const id of Object.keys(views)) closeApp(id);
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
// The shell's "Connect" button. Only while signed out: the apps and their saved
// data belong to one pharmacy at a time. The shell clears that data and reloads.
ipcMain.handle("desktop:set-server", async (_e, input) => {
  if (signedIn) return { ok: false, reason: "signed-in" };
  const result = await checkServer(input);
  if (result.ok) saveServer(result.url);
  return result;
});

// ---------------------------------------------------------------- updates
// New versions come from the GitHub Releases page. The app checks when it
// starts and every 30 minutes and downloads in the background. A downloaded
// update installs when the app is closed, never by itself in the middle of
// work; "Update ready — restart" in the bar installs it straight away.
let updateReady = false;
function checkUpdates() {
  if (!app.isPackaged) return;
  let autoUpdater;
  try { ({ autoUpdater } = require("electron-updater")); } catch { return; }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on("update-downloaded", (info) => {
    updateReady = true;
    shellView?.webContents.send("desktop:update", info.version);
  });
  autoUpdater.on("error", () => undefined); // offline or no release yet: try again later
  const check = () => { if (!updateReady) autoUpdater.checkForUpdates().catch(() => undefined); };
  void check();
  setInterval(check, 30 * 60 * 1000);
  ipcMain.on("desktop:install-update", () => {
    if (updateReady) autoUpdater.quitAndInstall(true, true); // silent, then open the app again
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
  keepServerOfOlderInstall(); // before any page runs (a page creates the saved-data folder)
  loadServer();
  serve();
  createWindow();
  checkUpdates();
});

app.on("window-all-closed", () => app.quit());
