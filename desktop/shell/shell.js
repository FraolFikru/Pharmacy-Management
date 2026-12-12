// The desktop shell: one sign-in for all three apps, then the bar on top with
// a tab for each app this login may open (the owner: all three; staff: the
// ones the owner gave them in Settings -> Team logins).
//
// The sign-in is stored exactly like the web apps store it (localStorage
// "pm.session") at the same address as the apps, so they open signed in.
// Signing out anywhere (here, or "Sign out" inside an app) clears it, and the
// "storage" event brings everyone back to this screen.
(() => {
  "use strict";
  // This PC's pharmacy server, from desktop/main.js (null until the PC is set up).
  const SERVER = (window.SEER_CONFIG && window.SEER_CONFIG.apiUrl) || null;
  const API = SERVER ? `${SERVER}/api` : null;
  const SESSION_KEY = "pm.session";
  const PREFS_KEY = "seer-pharmacy-prefs";
  const desktop = window.seerDesktop;

  const APPS = {
    counter: { name: "Counter", icon: "cart" },
    inventory: { name: "Inventory", icon: "box" },
    owner: { name: "Owner", icon: "bars" },
  };
  const ICONS = {
    cart: '<circle cx="9" cy="20" r="1.4" /><circle cx="18" cy="20" r="1.4" /><path d="M2 3h3l2.6 12.2a1 1 0 0 0 1 .8h9.7a1 1 0 0 0 1-.8L21 7H6" />',
    box: '<path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><path d="M3.27 6.96 12 12.01l8.73-5.05M12 22.08V12"/>',
    bars: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />',
    refresh: '<path d="M3 12a9 9 0 0 1 15.5-6.3L21 8M21 3v5h-5M21 12a9 9 0 0 1-15.5 6.3L3 16M3 21v-5h5" />',
    logout: '<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 16l-4-4 4-4M6 12h11" />',
    download: '<path d="M12 3v12M7 10l5 5 5-5M4 21h16" />',
    warning: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01" />',
    info: '<circle cx="12" cy="12" r="9" /><path d="M12 16v-4M12 8h.01" />',
  };
  const icon = (name) =>
    `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ""}</svg>`;

  // ------------------------------------------------------------ language
  const LANGS = [{ code: "en", short: "EN" }, { code: "am", short: "አማ" }, { code: "om", short: "OM" }];
  const DICT = {
    "Pharmacy": ["ፋርማሲ", "Faarmaasii"],
    "Sign in": ["ግባ", "Seeni"],
    "Username": ["የተጠቃሚ ስም", "Maqaa fayyadamaa"],
    "Password or PIN": ["የይለፍ ቃል ወይም ፒን", "Jecha darbii ykn PIN"],
    "Signing in…": ["እየገባ ነው…", "Seenaa jira…"],
    "Sign out": ["ውጣ", "Ba'i"],
    "Counter": ["መሸጫ", "Bakka Gurgurtaa"],
    "Inventory": ["ክምችት", "Kuusaa"],
    "Owner": ["ባለቤት", "Abbaa qabeenyaa"],
    "Pharmacist / Cashier": ["ፋርማሲስት / ገንዘብ ተቀባይ", "Faarmaasistii / Kaashiyeera"],
    "Wrong username or password.": ["የተጠቃሚ ስም ወይም የይለፍ ቃል ተሳስቷል።", "Maqaan fayyadamaa ykn jechi darbii dogoggora."],
    "Enter your username and password or PIN.": ["የተጠቃሚ ስምዎን እና የይለፍ ቃልዎን ወይም ፒንዎን ያስገቡ።", "Maqaa fayyadamaa fi jecha darbii ykn PIN kee galchi."],
    "Can't reach the server. Check the internet connection.": ["ሰርቨሩን ማግኘት አልተቻለም። የኢንተርኔት ግንኙነቱን ያረጋግጡ።", "Sarvarii argachuun hin danda'amne. Walqunnamtii interneetii mirkaneessi."],
    "The server didn't answer in time. Check the internet and try again.": ["ሰርቨሩ በጊዜው አልመለሰም። ኢንተርኔቱን አረጋግጠው እንደገና ይሞክሩ።", "Sarvariin yeroon hin deebisne. Interneetii mirkaneessiitii irra deebi'ii yaali."],
    "Starting the server… this can take up to a minute after a quiet period.": ["ሰርቨሩ እየተነሳ ነው… ከእረፍት በኋላ እስከ አንድ ደቂቃ ሊወስድ ይችላል።", "Sarvariin ka'aa jira… boqonnaa booda hanga daqiiqaa tokko fudhachuu danda'a."],
    "Starting up… (the server may take a moment to wake)": ["በመጀመር ላይ… (ሰርቨሩ ለመንቃት ትንሽ ጊዜ ሊወስድ ይችላል)", "Jalqabaa jira… (sarvariin dammaquuf yeroo muraasa fudhachuu danda'a)"],
    "One sign-in for the Counter, Inventory and Owner apps.": ["ለመሸጫ፣ ለክምችት እና ለባለቤት መተግበሪያዎች አንድ መግቢያ።", "Appii Bakka Gurgurtaa, Kuusaa fi Abbaa qabeenyaatiif seensa tokko."],
    "This login has no apps yet. Ask the owner to give it the Counter or Inventory in Settings → Team logins.": ["ይህ መግቢያ እስካሁን መተግበሪያ የለውም። ባለቤቱ በቅንብሮች → የቡድን መግቢያዎች መሸጫ ወይም ክምችት እንዲሰጠው ይጠይቁ።", "Seensi kun ammaaf appii hin qabu. Abbaan qabeenyaa Qindaa'ina → Seensa garee keessatti Bakka Gurgurtaa ykn Kuusaa akka kennu gaafadhu."],
    "Reload this app (F5)": ["ይህን መተግበሪያ እንደገና ጫን (F5)", "Appii kana irra deebi'ii fe'i (F5)"],
    "Update ready — restart": ["ማሻሻያ ዝግጁ ነው — እንደገና ያስጀምሩ", "Fooyya'iinsi qophaa'eera — irra deebi'ii jalqabi"],
    "Desktop app {v}": ["የዴስክቶፕ መተግበሪያ {v}", "Appii desktop {v}"],
    "Connect this PC to your pharmacy": ["ይህን ኮምፒውተር ከፋርማሲዎ ጋር ያገናኙ", "Kompiitara kana faarmaasii keessan waliin walqunnamsiisaa"],
    "Each pharmacy has its own server. Enter your pharmacy's server address; you only do this once on each PC.": ["እያንዳንዱ ፋርማሲ የራሱ ሰርቨር አለው። የፋርማሲዎን የሰርቨር አድራሻ ያስገቡ፤ ይህን በእያንዳንዱ ኮምፒውተር ላይ አንድ ጊዜ ብቻ ያደርጋሉ።", "Faarmaasiin hundi sarvarii mataa isaa qaba. Teessoo sarvarii faarmaasii keessanii galchaa; kana kompiitara tokkoon tokkoo irratti al tokko qofa gootu."],
    "Server address": ["የሰርቨር አድራሻ", "Teessoo sarvarii"],
    "Connect": ["አገናኝ", "Walqunnamsiisi"],
    "Checking…": ["በማረጋገጥ ላይ…", "Mirkaneessaa jira…"],
    "Checking the server… this can take up to a minute if it was asleep.": ["ሰርቨሩ እየተረጋገጠ ነው… ተኝቶ ከነበረ እስከ አንድ ደቂቃ ሊወስድ ይችላል።", "Sarvariin mirkanaa'aa jira… yoo rafee ture hanga daqiiqaa tokko fudhachuu danda'a."],
    "Cancel": ["ሰርዝ", "Dhiisi"],
    "Change": ["ቀይር", "Jijjiiri"],
    "Server: {s}": ["ሰርቨር፦ {s}", "Sarvarii: {s}"],
    "Enter the server address.": ["የሰርቨሩን አድራሻ ያስገቡ።", "Teessoo sarvarii galchi."],
    "That doesn't look like a web address.": ["ይህ የድረ-ገጽ አድራሻ አይመስልም።", "Kun teessoo marsariitii hin fakkaatu."],
    "Use an address that starts with https://": ["በ https:// የሚጀምር አድራሻ ይጠቀሙ", "Teessoo https:// jalqabu fayyadami"],
    "Can't reach that address. Check it and the internet connection.": ["ያንን አድራሻ ማግኘት አልተቻለም። አድራሻውን እና የኢንተርኔት ግንኙነቱን ያረጋግጡ።", "Teessoo sana argachuun hin danda'amne. Isa fi walqunnamtii interneetii mirkaneessi."],
    "That address doesn't answer like a SEER Pharmacy server. Check it and try again.": ["ያ አድራሻ እንደ SEER ፋርማሲ ሰርቨር አይመልስም። አረጋግጠው እንደገና ይሞክሩ።", "Teessoon sun akka sarvarii SEER Faarmaasii hin deebisu. Mirkaneessiitii irra deebi'ii yaali."],
    "Sign out first.": ["መጀመሪያ ይውጡ።", "Dura ba'i."],
    "This PC still has offline sales for its current server (waiting to be sent, or refused and not yet read at the Counter). Sign in with internet so they finish, then change the server.": ["ይህ ኮምፒውተር አሁንም ለአሁኑ ሰርቨር ከመስመር ውጭ የተደረጉ ሽያጮች አሉት (ለመላክ የሚጠብቁ፣ ወይም ውድቅ ተደርገው በመሸጫው ላይ ገና ያልተነበቡ)። እንዲጠናቀቁ በኢንተርኔት ይግቡ፣ ከዚያ ሰርቨሩን ይቀይሩ።", "Kompiitarri kun ammallee gurgurtaa toora alaa sarvarii amma jiruuf qaba (kan ergamuuf eegan, ykn kan didamanii fi Bakka Gurgurtaa irratti ammayyuu hin dubbifamne). Akka xumuraman interneetiin seeni, sana booda sarvarii jijjiiri."],
  };

  function readPrefs() {
    try {
      const p = JSON.parse(localStorage.getItem(PREFS_KEY) || "{}");
      return { lang: p.lang === "am" || p.lang === "om" ? p.lang : "en", theme: p.theme === "light" ? "light" : "dark" };
    } catch {
      return { lang: "en", theme: "dark" };
    }
  }
  let prefs = readPrefs();
  const t = (key, vars) => {
    const row = DICT[key];
    let s = prefs.lang === "am" && row ? row[0] : prefs.lang === "om" && row ? row[1] : key;
    for (const [k, v] of Object.entries(vars || {})) s = s.replace(`{${k}}`, v);
    return s;
  };
  function setLang(lang) {
    prefs = { ...readPrefs(), lang };
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* ignore */ }
    paint();
  }

  // ------------------------------------------------------------ server
  class NetworkError extends Error {
    constructor(message, timedOut) { super(message); this.timedOut = timedOut; }
  }
  class ApiError extends Error {
    constructor(status, message) { super(message); this.status = status; }
  }
  async function call(path, { method, body, token, timeoutMs = 12000 } = {}) {
    if (!API) throw new NetworkError("no server", false); // not set up yet: the setup screen is showing
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let res;
    try {
      res = await fetch(`${API}${path}`, {
        method: method || (body ? "POST" : "GET"),
        headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: ctrl.signal,
      });
    } catch {
      throw new NetworkError("network", ctrl.signal.aborted);
    } finally {
      clearTimeout(timer);
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, (data.error && data.error.message) || `Request failed (${res.status})`);
    return data;
  }

  const loadSession = () => {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null"); } catch { return null; }
  };
  const saveSession = (s) => {
    try { if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s)); else localStorage.removeItem(SESSION_KEY); } catch { /* ignore */ }
  };
  /** The apps a login opens. Older servers don't send the list: owner = all three, staff = Counter + Inventory. */
  const appsFor = (user) =>
    Object.keys(APPS).filter((a) => (Array.isArray(user.apps) ? user.apps : user.role === "owner" ? Object.keys(APPS) : ["counter", "inventory"]).includes(a));

  // ------------------------------------------------------------ screens
  const $ = (id) => document.getElementById(id);
  let session = null; // set while signed in
  let active = null;
  let updateVersion = null;
  let busy = false;
  let version = "";

  function show(which) {
    $("login").hidden = which !== "login";
    $("setup").hidden = which !== "setup";
    $("starting").hidden = which !== "starting";
    $("bar").hidden = which !== "bar";
    document.body.classList.toggle("is-bar", which === "bar");
    if (which === "login") setTimeout(() => ($("username").value ? $("secret") : $("username")).focus(), 30);
    if (which === "setup") setTimeout(() => $("server-url").focus(), 30);
  }

  function paint() {
    document.documentElement.dataset.theme = prefs.theme;
    document.documentElement.lang = prefs.lang;
    document.querySelectorAll("[data-t]").forEach((el) => { el.textContent = t(el.dataset.t); });
    $("login-btn").textContent = busy ? t("Signing in…") : t("Sign in");
    $("connect-btn").textContent = busy ? t("Checking…") : t("Connect");
    $("server-line").textContent = SERVER ? t("Server: {s}", { s: SERVER.replace(/^https?:\/\//, "") }) : "";
    const langs = LANGS.map((l) => `<button type="button" data-lang="${l.code}" class="${prefs.lang === l.code ? "active" : ""}">${l.short}</button>`).join("");
    $("langs").innerHTML = langs;
    $("setup-langs").innerHTML = langs;
    $("reload-btn").innerHTML = icon("refresh");
    $("reload-btn").title = t("Reload this app (F5)");
    $("reload-btn").setAttribute("aria-label", t("Reload this app (F5)"));
    $("signout-btn").innerHTML = `${icon("logout")}${t("Sign out")}`;
    $("update-btn").innerHTML = `${icon("download")}${t("Update ready — restart")}`;
    $("update-btn").hidden = !updateVersion;
    $("version").textContent = version ? t("Desktop app {v}", { v: `v${version}` }) : "";
    if (session) {
      const u = session.user;
      $("user-name").textContent = u.full_name;
      $("user-role").textContent = u.role === "owner" ? t("Owner") : t("Pharmacist / Cashier");
      $("avatar").textContent = u.full_name.split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase();
      $("tabs").innerHTML = appsFor(u).map((id, i) =>
        `<button type="button" role="tab" data-app="${id}" class="desk-tab${id === active ? " active" : ""}" aria-selected="${id === active}" title="Ctrl+${i + 1}">${icon(APPS[id].icon)}<span>${t(APPS[id].name)}</span></button>`).join("");
    }
  }

  function note(text) {
    $("login-note").hidden = !text;
    $("login-note").innerHTML = text ? `<span>${icon("info")}${text}</span>` : "";
  }
  function error(text) {
    $("login-error").hidden = !text;
    $("login-error").innerHTML = text ? `<span>${icon("warning")}${text}</span>` : "";
  }

  function enter(s) {
    const apps = appsFor(s.user);
    if (!apps.length) {
      saveSession(null);
      show("login");
      error(t("This login has no apps yet. Ask the owner to give it the Counter or Inventory in Settings → Team logins."));
      return;
    }
    session = s;
    active = apps.includes(active) ? active : apps[0];
    paint();
    show("bar");
    desktop.signedIn(apps);
  }

  function leave() {
    if (!session) return;
    session = null;
    desktop.signedOut();
    $("secret").value = "";
    error(null);
    note(null);
    show("login");
    paint();
  }

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    const username = $("username").value.trim();
    const password = $("secret").value;
    if (!username || !password) return error(t("Enter your username and password or PIN."));
    busy = true;
    error(null);
    paint();
    const slow = setTimeout(() => note(t("Starting the server… this can take up to a minute after a quiet period.")), 4000);
    try {
      const s = await call("/auth/login", { body: { username, password }, timeoutMs: 75000 });
      saveSession(s);
      enter(s);
    } catch (err) {
      $("secret").value = "";
      error(err instanceof NetworkError
        ? err.timedOut ? t("The server didn't answer in time. Check the internet and try again.") : t("Can't reach the server. Check the internet connection.")
        : err instanceof ApiError && err.status === 401 ? t("Wrong username or password.") : err.message);
    } finally {
      clearTimeout(slow);
      note(null);
      busy = false;
      paint();
    }
  }

  async function signOut() {
    const s = loadSession();
    saveSession(null);
    leave();
    if (s) await call("/auth/logout", { method: "POST", token: s.token }).catch(() => undefined);
  }

  /**
   * A saved sign-in opens the apps straight away, with or without internet.
   * It is confirmed with the server in the background (the free server may
   * still be waking up); only a real "no" (401) signs out.
   */
  async function resume(saved) {
    enter(saved);
    for (let attempt = 0; attempt < 6 && session; attempt++) {
      try {
        const r = await call("/auth/me", { token: saved.token, timeoutMs: 30000 });
        const now = loadSession();
        if (now && now.token === saved.token) saveSession({ ...now, user: r.user });
        if (session && session.token === saved.token) { session = { ...session, user: r.user }; paint(); }
        return;
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          if (session && session.token === saved.token) { saveSession(null); leave(); }
          return;
        }
        await new Promise((r) => setTimeout(r, attempt < 2 ? 3000 : 20000));
      }
    }
  }

  // ------------------------------------------------------------ this PC's server
  // Each pharmacy has its own server. The first time, this PC is told which one
  // (the address is checked and kept by desktop/main.js); after that the sign-in
  // screen shows it, with "Change" for when the pharmacy moves to another host.
  const PHARMACY_DATA = ["pm.session", "pm.catalog", "pm.shop", "pm.outbox.lock"]; // one pharmacy's saved data
  const SERVER_ERRORS = {
    empty: "Enter the server address.",
    invalid: "That doesn't look like a web address.",
    https: "Use an address that starts with https://",
    unreachable: "Can't reach that address. Check it and the internet connection.",
    timeout: "The server didn't answer in time. Check the internet and try again.",
    "not-pharmacy": "That address doesn't answer like a SEER Pharmacy server. Check it and try again.",
    "signed-in": "Sign out first.",
  };
  const WAITING = "This PC still has offline sales for its current server (waiting to be sent, or refused and not yet read at the Counter). Sign in with internet so they finish, then change the server.";

  /** Offline sales of the current server still on this PC: they must reach it (or be read) before a change. */
  function salesWaiting() {
    return ["pm.outbox", "pm.outbox.failed"].some((key) => {
      try { return (JSON.parse(localStorage.getItem(key) || "[]") || []).length > 0; } catch { return true; }
    });
  }

  function setupNote(text) {
    $("setup-note").hidden = !text;
    $("setup-note").innerHTML = text ? `<span>${icon("info")}${text}</span>` : "";
  }
  function setupError(text) {
    $("setup-error").hidden = !text;
    $("setup-error").innerHTML = text ? `<span>${icon("warning")}${text}</span>` : "";
  }

  function openSetup(changing) {
    $("server-url").value = changing ? SERVER : "";
    $("setup-cancel").hidden = !changing;
    setupError(null);
    setupNote(null);
    show("setup");
  }

  async function connect(e) {
    e.preventDefault();
    if (busy) return;
    if (SERVER && salesWaiting()) return setupError(t(WAITING));
    busy = true;
    setupError(null);
    paint();
    const slow = setTimeout(() => setupNote(t("Checking the server… this can take up to a minute if it was asleep.")), 3000);
    try {
      const r = await desktop.setServer($("server-url").value);
      if (!r.ok) return setupError(t(SERVER_ERRORS[r.reason] || SERVER_ERRORS.unreachable));
      if (r.url !== SERVER) {
        for (const key of PHARMACY_DATA) { try { localStorage.removeItem(key); } catch { /* ignore */ } }
      }
      location.reload(); // back with the new server: its sign-in, its data
    } finally {
      clearTimeout(slow);
      setupNote(null);
      busy = false;
      paint();
    }
  }

  // ------------------------------------------------------------ events
  $("login-form").addEventListener("submit", submit);
  $("setup-form").addEventListener("submit", (e) => void connect(e));
  $("setup-cancel").addEventListener("click", () => show("login"));
  $("change-server").addEventListener("click", () => {
    if (salesWaiting()) return error(t(WAITING));
    error(null);
    openSetup(true);
  });
  for (const id of ["langs", "setup-langs"]) {
    $(id).addEventListener("click", (e) => {
      const b = e.target.closest("button[data-lang]");
      if (b) setLang(b.dataset.lang);
    });
  }
  $("tabs").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-app]");
    if (b) desktop.open(b.dataset.app);
  });
  $("reload-btn").addEventListener("click", () => desktop.reload());
  $("signout-btn").addEventListener("click", () => void signOut());
  $("update-btn").addEventListener("click", () => desktop.installUpdate());
  desktop.onActive((id) => { active = id; paint(); });
  desktop.onUpdate((v) => { updateVersion = v; paint(); });

  // Sign-in, sign-out, language and theme changes made inside an app.
  window.addEventListener("storage", (e) => {
    if (e.key === null || e.key === PREFS_KEY) { prefs = readPrefs(); paint(); }
    if (e.key === null || e.key === SESSION_KEY) {
      const s = loadSession();
      if (!s) leave();
      else if (session) { session = s; paint(); }
    }
  });

  desktop.info().then((i) => { version = i.version; paint(); }).catch(() => undefined);

  // ------------------------------------------------------------ start
  paint();
  if (!SERVER) {
    openSetup(false); // a new PC: which pharmacy is it for?
  } else {
    void call("/health", { timeoutMs: 75000 }).catch(() => undefined); // wake the free server early
    const saved = loadSession();
    if (saved && saved.token && saved.user) void resume(saved);
    else show("login");
  }
})();
