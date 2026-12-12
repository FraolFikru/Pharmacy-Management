// The pharmacy's server address on this PC: how a typed address is cleaned up
// and checked. Kept apart from main.js so it can be tested without Electron
// (node --test desktop/tests/*.test.js).
"use strict";

/** Addresses that may use plain http: this PC, and the shop's own network (a server running in the shop). */
function isLocalHost(host) {
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (h === "localhost" || h === "::1" || h.endsWith(".local")) return true;
  const ip = h.split(".").map(Number);
  if (ip.length !== 4 || ip.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  return ip[0] === 127 || ip[0] === 10 || (ip[0] === 192 && ip[1] === 168) || (ip[0] === 172 && ip[1] >= 16 && ip[1] <= 31);
}

/**
 * Clean up an address as someone types it:
 *   "api.mypharmacy.et", "https://api.mypharmacy.et/", "https://api.mypharmacy.et/api"
 *   all become "https://api.mypharmacy.et".
 * Returns { ok: true, url } or { ok: false, reason } with reason "empty", "invalid" or "https".
 */
function normalizeServer(input) {
  let s = String(input ?? "").trim();
  if (!s) return { ok: false, reason: "empty" };
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `https://${s}`;
  let u;
  try {
    u = new URL(s);
  } catch {
    return { ok: false, reason: "invalid" };
  }
  if (!u.hostname || u.username || u.password || u.search || u.hash) return { ok: false, reason: "invalid" };
  if (u.protocol !== "https:" && !(u.protocol === "http:" && isLocalHost(u.hostname))) return { ok: false, reason: "https" };
  const path = u.pathname.replace(/\/+$/, "").replace(/\/api$/i, "");
  return { ok: true, url: `${u.origin}${path}` };
}

/** True when a /api/health answer comes from a SEER Pharmacy server (not some other website). */
function isPharmacyHealth(body) {
  return !!body && typeof body === "object" && body.ok === true && typeof body.today === "string";
}

module.exports = { isLocalHost, normalizeServer, isPharmacyHealth };
