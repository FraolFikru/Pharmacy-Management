// SEER Pharmacy for Windows: one window, one sign-in, and the Counter,
// Inventory and Owner apps the signed-in person may open.
//
// The apps are the same builds as the websites, packed into the installer and
// served from seer://app/<app>/. Being one address, they share the sign-in
// (localStorage "pm.session") and the language / theme choice. The shell
// (seer://app/shell/) is the sign-in screen and, once signed in, the bar on top
// with a tab for each app. New versions arrive through GitHub Releases.
//
// One installer serves every pharmacy: each PC is told its pharmacy once, by
// its pharmacy code (see "the pharmacy's server" below).
const { app, BaseWindow, WebContentsView, Menu, ipcMain, net, protocol, session, shell } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { normalizeServer, isPharmacyHealth, normalizeCode, displayCode, healthCode, readLookup, readSaved, samePharmacy } = require("./server");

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

// --- Files -----------------------------------------------------------------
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

// --- The pharmacy's server -------------------------------------------------
// Every pharmacy has its own database, so no server is built in. The first
// time, the shell asks which pharmacy this PC is for: its pharmacy code, which
// SEER Control turns into the pharmacy's address, or (an installer made without
// SEER Control, or a pharmacy that runs its own server) the server's address.
// It is kept in userData/server.json and handed to the shell and the apps as
// they load (/runtime-config.js).
//
// A PC with a code follows its pharmacy: when the app starts, and when the
// pharmacy's server stops answering, it asks SEER Control where the pharmacy is
// now and moves there by itself (same sign-in, same data: it is the same
// database). SEER Control being away never stops a pharmacy: the PC keeps the
// address it has, and offline sales wait as usual.
const serverFile = () => path.join(app.getPath("userData"), "server.json");
let saved = null; // { apiUrl, code, name } or null (a new PC). Replaced, never changed in place.
let server = null; // saved.apiUrl, e.g. "https://api.seer.et/p/7K2Q9XMD"

function loadServer() {
  try {
    saved = readSaved(JSON.parse(fs.readFileSync(serverFile(), "utf8")));
  } catch {
    saved = null; // not set up yet
  }
  server = saved ? saved.apiUrl : null;
}

