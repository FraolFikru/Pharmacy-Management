// node --test desktop/tests/*.test.js
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeServer, isPharmacyHealth, isLocalHost } = require("../server");

test("a typed address becomes a clean https address", () => {
  for (const typed of ["api.mypharmacy.et", " https://api.mypharmacy.et/ ", "https://api.mypharmacy.et/api", "HTTPS://api.mypharmacy.et/api/"]) {
    assert.deepEqual(normalizeServer(typed), { ok: true, url: "https://api.mypharmacy.et" }, typed);
  }
});

test("a server under a path keeps the path", () => {
  assert.deepEqual(normalizeServer("https://host.et/shop1/"), { ok: true, url: "https://host.et/shop1" });
  assert.deepEqual(normalizeServer("https://host.et/shop1/api"), { ok: true, url: "https://host.et/shop1" });
});

test("plain http only on this PC or the shop's own network", () => {
  assert.equal(normalizeServer("http://api.mypharmacy.et").reason, "https");
  assert.deepEqual(normalizeServer("http://localhost:8000"), { ok: true, url: "http://localhost:8000" });
  assert.deepEqual(normalizeServer("http://192.168.1.20:8000/"), { ok: true, url: "http://192.168.1.20:8000" });
  assert.deepEqual(normalizeServer("http://shop-pc.local:8000"), { ok: true, url: "http://shop-pc.local:8000" });
  assert.equal(normalizeServer("http://8.8.8.8").reason, "https");
});

test("nonsense, other schemes, logins and queries are refused", () => {
  assert.equal(normalizeServer("").reason, "empty");
  assert.equal(normalizeServer("   ").reason, "empty");
  assert.equal(normalizeServer("https://").reason, "invalid");
  assert.equal(normalizeServer("ftp://api.mypharmacy.et").reason, "https");
  assert.equal(normalizeServer("javascript://x").reason, "https");
  assert.equal(normalizeServer("https://user:pw@api.mypharmacy.et").reason, "invalid");
  assert.equal(normalizeServer("https://api.mypharmacy.et/?x=1").reason, "invalid");
});

test("only a SEER Pharmacy health answer counts", () => {
  assert.equal(isPharmacyHealth({ ok: true, dialect: "postgres", today: "2026-12-12" }), true);
  assert.equal(isPharmacyHealth({ ok: true }), false);
  assert.equal(isPharmacyHealth({ status: "ok" }), false);
  assert.equal(isPharmacyHealth(null), false);
  assert.equal(isPharmacyHealth("<html>"), false);
});

test("local network addresses", () => {
  for (const h of ["localhost", "127.0.0.1", "10.0.0.5", "172.16.0.1", "172.31.255.255", "192.168.0.10", "[::1]", "pc.local"]) assert.equal(isLocalHost(h), true, h);
  for (const h of ["172.32.0.1", "8.8.8.8", "api.mypharmacy.et", "192.169.0.1"]) assert.equal(isLocalHost(h), false, h);
});
