// node --test desktop/tests/*.test.js
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeServer, isPharmacyHealth, isLocalHost, normalizeCode, displayCode, healthCode, readLookup, readSaved, samePharmacy } = require("../server");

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

test("a pharmacy code is typed any way and kept one way", () => {
  for (const typed of ["7K2Q-9XMD", "7k2q9xmd", " 7k2q 9xmd ", "7K2Q--9XMD"]) assert.deepEqual(normalizeCode(typed), { ok: true, code: "7K2Q9XMD" }, typed);
  assert.deepEqual(normalizeCode("betel-0001"), { ok: true, code: "BETEL0001" }); // a code chosen by hand
  assert.equal(normalizeCode("").reason, "code-empty");
  assert.equal(normalizeCode(" - ").reason, "code-empty");
  for (const bad of ["7K2", "7K2Q/9XMD", "https://x.et", "7K2Q9XMD7K2Q9XMD7K2Q9", "ÄBCD1234"]) assert.equal(normalizeCode(bad).reason, "code-invalid", bad);
  assert.equal(displayCode("7K2Q9XMD"), "7K2Q-9XMD");
  assert.equal(displayCode("BETEL0001"), "BETEL0001");
});

test("a server for many pharmacies says which pharmacy answered", () => {
  assert.equal(healthCode({ ok: true, today: "2026-12-12", pharmacy: "7K2Q9XMD" }), "7K2Q9XMD");
  assert.equal(healthCode({ ok: true, today: "2026-12-12" }), null); // a server for one pharmacy
  assert.equal(healthCode({ ok: true, today: "2026-12-12", pharmacy: "no/way" }), null);
  assert.equal(healthCode({ ok: true, pharmacies: true }), null); // the bare server, not a pharmacy
});

test("SEER Control's answer is checked before it is trusted", () => {
  const answer = { code: "7K2Q9XMD", display_code: "7K2Q-9XMD", name: "Abebe Pharmacy", status: "active", api_url: "https://api.seer.et/p/7K2Q9XMD" };
  assert.deepEqual(readLookup(answer), { ok: true, code: "7K2Q9XMD", name: "Abebe Pharmacy", status: "active", url: "https://api.seer.et/p/7K2Q9XMD" });
  assert.equal(readLookup({ ...answer, api_url: "http://api.seer.et/p/7K2Q9XMD" }).reason, "bad-lookup"); // never plain http on the internet
  assert.equal(readLookup({ ...answer, api_url: "javascript:alert(1)" }).reason, "bad-lookup");
  assert.equal(readLookup({ ...answer, name: undefined }).reason, "bad-lookup");
  assert.equal(readLookup({ error: { code: "unknown_pharmacy" } }).reason, "bad-lookup");
  assert.equal(readLookup(null).reason, "bad-lookup");
  assert.equal(readLookup("<html>").reason, "bad-lookup");
});

test("server.json from this version and from before pharmacy codes", () => {
  assert.deepEqual(readSaved({ apiUrl: "https://pharmacy-management-0dwy.onrender.com" }),
    { apiUrl: "https://pharmacy-management-0dwy.onrender.com", code: null, name: null });
  assert.deepEqual(readSaved({ apiUrl: "https://api.seer.et/p/7K2Q9XMD", code: "7K2Q9XMD", name: "Abebe Pharmacy" }),
    { apiUrl: "https://api.seer.et/p/7K2Q9XMD", code: "7K2Q9XMD", name: "Abebe Pharmacy" });
  assert.deepEqual(readSaved({ apiUrl: "https://api.seer.et", code: "??" }), { apiUrl: "https://api.seer.et", code: null, name: null });
  for (const broken of [null, {}, { apiUrl: "" }, { apiUrl: "ftp://x" }, "text", []]) assert.equal(readSaved(broken), null);
});

test("the same pharmacy keeps its sign-in and data when its address changes", () => {
  const a = { apiUrl: "https://old.et/p/7K2Q9XMD", code: "7K2Q9XMD" };
  assert.equal(samePharmacy(a, { apiUrl: "https://new.et/p/7K2Q9XMD", code: "7K2Q9XMD" }), true); // it moved
  assert.equal(samePharmacy(a, { apiUrl: "https://old.et/p/AAAA2222", code: "AAAA2222" }), false); // another pharmacy
  assert.equal(samePharmacy({ apiUrl: "https://x.et", code: null }, { apiUrl: "https://x.et", code: null }), true);
  assert.equal(samePharmacy({ apiUrl: "https://x.et", code: null }, { apiUrl: "https://y.et", code: null }), false);
  assert.equal(samePharmacy(null, a), false); // a new PC
});