function saveServer(next) {
  const file = serverFile();
  const body = next.code ? { apiUrl: next.apiUrl, code: next.code, name: next.name || null } : { apiUrl: next.apiUrl };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(body, null, 2)}\n`);
  fs.renameSync(`${file}.tmp`, file); // never a half-written file, even if the PC goes off right now
  saved = readSaved(body);
  server = saved.apiUrl;
  watchServer();
}

// Copies installed before the address could be set (1.0.x) all had the first
// pharmacy's server built in. A PC that already ran one (it has saved data)
// keeps that server, so the update changes nothing at its counter; a new PC
// asks. Its code is learnt from that server once it serves many pharmacies.
const SERVER_OF_1_0 = "https://pharmacy-management-0dwy.onrender.com";
function keepServerOfOlderInstall() {
  if (fs.existsSync(serverFile())) return;
  if (fs.existsSync(path.join(app.getPath("userData"), "Local Storage"))) saveServer({ apiUrl: SERVER_OF_1_0 });
}

// SEER Control, where pharmacy codes are looked up: built into the installer
// (SEER_CONTROL_URL when it is made -> web/control.json). When trying the app on
// a PC (npm start), SEER_CONTROL_URL also works. Without it, PCs are set up
// with a server address.
function controlAddress() {
  let raw = app.isPackaged ? "" : process.env.SEER_CONTROL_URL || "";
  if (!raw) {
    try { raw = JSON.parse(fs.readFileSync(path.join(WEB, "control.json"), "utf8")).url; } catch { raw = ""; }
  }
  const c = normalizeServer(raw);
  return c.ok ? c.url : null;
}
const CONTROL = controlAddress();

/** GET a JSON answer, with time for a free server to wake up: { status, body } or { error: "timeout" | "unreachable" }. */
async function getJson(url, timeoutMs = 75_000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await net.fetch(url, { signal: ctrl.signal, cache: "no-store" });
    return { status: res.status, body: await res.json().catch(() => null) };
  } catch {
    return { error: ctrl.signal.aborted ? "timeout" : "unreachable" };
  } finally {
    clearTimeout(timer);
  }
}

/** Does this address answer like a SEER Pharmacy server? { ok: true, code } (code: the pharmacy it names, or null) or { ok: false, reason }. */
async function checkHealth(url) {
  const r = await getJson(`${url}/api/health`);
  if (r.error) return { ok: false, reason: r.error };
  if (r.status === 200 && isPharmacyHealth(r.body)) return { ok: true, code: healthCode(r.body) };
  const code = r.body && r.body.error && r.body.error.code;
  return { ok: false, reason: code === "pharmacy_suspended" ? "suspended" : "not-pharmacy" };
}

/** Ask SEER Control where the pharmacy with this code is: { ok: true, code, name, status, url } or { ok: false, reason }. */
async function lookupCode(code) {
  if (!CONTROL) return { ok: false, reason: "no-control" };
  const r = await getJson(`${CONTROL}/api/lookup/${encodeURIComponent(code)}`);
  if (r.error) return { ok: false, reason: `control-${r.error}` };
  if (r.status === 404 && r.body && r.body.error && r.body.error.code === "unknown_pharmacy") return { ok: false, reason: "unknown-code" };
  if (r.status !== 200) return { ok: false, reason: "control-unreachable" };
  return readLookup(r.body);
}

/**
 * Follow this PC's pharmacy if it moved. "start": when the app starts. "trouble":
 * its server stopped answering (or says the pharmacy isn't there): ask SEER
 * Control only if the server's own health check fails too.
 */
let following = false;
async function followPharmacy(how) {
  if (!CONTROL || !saved || following) return;
  following = true;
  try {
    let before = saved;
    if (how === "trouble" || !before.code) {
      const health = await checkHealth(before.apiUrl);
      if (saved !== before) return; // set up again meanwhile
      if (!before.code && health.ok && health.code) {
        // Set up with the address of a server that names its pharmacy (the first
        // pharmacy's PCs): keep its code from now on, so the PC can follow it.
        saveServer({ ...before, code: health.code, name: null });
        before = saved;
      }
      if (!before.code || (how === "trouble" && health.ok)) return; // nothing to follow, or nothing moved
    }
    const found = await lookupCode(before.code);
    if (saved !== before || !found.ok || found.code !== before.code || found.status !== "active") return;
    if (found.url === before.apiUrl) {
      if (found.name !== before.name) {
        saveServer({ ...before, name: found.name });
        shellView?.webContents.send("desktop:pharmacy", pharmacyInfo());
      }
      return;
    }
    const health = await checkHealth(found.url);
    if (saved !== before || !health.ok) return; // not answering there yet: try again later
    saveServer({ apiUrl: found.url, code: before.code, name: found.name });
    moved();
  } finally {
    following = false;
  }
}

// The pharmacy's server failing (no answer, or 403 / 404 for every request once a
// pharmacy has moved away) makes the PC look for it, at most every 10 minutes.
const TROUBLE_EVERY_MS = Number(process.env.SEER_FOLLOW_MINUTES || 10) * 60_000;
let lastTrouble = 0;
function watchServer() {
  if (!app.isReady()) return;
  const requests = session.defaultSession.webRequest;
  if (!server || !CONTROL) {
    requests.onErrorOccurred(null);
    requests.onCompleted(null);
    return;
  }
  const filter = { urls: [`${new URL(server).origin}/*`] };
  const mine = (url) => url.startsWith(`${server}/`);
  const trouble = () => {
    if (Date.now() - lastTrouble < TROUBLE_EVERY_MS) return;
    lastTrouble = Date.now();
    void followPharmacy("trouble");
  };
  requests.onErrorOccurred(filter, (d) => { if (mine(d.url)) trouble(); });
  requests.onCompleted(filter, (d) => { if ((d.statusCode === 403 || d.statusCode === 404) && mine(d.url)) trouble(); });
}

/**
 * The pharmacy moved and server.json has its new address: the shell reloads at
 * once (it has nothing to lose; a signed-in PC comes back signed in), each open
 * app as soon as it has no unsaved work (a cart with items stays until it is sold).
 */
