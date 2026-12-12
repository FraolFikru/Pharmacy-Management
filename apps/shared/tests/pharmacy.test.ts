// A website for every pharmacy (built with VITE_CONTROL_URL): each browser is
// set up once with a pharmacy code, looked up in SEER Control, and follows its
// pharmacy when it moves to another server (pharmacy.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const CONTROL = "https://control.seer.et";
const OLD = "https://api.seer.et/p/7K2Q9XMD";
const NEW = "https://api2.seer.et/p/7K2Q9XMD";

type Reply = { status?: number; body?: unknown } | "offline";
let routes: Record<string, Reply>;
let calls: string[];
let reload: ReturnType<typeof vi.fn>;

const answer = (r: Reply) => {
  if (r === "offline") throw new TypeError("Failed to fetch");
  return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200, headers: { "Content-Type": "application/json" } });
};
const found = (apiUrl = OLD, extra: object = {}) => ({ body: { code: "7K2Q9XMD", display_code: "7K2Q-9XMD", name: "Abebe Pharmacy", status: "active", api_url: apiUrl, ...extra } });
const healthy = { body: { ok: true, dialect: "postgres", today: "2026-12-12", pharmacy: "7K2Q9XMD" } };
const settle = () => new Promise((r) => setTimeout(r, 0));
async function until(check: () => boolean) {
  for (let i = 0; i < 50 && !check(); i++) await settle();
}

beforeEach(() => {
  localStorage.clear();
  vi.resetModules();
  vi.stubEnv("DEV", false);
  vi.stubEnv("VITE_API_URL", "");
  vi.stubEnv("VITE_CONTROL_URL", CONTROL);
  routes = {};
  calls = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    calls.push(url);
    const r = routes[url];
    if (!r) return answer({ status: 404, body: { error: { code: "not_found" } } });
    return answer(r);
  }));
  reload = vi.fn();
  vi.stubGlobal("location", { ...window.location, search: "", pathname: "/", hash: "", reload, replace: vi.fn() });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  delete window.SEER_CONFIG;
  delete window.seerHasUnsavedWork;
});

const pharmacy = () => import("../src/lib/pharmacy");
const saved = () => JSON.parse(localStorage.getItem("pm.pharmacy") ?? "null");

describe("pharmacy codes", () => {
  it("are typed any way and kept one way", async () => {
    const { normalizeCode, displayCode } = await pharmacy();
    for (const typed of ["7K2Q-9XMD", "7k2q9xmd", " 7k2q 9xmd "]) expect(normalizeCode(typed)).toBe("7K2Q9XMD");
    expect(normalizeCode("betel-0001")).toBe("BETEL0001");
    for (const bad of ["", "7K2", "7K2Q/9XMD", "https://x.et"]) expect(normalizeCode(bad)).toBeNull();
    expect(displayCode("7K2Q9XMD")).toBe("7K2Q-9XMD");
  });

  it("only addresses a PC would accept are used", async () => {
    const { cleanAddress } = await pharmacy();
    expect(cleanAddress("https://api.seer.et/p/7K2Q9XMD/")).toBe("https://api.seer.et/p/7K2Q9XMD");
    expect(cleanAddress("api.seer.et/api")).toBe("https://api.seer.et");
    expect(cleanAddress("http://192.168.1.20:8000")).toBe("http://192.168.1.20:8000");
    for (const bad of ["http://api.seer.et", "javascript:alert(1)", "https://u:p@x.et", "https://x.et/?a=1", ""]) expect(cleanAddress(bad)).toBeNull();
  });
});

describe("which kind of website this is", () => {
  it("built with SEER Control's address: it asks for a pharmacy code", async () => {
    const { CONTROL: control, CHOSEN } = await pharmacy();
    const { SERVER } = await import("../src/lib/api");
    expect(control).toBe(CONTROL);
    expect(CHOSEN).toBeNull();
    expect(SERVER).toBeNull(); // main.tsx shows "Which pharmacy?"
  });

  it("built for one pharmacy, or inside the desktop app: never asks", async () => {
    vi.stubEnv("VITE_API_URL", "https://api.mypharmacy.et");
    expect((await pharmacy()).CONTROL).toBeNull();
    vi.resetModules();
    vi.stubEnv("VITE_API_URL", "");
    window.SEER_CONFIG = { apiUrl: "https://pc.example.et" };
    expect((await pharmacy()).CONTROL).toBeNull();
  });
});

