/**
 * End-to-end: real headless Chromium, a local authenticated upstream proxy, and a local target.
 * Requires a Chromium binary: PB_CHROME (defaults to /opt/pw-browsers/chromium when present).
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { Server } from "proxy-chain";

const CHROME = process.env.PB_CHROME ?? (fs.existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : "");
const skip = !CHROME && "no Chromium binary (set PB_CHROME)";

let target: http.Server;
let upstream: Server;
let targetUrl = "";
let upstreamHits = 0;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pb-e2e-"));

before(async () => {
  if (skip) return;
  target = http.createServer((req, res) => {
    if (req.url?.startsWith("/geo")) {
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify({ status: "success", query: "203.0.113.7", country: "Germany", countryCode: "DE", city: "Berlin", timezone: "Europe/Berlin", lat: 52.52, lon: 13.4 }));
    }
    if (req.url?.startsWith("/echo")) {
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify({ headers: req.headers }));
    }
    res.setHeader("content-type", "text/html");
    res.end("<!doctype html><title>t</title><p>ok</p>");
  });
  await new Promise<void>((r) => target.listen(0, "127.0.0.1", r));
  targetUrl = `http://127.0.0.1:${(target.address() as AddressInfo).port}`;

  upstream = new Server({
    port: 0,
    host: "127.0.0.1",
    prepareRequestFunction: ({ username, password }) => {
      upstreamHits++;
      return { requestAuthentication: !(username === "alice" && password === "s3cret") };
    },
  });
  await upstream.listen();

  process.env.PB_CHROME = CHROME;
  process.env.PB_CHECK_URL = `${targetUrl}/geo`;
  process.env.PB_EXTRA_ARGS = "--proxy-bypass-list=<-loopback> --no-sandbox";
});

after(async () => {
  if (skip) return;
  await upstream?.close(true);
  target?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("profiles: proxy routing, settings, WebRTC, isolation, persistence", { skip, timeout: 180_000 }, async () => {
  const { App } = await import("../src/app.ts");
  const { Store } = await import("../src/store.ts");
  const app = new App(new Store(dir));

  // import + check (authenticated proxy)
  const port = upstream.port;
  const imp = app.importProxies(`alice:s3cret@127.0.0.1:${port}\nbob:wrong@127.0.0.1:${port}\n127.0.0.1:1`);
  assert.equal(imp.added, 3);
  const results = await app.checkProxies();
  const byPort = (ok: boolean) => results.filter((r) => r.ok === ok).length;
  assert.equal(byPort(true), 1, `exactly the good proxy passes: ${JSON.stringify(results)}`);
  const good = app.store.proxies().find((p) => p.password === "s3cret")!;
  assert.equal(good.check?.exitIp, "203.0.113.7");
  const dead = app.store.proxies().find((p) => p.port === 1)!;

  const A = app.createProfile({ name: "A", proxyId: good.id, platform: "windows" });
  const B = app.createProfile({ name: "B", proxyId: null, platform: "mac" });
  assert.notEqual(A.settings.userAgent, B.settings.userAgent);

  // A through the proxy, geo-matched to the (fake) exit location
  const hitsBefore = upstreamHits;
  let s = await app.launcher.launch(A.id, { headless: true });
  assert.equal(s.exitIp, "203.0.113.7");
  let page = s.context.pages()[0] ?? (await s.context.newPage());
  await page.goto(`${targetUrl}/echo`);
  const echo = JSON.parse((await page.textContent("body"))!);
  assert.ok(upstreamHits > hitsBefore, "request went through the upstream proxy");
  assert.equal(echo.headers["user-agent"], A.settings.userAgent);
  assert.match(echo.headers["accept-language"], /^de-DE/);
  assert.equal(echo.headers["proxy-authorization"], undefined, "credentials never reach the site");
  await page.goto(`${targetUrl}/page`);
  const env = await page.evaluate(() => ({ tz: Intl.DateTimeFormat().resolvedOptions().timeZone, lang: navigator.language, sw: screen.width, dpr: devicePixelRatio, ua: navigator.userAgent }));
  assert.equal(env.tz, "Europe/Berlin");
  assert.equal(env.lang, "de-DE");
  assert.equal(env.sw, A.settings.screen.width);
  assert.equal(env.dpr, A.settings.deviceScaleFactor);
  assert.equal(env.ua, A.settings.userAgent);
  const candidates = await page.evaluate(
    () =>
      new Promise<string[]>((resolve) => {
        const out: string[] = [];
        const pc = new RTCPeerConnection({ iceServers: [] });
        pc.createDataChannel("x");
        pc.onicecandidate = (e) => (e.candidate ? out.push(e.candidate.candidate) : resolve(out));
        pc.createOffer().then((o) => pc.setLocalDescription(o));
        setTimeout(() => resolve(out), 3000);
      }),
  );
  const leaked = candidates.filter((c) => / \d{1,3}(\.\d{1,3}){3} /.test(c) && / typ host /.test(c));
  assert.deepEqual(leaked, [], `WebRTC exposed local IPs: ${candidates.join(" | ")}`);
  await page.evaluate(() => localStorage.setItem("who", "A"));
  await app.launcher.stop(A.id);

  // B: no proxy, separate storage
  const hitsMid = upstreamHits;
  s = await app.launcher.launch(B.id, { headless: true });
  page = s.context.pages()[0] ?? (await s.context.newPage());
  await page.goto(`${targetUrl}/page`);
  assert.equal(upstreamHits, hitsMid, "profile without a proxy doesn't use another profile's proxy");
  assert.equal(await page.evaluate(() => localStorage.getItem("who")), null, "storage is isolated per profile");
  assert.equal(await page.evaluate(() => navigator.userAgent), B.settings.userAgent);
  await app.launcher.stop(B.id);

  // A again: its own storage persisted
  s = await app.launcher.launch(A.id, { headless: true });
  page = s.context.pages()[0] ?? (await s.context.newPage());
  await page.goto(`${targetUrl}/page`);
  assert.equal(await page.evaluate(() => localStorage.getItem("who")), "A", "profile storage persists across launches");
  await assert.rejects(app.launcher.launch(A.id, { headless: true }), /already running/);
  await app.launcher.stop(A.id);

  // dead proxy: refuse to launch rather than open a broken window
  const D = app.createProfile({ name: "D", proxyId: dead.id });
  await assert.rejects(app.launcher.launch(D.id, { headless: true }), /proxy check failed/);
  assert.equal(app.launcher.running().length, 0);
});

test("control panel API guards", { skip, timeout: 30_000 }, async () => {
  const { App } = await import("../src/app.ts");
  const { Store } = await import("../src/store.ts");
  const { createServer } = await import("../src/server.ts");
  const srv = createServer(new App(new Store(fs.mkdtempSync(path.join(os.tmpdir(), "pb-api-")))));
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  assert.equal((await fetch(`${base}/api/status`)).status, 200);
  assert.equal((await fetch(`${base}/`)).status, 200);
  assert.equal((await fetch(`${base}/api/proxies/import`, { method: "POST", body: "{}" })).status, 403, "no x-pb header");
  const imp = await fetch(`${base}/api/proxies/import`, { method: "POST", headers: { "x-pb": "1" }, body: JSON.stringify({ text: "u:topsecret@1.2.3.4:8080" }) });
  assert.equal((await imp.json()).added, 1);
  const list = await (await fetch(`${base}/api/proxies`)).text();
  assert.ok(!list.includes("topsecret"), "API never returns proxy passwords");
  const rebound = await new Promise<number>((resolve) => {
    http.get(`${base}/api/status`, { headers: { host: "evil.example" } }, (res) => resolve(res.statusCode!));
  });
  assert.equal(rebound, 403, "DNS-rebinding Host rejected");
  srv.close();
});