const stale = new Set();
function moved() {
  shellView?.webContents.reload();
  for (const id of Object.keys(views)) stale.add(id);
  void reloadStale();
}
async function reloadStale() {
  for (const id of [...stale]) {
    const v = views[id];
    if (!v) { stale.delete(id); continue; } // closed meanwhile: it opens with the new address
    let unsaved = true;
    try {
      unsaved = await v.webContents.executeJavaScript("typeof window.seerHasUnsavedWork === 'function' ? window.seerHasUnsavedWork() : false", true);
    } catch { /* ask again soon */ }
    if (!unsaved && views[id] === v) {
      stale.delete(id);
      v.webContents.reload();
    }
  }
  if (stale.size) setTimeout(() => void reloadStale(), 5000);
}

/** What the shell shows about this PC's pharmacy. */
const pharmacyInfo = () => (saved && saved.code ? { code: saved.code, display: displayCode(saved.code), name: saved.name } : null);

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
      const config = { apiUrl: server, pharmacy: pharmacyInfo(), lookup: !!CONTROL };
      return new Response(`window.SEER_CONFIG = ${JSON.stringify(config)};\n`, {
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

// --- Window ----------------------------------------------------------------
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

// --- Shell <-> main --------------------------------------------------------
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
ipcMain.handle("desktop:info", () => ({ version: app.getVersion(), packaged: app.isPackaged, update: updateVersion }));
// The shell's "Connect" button, with a pharmacy code or a server address. Only
// while signed out: the apps and their saved data belong to one pharmacy at a
// time. `same` tells the shell whether that data stays (the same pharmacy) or
// must be cleared; then it reloads.
ipcMain.handle("desktop:connect-code", async (_e, input) => {
  if (signedIn) return { ok: false, reason: "signed-in" };
  const typed = normalizeCode(input);
  if (!typed.ok) return typed;
  const found = await lookupCode(typed.code);
  if (!found.ok) return found;
  if (found.status !== "active") return { ok: false, reason: "suspended" };
  const health = await checkHealth(found.url);
  if (!health.ok) return { ok: false, reason: health.reason === "suspended" ? "suspended" : `pharmacy-${health.reason}` };
  const next = { apiUrl: found.url, code: found.code, name: found.name };
  const same = samePharmacy(saved, next);
  saveServer(next);
  return { ok: true, same, url: next.apiUrl };
});
ipcMain.handle("desktop:set-server", async (_e, input) => {
  if (signedIn) return { ok: false, reason: "signed-in" };
  const typed = normalizeServer(input);
  if (!typed.ok) return typed;
  const health = await checkHealth(typed.url);
  if (!health.ok) return health;
  const next = { apiUrl: typed.url, code: health.code, name: null }; // a server for many pharmacies names its pharmacy
  const same = samePharmacy(saved, next);
  saveServer(next);
  return { ok: true, same, url: next.apiUrl };
});

// --- Updates ---------------------------------------------------------------
// New versions come from the GitHub Releases page. The app checks when it
// starts and every 30 minutes and downloads in the background. A downloaded
// update installs when the app is closed, never by itself in the middle of
// work; "Update ready — restart" in the bar installs it straight away.
let updateReady = false;
let updateVersion = null; // shown again if the shell reloads (the pharmacy moved)
function checkUpdates() {
  if (!app.isPackaged) return;
  let autoUpdater;
  try { ({ autoUpdater } = require("electron-updater")); } catch { return; }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on("update-downloaded", (info) => {
    updateReady = true;
    updateVersion = info.version;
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

// --- Start -----------------------------------------------------------------
app.on("second-instance", () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  keepServerOfOlderInstall(); // before any page runs (a page creates the saved-data folder)
  loadServer();
  watchServer();
  serve();
  createWindow();
  checkUpdates();
  void followPharmacy("start");
});

app.on("window-all-closed", () => app.quit());
