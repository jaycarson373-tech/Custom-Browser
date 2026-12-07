/**
 * Local control panel: http://127.0.0.1:7420
 * Bound to loopback only. Mutating requests must carry `x-pb: 1` and a localhost Host header,
 * which blocks cross-site form posts and DNS-rebinding attacks from web pages.
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { App } from "./app.ts";

const PORT = Number(process.env.PB_PORT ?? 7420);
const HOST = "127.0.0.1";
const UI = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public", "index.html");

export function createServer(app = new App()) {
  const json = (res: http.ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  };
  const readBody = (req: http.IncomingMessage) =>
    new Promise<any>((resolve, reject) => {
      let s = "";
      req.on("data", (c) => {
        s += c;
        if (s.length > 2_000_000) req.destroy(new Error("body too large"));
      });
      req.on("end", () => {
        try {
          resolve(s ? JSON.parse(s) : {});
        } catch {
          reject(new Error("invalid JSON"));
        }
      });
      req.on("error", reject);
    });

  return http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://${HOST}`);
    const host = (req.headers.host ?? "").split(":")[0];
    if (!["127.0.0.1", "localhost"].includes(host)) return json(res, 403, { error: "bad host" });
    if (req.method !== "GET" && req.headers["x-pb"] !== "1") return json(res, 403, { error: "missing x-pb header" });
    try {
      const parts = url.pathname.split("/").filter(Boolean);
      if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'" });
        return res.end(fs.readFileSync(UI));
      }
      if (parts[0] !== "api") return json(res, 404, { error: "not found" });
      const [_, resource, id, action] = parts;

      if (resource === "status" && req.method === "GET") return json(res, 200, { chromeMajor: app.chromeMajor(), running: app.launcher.running(), dataDir: app.store.dir });

      if (resource === "proxies") {
        if (req.method === "GET" && !id) return json(res, 200, { proxies: app.publicProxies() });
        if (req.method === "POST" && id === "import") {
          const b = await readBody(req);
          return json(res, 200, app.importProxies(String(b.text ?? ""), b.type ?? "http"));
        }
        if (req.method === "POST" && id === "check") {
          const b = await readBody(req);
          return json(res, 200, { results: await app.checkProxies(Array.isArray(b.ids) ? b.ids : undefined) });
        }
        if (req.method === "DELETE" && id) {
          app.store.removeProxy(id);
          return json(res, 200, { ok: true });
        }
      }

      if (resource === "profiles") {
        if (req.method === "GET" && !id) return json(res, 200, { profiles: app.store.profiles().map((p) => ({ ...p, running: app.launcher.isRunning(p.id) })) });
        if (req.method === "POST" && !id) return json(res, 200, app.createProfile(await readBody(req)));
        if (req.method === "POST" && id === "bulk") return json(res, 200, app.bulkCreate(await readBody(req)));
        if (req.method === "PATCH" && id && !action) return json(res, 200, app.updateProfile(id, await readBody(req)));
        if (req.method === "DELETE" && id) {
          await app.deleteProfile(id);
          return json(res, 200, { ok: true });
        }
        if (req.method === "POST" && id && action === "regenerate") return json(res, 200, app.regenerateSettings(id, (await readBody(req)).platform));
        if (req.method === "POST" && id && action === "launch") {
          const b = await readBody(req);
          const s = await app.launcher.launch(id, { headless: b.headless === true });
          return json(res, 200, { profileId: s.profileId, exitIp: s.exitIp, startedAt: s.startedAt });
        }
        if (req.method === "POST" && id && action === "stop") return json(res, 200, { stopped: await app.launcher.stop(id) });
      }
      return json(res, 404, { error: "not found" });
    } catch (e) {
      return json(res, 400, { error: (e as Error).message });
    }
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const app = new App();
  const server = createServer(app);
  server.listen(PORT, HOST, () => console.log(`profile-browser control panel → http://${HOST}:${PORT}  (data: ${app.store.dir})`));
  const shutdown = async () => {
    await app.launcher.stopAll();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