describe("setting a browser up with a code", () => {
  it("looks the code up, checks the server, keeps it; the app then talks to that pharmacy", async () => {
    routes[`${CONTROL}/api/lookup/7K2Q9XMD`] = found();
    routes[`${OLD}/api/health`] = healthy;
    const { connectPharmacy } = await pharmacy();
    const r = await connectPharmacy("7k2q-9xmd");
    expect(r).toEqual({ ok: true, pharmacy: { code: "7K2Q9XMD", name: "Abebe Pharmacy", apiUrl: OLD } });
    expect(saved()).toEqual({ code: "7K2Q9XMD", name: "Abebe Pharmacy", apiUrl: OLD });

    vi.resetModules(); // the page reloads
    const { SERVER } = await import("../src/lib/api");
    expect(SERVER).toBe(OLD);
  });

  it("says why a code doesn't work, and keeps nothing", async () => {
    const { connectPharmacy } = await pharmacy();
    expect(await connectPharmacy("")).toEqual({ ok: false, reason: "code-empty" });
    expect(await connectPharmacy("7K2")).toEqual({ ok: false, reason: "code-invalid" });
    expect(calls).toHaveLength(0);

    routes[`${CONTROL}/api/lookup/ZZZZ9999`] = { status: 404, body: { error: { code: "unknown_pharmacy" } } };
    expect(await connectPharmacy("ZZZZ-9999")).toEqual({ ok: false, reason: "unknown-code" });

    routes[`${CONTROL}/api/lookup/7K2Q9XMD`] = found(OLD, { status: "suspended" });
    expect(await connectPharmacy("7K2Q-9XMD")).toEqual({ ok: false, reason: "suspended" });

    routes[`${CONTROL}/api/lookup/7K2Q9XMD`] = found("http://api.seer.et/p/7K2Q9XMD"); // never plain http
    expect(await connectPharmacy("7K2Q-9XMD")).toEqual({ ok: false, reason: "bad-lookup" });

    routes[`${CONTROL}/api/lookup/7K2Q9XMD`] = "offline";
    expect(await connectPharmacy("7K2Q-9XMD")).toEqual({ ok: false, reason: "control-unreachable" });

    routes[`${CONTROL}/api/lookup/7K2Q9XMD`] = found();
    routes[`${OLD}/api/health`] = { body: "<html>not a pharmacy</html>" };
    expect(await connectPharmacy("7K2Q-9XMD")).toEqual({ ok: false, reason: "pharmacy-not-pharmacy" });
    routes[`${OLD}/api/health`] = "offline";
    expect(await connectPharmacy("7K2Q-9XMD")).toEqual({ ok: false, reason: "pharmacy-unreachable" });

    expect(saved()).toBeNull();
  });

  it("changing the pharmacy waits for offline sales, then forgets the last one's sign-in and data", async () => {
    localStorage.setItem("pm.pharmacy", JSON.stringify({ code: "7K2Q9XMD", name: "Abebe Pharmacy", apiUrl: OLD }));
    localStorage.setItem("pm.session", JSON.stringify({ token: "t" }));
    localStorage.setItem("pm.catalog", "{}");
    localStorage.setItem("pm.receipt", JSON.stringify({ paper: "58" })); // this computer's printer: stays
    localStorage.setItem("pm.outbox", JSON.stringify([{ kind: "sale" }]));
    const { salesWaiting, forgetPharmacy } = await pharmacy();
    expect(salesWaiting()).toBe(true);
    localStorage.setItem("pm.outbox", "[]");
    expect(salesWaiting()).toBe(false);
    forgetPharmacy();
    expect(saved()).toBeNull();
    expect(localStorage.getItem("pm.session")).toBeNull();
    expect(localStorage.getItem("pm.catalog")).toBeNull();
    expect(localStorage.getItem("pm.receipt")).not.toBeNull();
  });
});

