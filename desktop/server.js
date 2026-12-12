// The pharmacy's server on this PC: how a typed address or pharmacy code is
// cleaned up and checked, and how SEER Control's answers are read. Kept apart
// from main.js so it can be tested without Electron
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

/**
 * A pharmacy code as someone types it: "7k2q 9xmd", "7K2Q-9XMD" -> "7K2Q9XMD" (the same rule as
 * the pharmacy server and SEER Control). Returns { ok: true, code } or { ok: false, reason }
 * with reason "code-empty" or "code-invalid".
 */
function normalizeCode(input) {
  const s = String(input ?? "").replace(/[\s-]/g, "").toUpperCase();
  if (!s) return { ok: false, reason: "code-empty" };
  return /^[A-Z0-9]{4,20}$/.test(s) ? { ok: true, code: s } : { ok: false, reason: "code-invalid" };
}

/** "7K2Q9XMD" -> "7K2Q-9XMD", how a code is shown and printed. */
const displayCode = (code) => (code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code);

/** The pharmacy code a health answer names (servers for many pharmacies say which one answered), or null. */
function healthCode(body) {
  if (!isPharmacyHealth(body) || typeof body.pharmacy !== "string") return null;
  const c = normalizeCode(body.pharmacy);
  return c.ok ? c.code : null;
}

/**
 * SEER Control's answer to "where does the pharmacy with this code live?"
 * ({ code, name, status, api_url }). The address must be one this PC would accept if typed.
 * Returns { ok: true, code, name, status, url } or { ok: false, reason: "bad-lookup" }.
 */
function readLookup(body) {
  if (!body || typeof body !== "object") return { ok: false, reason: "bad-lookup" };
  const code = normalizeCode(body.code);
  const where = normalizeServer(body.api_url);
  if (!code.ok || !where.ok || typeof body.name !== "string" || typeof body.status !== "string") return { ok: false, reason: "bad-lookup" };
  return { ok: true, code: code.code, name: body.name.trim().slice(0, 120), status: body.status, url: where.url };
}

/**
 * What server.json holds: { apiUrl, code?, name? }. Copies from before pharmacy codes
 * saved only { apiUrl }. Returns null when there is nothing usable (a new PC).
 */
function readSaved(json) {
  if (!json || typeof json !== "object") return null;
  const where = normalizeServer(json.apiUrl);
  if (!where.ok) return null;
  const code = json.code ? normalizeCode(json.code) : null;
  return {
    apiUrl: where.url,
    code: code && code.ok ? code.code : null,
    name: code && code.ok && typeof json.name === "string" ? json.name.slice(0, 120) : null,
  };
}

/** Two setups are the same pharmacy (its saved sign-in and data stay) when their codes match, or, without codes, their addresses. */
function samePharmacy(a, b) {
  if (!a || !b) return false;
  return a.code && b.code ? a.code === b.code : a.apiUrl === b.apiUrl;
}

module.exports = { isLocalHost, normalizeServer, isPharmacyHealth, normalizeCode, displayCode, healthCode, readLookup, readSaved, samePharmacy };
