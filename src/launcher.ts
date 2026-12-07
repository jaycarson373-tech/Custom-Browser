/**
 * Launches each profile as its own persistent Chromium context:
 *   - its own user-data dir (cookies, localStorage, IndexedDB, cache, extensions, history)
 *   - its own proxy, through a local relay that holds the credentials
 *   - its own settings (UA, locale/Accept-Language, timezone, viewport/screen, scale, color scheme, geolocation)
 *   - WebRTC restricted to proxied connections so the real IP doesn't leak around the proxy
 */
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { chromium, type BrowserContext } from "playwright-core";
import { checkProxy, startRelay } from "./proxy.ts";
import { alignWithProxy } from "./settings.ts";
import type { Store } from "./store.ts";
import type { Profile } from "./types.ts";

export interface Session {
  profileId: string;
  context: BrowserContext;
  proxyServer: string | null;
  startedAt: string;
  exitIp?: string;
  closeRelay: () => Promise<void>;
}

/** Chromium/Chrome executable: $PB_CHROME, else Playwright's bundled browser. */
export function browserPath(): string | undefined {
  const env = process.env.PB_CHROME;
  if (env) {
    if (!fs.existsSync(env)) throw new Error(`PB_CHROME not found: ${env}`);
    return env;
  }
  return undefined; // playwright-core resolves its installed chromium (npx playwright install chromium)
}

/** Major version of the browser that will actually run, so the UA never claims a different Chrome. */
export function browserMajor(): number {
  const exe = browserPath() ?? chromium.executablePath();
  try {
    const v = execFileSync(exe, ["--version"], { encoding: "utf8", timeout: 10_000 });
    const m = /(\d+)\.\d+\.\d+/.exec(v);
    if (m) return Number(m[1]);
  } catch {}
  return 140;
}

export class Launcher {
  private sessions = new Map<string, Session>();
  private store: Store;
  constructor(store: Store) {
    this.store = store;
  }

  running(): { profileId: string; startedAt: string; proxyServer: string | null; exitIp?: string }[] {
    return [...this.sessions.values()].map(({ profileId, startedAt, proxyServer, exitIp }) => ({ profileId, startedAt, proxyServer, exitIp }));
  }

  isRunning(id: string) {
    return this.sessions.has(id);
  }

  async launch(profileId: string, opts: { headless?: boolean } = {}): Promise<Session> {
    if (this.sessions.has(profileId)) throw new Error("profile already running");
    const profile = this.store.profile(profileId);
    if (!profile) throw new Error("profile not found");

    let settings = profile.settings;
    let relay: { server: string; close: () => Promise<void> } | null = null;
    let exitIp: string | undefined;
    if (profile.proxyId) {
      const proxy = this.store.proxy(profile.proxyId);
      if (!proxy) throw new Error("assigned proxy no longer exists");
      // Fresh check on launch: refuse to open a profile on a dead proxy (it would fall back to nothing, not to your IP,
      // but a clear error is better than a broken window).
      const check = await checkProxy(proxy);
      this.store.updateProxy(proxy.id, { check });
      if (!check.ok) throw new Error(`proxy check failed: ${check.error}`);
      exitIp = check.exitIp;
      if (profile.matchProxyGeo) settings = alignWithProxy(settings, check);
      relay = await startRelay(proxy);
    }

    const args = [`--lang=${settings.locale}`, `--window-size=${settings.viewport.width},${settings.viewport.height + 80}`];
    if (settings.webrtcProxyOnly) args.push("--force-webrtc-ip-handling-policy=disable_non_proxied_udp", "--webrtc-ip-handling-policy=disable_non_proxied_udp");
    // Extra Chromium flags for all profiles, e.g. PB_EXTRA_ARGS="--proxy-bypass-list=<-loopback>" (space-separated).
    if (process.env.PB_EXTRA_ARGS) args.push(...process.env.PB_EXTRA_ARGS.split(" ").filter(Boolean));

    let context: BrowserContext;
    try {
      context = await chromium.launchPersistentContext(this.store.userDataDir(profileId), {
        executablePath: browserPath(),
        headless: opts.headless ?? false,
        proxy: relay ? { server: relay.server } : undefined,
        userAgent: settings.userAgent,
        locale: settings.locale,
        timezoneId: settings.timezoneId,
        viewport: settings.viewport,
        screen: settings.screen,
        deviceScaleFactor: settings.deviceScaleFactor,
        colorScheme: settings.colorScheme,
        geolocation: settings.geolocation,
        permissions: settings.geolocation ? ["geolocation"] : [],
        extraHTTPHeaders: { "Accept-Language": settings.acceptLanguage },
        args,
      });
    } catch (e) {
      await relay?.close();
      throw e;
    }

    const session: Session = { profileId, context, proxyServer: relay?.server ?? null, startedAt: new Date().toISOString(), exitIp, closeRelay: relay?.close ?? (async () => {}) };
    this.sessions.set(profileId, session);
    context.on("close", () => {
      this.sessions.delete(profileId);
      void session.closeRelay();
    });
    this.store.saveProfile({ ...profile, lastLaunchedAt: session.startedAt });

    const page = context.pages()[0] ?? (await context.newPage());
    if (profile.startUrl) await page.goto(profile.startUrl).catch(() => {});
    return session;
  }

  async stop(profileId: string) {
    const s = this.sessions.get(profileId);
    if (!s) return false;
    await s.context.close().catch(() => {});
    this.sessions.delete(profileId);
    await s.closeRelay().catch(() => {});
    return true;
  }

  async stopAll() {
    await Promise.all([...this.sessions.keys()].map((id) => this.stop(id)));
  }
}

export function newProfile(p: Omit<Profile, "createdAt">): Profile {
  return { ...p, createdAt: new Date().toISOString() };
}
