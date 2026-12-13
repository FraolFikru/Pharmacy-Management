// Which server an app talks to (api.ts). Each pharmacy has its own server, so
// there is no built-in address: a published app without one must not call out.
import { afterEach, describe, expect, it, vi } from "vitest";
import { serverAddress } from "../src/lib/api";

describe("which server an app talks to", () => {
  it("the desktop PC's saved address comes first", () => {
    expect(serverAddress("https://pc.example.et", "https://built.example.et", "https://chosen.example.et", false)).toBe("https://pc.example.et");
  });

  it("a website for one pharmacy uses the address it was built with", () => {
    expect(serverAddress(undefined, "https://built.example.et/", undefined, false)).toBe("https://built.example.et");
    expect(serverAddress(null, " https://built.example.et// ", null, false)).toBe("https://built.example.et");
    expect(serverAddress(undefined, "https://built.example.et", "https://chosen.example.et", false)).toBe("https://built.example.et");
  });

  it("a website for every pharmacy uses the pharmacy this browser was set up for", () => {
    expect(serverAddress(undefined, undefined, "https://api.seer.et/p/7K2Q9XMD", false)).toBe("https://api.seer.et/p/7K2Q9XMD");
  });

  it("development uses the page's own address (Vite passes /api on)", () => {
    expect(serverAddress(undefined, undefined, undefined, true)).toBe("");
    expect(serverAddress(undefined, "", null, true)).toBe("");
  });

  it("a published app with no address has no server at all", () => {
    expect(serverAddress(undefined, undefined, undefined, false)).toBeNull();
    expect(serverAddress(null, "  ", null, false)).toBeNull();
  });
});

describe("a published app with no server", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.resetModules();
    localStorage.clear();
  });

  it("never calls out, and a sale is refused instead of waiting in the offline queue", async () => {
    vi.resetModules();
    vi.stubEnv("DEV", false);
    vi.stubEnv("VITE_API_URL", "");
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    localStorage.setItem("pm.session", JSON.stringify({ token: "t", user: { id: 2, full_name: "Dawit", role: "staff", permissions: ["pos.sell"] } }));

    const { api, SERVER } = await import("../src/lib/api");
    expect(SERVER).toBeNull();
    await expect(api("/catalog")).rejects.toThrow("isn't connected to a pharmacy server");

    const live = await import("../src/lib/live");
    const sale = { items: [{ product_id: 1, sell_mode: "unit", qty: 1 }], payment_method: "cash" };
    await expect(live.send("sale", sale, { total: 3500, summary: "1 × Panadol", cashier: "Dawit" })).rejects.toThrow();
    expect(live.liveStore.get().pending).toHaveLength(0);
    expect(localStorage.getItem("pm.outbox")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("the desktop app's saved address is used even without one built in", async () => {
    vi.resetModules();
    vi.stubEnv("DEV", false);
    vi.stubEnv("VITE_API_URL", "");
    window.SEER_CONFIG = { apiUrl: "https://pharmacy1.example.et/" };
    try {
      const { SERVER } = await import("../src/lib/api");
      expect(SERVER).toBe("https://pharmacy1.example.et");
    } finally {
      delete window.SEER_CONFIG;
    }
  });
});
