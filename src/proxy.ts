/**
 * Proxy import, normalization and health checks.
 *
 * Accepted line formats (one per line, blank lines and # comments ignored):
 *   host:port
 *   host:port:user:pass
 *   user:pass@host:port
 *   user:pass:host:port            (only when the last field is a port and the 3rd isn't)
 *   http://user:pass@host:port     (also https://, socks5://, socks4://, socks://)
 * A default type (http/socks5) applies to lines without a scheme.
 */
import http from "node:http";
import crypto from "node:crypto";
import { Server } from "proxy-chain";
import type { ProxyCheck, ProxyRecord, ProxyType } from "./types.ts";

export interface ParseResult {
  proxies: Omit<ProxyRecord, "id" | "createdAt">[];
  errors: { line: number; text: string; error: string }[];
}

const isPort = (s: string) => /^\d{1,5}$/.test(s) && Number(s) > 0 && Number(s) < 65536;
const isHost = (s: string) => /^[a-zA-Z0-9.-]+$/.test(s) && s.length <= 253 && !isPort(s);

export function parseProxyLine(raw: string, defaultType: ProxyType = "http"): Omit<ProxyRecord, "id" | "createdAt"> {
  const line = raw.trim();
  const scheme = /^([a-z0-9]+):\/\//i.exec(line);
  if (scheme) {
    let type = scheme[1].toLowerCase();
    if (type === "socks") type = "socks5";
    if (!["http", "https", "socks5", "socks4"].includes(type)) throw new Error(`unsupported scheme ${type}`);
    const u = new URL(line.replace(/^socks:\/\//i, "socks5://"));
    if (!u.hostname || !isPort(u.port)) throw new Error("missing host or port");
    return {
      type: type as ProxyType,
      host: u.hostname,
      port: Number(u.port),
      ...(u.username ? { username: decodeURIComponent(u.username), password: decodeURIComponent(u.password) } : {}),
    };
  }
  if (line.includes("@")) {
    const at = line.lastIndexOf("@");
    const [user, ...passParts] = line.slice(0, at).split(":");
    const [host, port] = line.slice(at + 1).split(":");
    if (!isHost(host) || !isPort(port) || !user) throw new Error("expected user:pass@host:port");
    return { type: defaultType, host, port: Number(port), username: user, password: passParts.join(":") };
  }
  const p = line.split(":");
  if (p.length === 2 && isHost(p[0]) && isPort(p[1])) return { type: defaultType, host: p[0], port: Number(p[1]) };
  if (p.length >= 4 && isHost(p[0]) && isPort(p[1])) return { type: defaultType, host: p[0], port: Number(p[1]), username: p[2], password: p.slice(3).join(":") };
  if (p.length === 4 && isHost(p[2]) && isPort(p[3])) return { type: defaultType, host: p[2], port: Number(p[3]), username: p[0], password: p[1] };
  throw new Error("unrecognized format");
}

export function parseProxyList(text: string, defaultType: ProxyType = "http"): ParseResult {
  const out: ParseResult = { proxies: [], errors: [] };
  const seen = new Set<string>();
  text.split(/\r?\n/).forEach((raw, i) => {
    const t = raw.trim();
    if (!t || t.startsWith("#")) return;
    try {
      const p = parseProxyLine(t, defaultType);
      const key = proxyKey(p);
      if (seen.has(key)) return;
      seen.add(key);
      out.proxies.push(p);
    } catch (e) {
      out.errors.push({ line: i + 1, text: t.replace(/:[^:@]*@/, ":***@"), error: (e as Error).message });
    }
  });
  return out;
}

export const proxyKey = (p: Pick<ProxyRecord, "type" | "host" | "port" | "username">) => `${p.type}://${p.username ?? ""}@${p.host}:${p.port}`;

export function proxyUrl(p: Pick<ProxyRecord, "type" | "host" | "port" | "username" | "password">): string {
  const auth = p.username ? `${encodeURIComponent(p.username)}:${encodeURIComponent(p.password ?? "")}@` : "";
  return `${p.type}://${auth}${p.host}:${p.port}`;
}

/** Display-safe form (password masked). */
export function proxyLabel(p: Pick<ProxyRecord, "type" | "host" | "port" | "username">): string {
  return `${p.type}://${p.username ? `${p.username}:***@` : ""}${p.host}:${p.port}`;
}

export const newId = () => crypto.randomBytes(6).toString("base64url");

/**
 * Every profile/check goes through a local relay (proxy-chain) on 127.0.0.1 that forwards to the
 * upstream proxy. Chromium can't do authenticated proxies or SOCKS auth natively; the relay
 * handles http/https/socks4/socks5 with or without credentials the same way, and the
 * credentials never reach the browser process.
 */
export async function startRelay(p: Pick<ProxyRecord, "type" | "host" | "port" | "username" | "password">): Promise<{ server: string; close: () => Promise<void> }> {
  const upstreamProxyUrl = proxyUrl(p);
  const relay = new Server({
    port: 0,
    host: "127.0.0.1",
    prepareRequestFunction: () => ({ requestAuthentication: false, upstreamProxyUrl }),
  });
  relay.on("requestFailed", () => {}); // upstream errors surface to the browser as connection errors
  await relay.listen();
  return { server: `http://127.0.0.1:${relay.port}`, close: () => relay.close(true) };
}

/** HTTP GET through a local HTTP proxy (absolute-URI request). */
function getViaHttpProxy(proxyServer: string, target: string, timeoutMs: number): Promise<string> {
  const proxy = new URL(proxyServer);
  return new Promise((resolve, reject) => {
    const req = http.request({ host: proxy.hostname, port: Number(proxy.port), method: "GET", path: target, headers: { Host: new URL(target).host }, timeout: timeoutMs }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (body += c).length > 100_000 && req.destroy(new Error("response too large")));
      res.on("end", () => (res.statusCode && res.statusCode < 400 ? resolve(body) : reject(new Error(`HTTP ${res.statusCode}`))));
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end();
  });
}

/** Default geo endpoint (plain HTTP, no key). Override with PB_CHECK_URL. Must return ip-api-style JSON. */
export const CHECK_URL = process.env.PB_CHECK_URL ?? "http://ip-api.com/json/?fields=status,message,query,country,countryCode,city,timezone,lat,lon";

export async function checkProxy(p: ProxyRecord, timeoutMs = 12_000): Promise<ProxyCheck> {
  const at = new Date().toISOString();
  let relay: Awaited<ReturnType<typeof startRelay>> | null = null;
  try {
    relay = await startRelay(p);
    const t0 = Date.now();
    const body = await getViaHttpProxy(relay.server, CHECK_URL, timeoutMs);
    const latencyMs = Date.now() - t0;
    const j = JSON.parse(body) as Record<string, any>;
    if (j.status && j.status !== "success") return { ok: false, at, latencyMs, error: j.message ?? "geo lookup failed" };
    return { ok: true, at, latencyMs, exitIp: j.query ?? j.ip, country: j.country, countryCode: j.countryCode, city: j.city, timezone: j.timezone, lat: j.lat, lon: j.lon };
  } catch (e) {
    return { ok: false, at, error: (e as Error).message };
  } finally {
    await relay?.close().catch(() => {});
  }
}
