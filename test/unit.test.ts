import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseProxyLine, parseProxyList, proxyLabel, proxyUrl } from "../src/proxy.ts";
import { alignWithProxy, generateSettings, userAgentFor, validateSettings } from "../src/settings.ts";
import { Store } from "../src/store.ts";

test("proxy formats", () => {
  assert.deepEqual(parseProxyLine("1.2.3.4:8080"), { type: "http", host: "1.2.3.4", port: 8080 });
  assert.deepEqual(parseProxyLine("1.2.3.4:8080:alice:s3cr:et"), { type: "http", host: "1.2.3.4", port: 8080, username: "alice", password: "s3cr:et" });
  assert.deepEqual(parseProxyLine("alice:pw@proxy.example.com:3128"), { type: "http", host: "proxy.example.com", port: 3128, username: "alice", password: "pw" });
  assert.deepEqual(parseProxyLine("alice:pw:gate.example.com:7000", "socks5"), { type: "socks5", host: "gate.example.com", port: 7000, username: "alice", password: "pw" });
  assert.deepEqual(parseProxyLine("socks5://u:p%40ss@10.0.0.1:1080"), { type: "socks5", host: "10.0.0.1", port: 1080, username: "u", password: "p@ss" });
  assert.deepEqual(parseProxyLine("socks://10.0.0.1:1080"), { type: "socks5", host: "10.0.0.1", port: 1080 });
  assert.throws(() => parseProxyLine("ftp://1.2.3.4:21"));
  assert.throws(() => parseProxyLine("1.2.3.4:99999"));
  assert.throws(() => parseProxyLine("nonsense"));
});

test("bulk import: comments, blanks, duplicates, errors with masked secrets", () => {
  const r = parseProxyList("# list\n1.2.3.4:80\n\n1.2.3.4:80\nbad line\nu:secret@h.example.com:99999\nsocks5://a:b@5.6.7.8:1080\n");
  assert.equal(r.proxies.length, 2);
  assert.equal(r.errors.length, 2);
  assert.ok(!JSON.stringify(r.errors).includes("secret"), "passwords never echoed in errors");
});

test("proxy url / label", () => {
  const p = { type: "http" as const, host: "h", port: 1, username: "u@x", password: "p:w" };
  assert.equal(proxyUrl(p), "http://u%40x:p%3Aw@h:1");
  assert.equal(proxyLabel(p), "http://u@x:***@h:1");
});

test("settings are coherent and valid", () => {
  for (const platform of ["windows", "mac", "linux"] as const) {
    for (let seed = 0; seed < 12; seed++) {
      const s = generateSettings({ platform, chromeMajor: 153, seed });
      assert.deepEqual(validateSettings(s), [], `${platform} seed ${seed}`);
      assert.ok(s.userAgent.includes("Chrome/153.0.0.0"), "UA claims the real major version");
      assert.ok(s.viewport.height < s.screen.height);
      assert.equal(s.webrtcProxyOnly, true);
    }
  }
  assert.ok(userAgentFor("mac", 150).includes("Macintosh"));
});

test("geo follows the proxy", () => {
  const s = generateSettings({ platform: "windows", chromeMajor: 153, seed: 1, locale: "en-US", timezoneId: "UTC" });
  const a = alignWithProxy(s, { ok: true, at: "", countryCode: "DE", timezone: "Europe/Berlin", lat: 52.5, lon: 13.4 });
  assert.equal(a.timezoneId, "Europe/Berlin");
  assert.equal(a.locale, "de-DE");
  assert.equal(a.acceptLanguage, "de-DE,de;q=0.9,en-US;q=0.8,en;q=0.7");
  assert.deepEqual(a.geolocation, { latitude: 52.5, longitude: 13.4, accuracy: 5000 });
  assert.equal(alignWithProxy(s, { ok: false, at: "" }).timezoneId, "UTC", "failed check changes nothing");
});

test("store: dedupe, cascade, safe delete, owner-only file mode", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pb-"));
  const st = new Store(dir);
  const { added, duplicates } = st.addProxies(parseProxyList("1.1.1.1:80\n1.1.1.1:80\n2.2.2.2:80:u:p").proxies);
  assert.equal(added.length, 2);
  assert.equal(duplicates, 0);
  assert.equal(st.addProxies(parseProxyList("1.1.1.1:80").proxies).duplicates, 1);
  assert.equal(fs.statSync(path.join(dir, "proxies.json")).mode & 0o777, 0o600);
  const s = generateSettings({ chromeMajor: 153 });
  st.saveProfile({ id: "abcd1234", name: "x", tags: [], proxyId: added[0].id, settings: s, matchProxyGeo: true, createdAt: "" });
  fs.mkdirSync(st.userDataDir("abcd1234"), { recursive: true });
  st.removeProxy(added[0].id);
  assert.equal(st.profile("abcd1234")!.proxyId, null, "deleting a proxy detaches it from profiles");
  assert.throws(() => st.userDataDir("../etc"));
  st.removeProfile("abcd1234");
  assert.ok(!fs.existsSync(path.join(dir, "profiles", "abcd1234")));
  fs.rmSync(dir, { recursive: true, force: true });
});