describe("following the pharmacy", () => {
  beforeEach(() => {
    localStorage.setItem("pm.pharmacy", JSON.stringify({ code: "7K2Q9XMD", name: "Abebe Pharmacy", apiUrl: OLD }));
  });

  it("moves to the pharmacy's new server when the site opens, and reloads", async () => {
    routes[`${CONTROL}/api/lookup/7K2Q9XMD`] = found(NEW);
    routes[`${NEW}/api/health`] = healthy;
    const { startFollowing } = await pharmacy();
    startFollowing();
    await until(() => reload.mock.calls.length > 0);
    expect(saved()).toEqual({ code: "7K2Q9XMD", name: "Abebe Pharmacy", apiUrl: NEW });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("waits for unsaved work (a cart with items) before reloading", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      routes[`${CONTROL}/api/lookup/7K2Q9XMD`] = found(NEW);
      routes[`${NEW}/api/health`] = healthy;
      let cart = true;
      window.seerHasUnsavedWork = () => cart;
      const { startFollowing } = await pharmacy();
      startFollowing();
      await vi.waitFor(() => expect(saved().apiUrl).toBe(NEW));
      await vi.advanceTimersByTimeAsync(15_000);
      expect(reload).not.toHaveBeenCalled();
      cart = false; // the sale went through
      await vi.advanceTimersByTimeAsync(5_000);
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stays put when the new server doesn't answer yet, or SEER Control is away", async () => {
    routes[`${CONTROL}/api/lookup/7K2Q9XMD`] = found(NEW);
    routes[`${NEW}/api/health`] = "offline";
    let mod = await pharmacy();
    mod.startFollowing();
    await until(() => calls.includes(`${NEW}/api/health`));
    await settle();
    expect(saved().apiUrl).toBe(OLD);

    vi.resetModules();
    localStorage.removeItem("pm.pharmacy.checked");
    routes[`${CONTROL}/api/lookup/7K2Q9XMD`] = "offline";
    mod = await pharmacy();
    mod.startFollowing();
    await until(() => calls.filter((c) => c.includes("/lookup/")).length === 2);
    await settle();
    expect(saved().apiUrl).toBe(OLD);
    expect(reload).not.toHaveBeenCalled();
  });

  it("asks SEER Control at most once an hour when the site opens, and keeps a new name", async () => {
    routes[`${CONTROL}/api/lookup/7K2Q9XMD`] = found(OLD, { name: "Abebe Pharmacy Betel" });
    let mod = await pharmacy();
    mod.startFollowing();
    await until(() => saved().name === "Abebe Pharmacy Betel");
    expect(reload).not.toHaveBeenCalled(); // same server: nothing to reload
    vi.resetModules();
    mod = await pharmacy();
    mod.startFollowing();
    await settle();
    expect(calls.filter((c) => c.includes("/lookup/"))).toHaveLength(1);
  });

  it("a failing server makes it look, but only if the server's own health check fails too", async () => {
    localStorage.setItem("pm.pharmacy.checked", String(Date.now() - 11 * 60_000));
    localStorage.setItem("pm.session", JSON.stringify({ token: "t", user: { id: 1, full_name: "Abebe", role: "owner", permissions: [] } }));
    routes[`${OLD}/api/health`] = "offline";
    routes[`${OLD}/api/catalog`] = "offline";
    routes[`${CONTROL}/api/lookup/7K2Q9XMD`] = found(NEW);
    routes[`${NEW}/api/health`] = healthy;
    const { api, NetworkError } = await import("../src/lib/api");
    await expect(api("/catalog")).rejects.toBeInstanceOf(NetworkError);
    await until(() => reload.mock.calls.length > 0);
    expect(saved().apiUrl).toBe(NEW);
    // and not again within 10 minutes
    await expect(api("/catalog")).rejects.toBeInstanceOf(NetworkError);
    await settle();
    expect(calls.filter((c) => c.includes("/lookup/"))).toHaveLength(1);
  });

  it("a server that answers its health check is left alone (this computer's internet, or a slow start)", async () => {
    localStorage.setItem("pm.pharmacy.checked", String(Date.now() - 11 * 60_000));
    routes[`${OLD}/api/health`] = healthy;
    routes[`${OLD}/api/catalog`] = "offline";
    const { api } = await import("../src/lib/api");
    await expect(api("/catalog")).rejects.toThrow();
    await until(() => calls.includes(`${OLD}/api/health`));
    await settle();
    expect(calls.some((c) => c.includes("/lookup/"))).toBe(false);
  });
});
