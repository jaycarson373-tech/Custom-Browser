/** Operations shared by the HTTP API and the CLI. */
import { checkProxy, newId, parseProxyList, proxyLabel } from "./proxy.ts";
import { generateSettings, validateSettings, type Platform } from "./settings.ts";
import { Store } from "./store.ts";
import { Launcher, browserMajor, newProfile } from "./launcher.ts";
import type { BrowserSettings, Profile, ProxyRecord, ProxyType } from "./types.ts";

export class App {
  readonly store: Store;
  readonly launcher: Launcher;
  private major: number | null = null;
  constructor(store = new Store()) {
    this.store = store;
    this.launcher = new Launcher(store);
  }
  chromeMajor() {
    return (this.major ??= browserMajor());
  }

  /** Proxies without passwords, safe to show in a UI. */
  publicProxies() {
    return this.store.proxies().map(({ password, ...p }) => ({ ...p, hasPassword: !!password, label: p.label ?? proxyLabel(p) }));
  }

  importProxies(text: string, defaultType: ProxyType = "http") {
    const parsed = parseProxyList(text, defaultType);
    const { added, duplicates } = this.store.addProxies(parsed.proxies);
    return { added: added.length, duplicates, errors: parsed.errors };
  }

  async checkProxies(ids?: string[], concurrency = 8) {
    const list = this.store.proxies().filter((p) => !ids || ids.includes(p.id));
    const results: { id: string; ok: boolean; exitIp?: string; country?: string; latencyMs?: number; error?: string }[] = [];
    let i = 0;
    await Promise.all(
      Array.from({ length: Math.min(concurrency, list.length) }, async () => {
        while (i < list.length) {
          const p = list[i++];
          const check = await checkProxy(p);
          this.store.updateProxy(p.id, { check });
          results.push({ id: p.id, ok: check.ok, exitIp: check.exitIp, country: check.countryCode, latencyMs: check.latencyMs, error: check.error });
        }
      }),
    );
    return results;
  }

  createProfile(o: { name: string; proxyId?: string | null; platform?: Platform; locale?: string; timezoneId?: string; matchProxyGeo?: boolean; startUrl?: string; tags?: string[]; notes?: string }): Profile {
    if (!o.name?.trim()) throw new Error("name is required");
    if (o.proxyId && !this.store.proxy(o.proxyId)) throw new Error("proxy not found");
    const proxy = o.proxyId ? this.store.proxy(o.proxyId) : undefined;
    const settings = generateSettings({ platform: o.platform, chromeMajor: this.chromeMajor(), locale: o.locale, timezoneId: o.timezoneId ?? proxy?.check?.timezone });
    const errors = validateSettings(settings);
    if (errors.length) throw new Error(errors.join("; "));
    return this.store.saveProfile(
      newProfile({ id: newId(), name: o.name.trim().slice(0, 80), proxyId: o.proxyId ?? null, settings, matchProxyGeo: o.matchProxyGeo ?? true, startUrl: o.startUrl, tags: o.tags ?? [], notes: o.notes }),
    );
  }

  /** Create N profiles, assigning healthy unassigned proxies one-to-one (never sharing a proxy between profiles). */
  bulkCreate(o: { count: number; prefix: string; platform?: Platform }) {
    if (!(o.count >= 1 && o.count <= 200)) throw new Error("count must be 1–200");
    const used = new Set(this.store.profiles().map((p) => p.proxyId).filter(Boolean));
    const free = this.store.proxies().filter((p) => p.check?.ok && !used.has(p.id));
    const created: Profile[] = [];
    for (let k = 0; k < o.count; k++) {
      const proxy: ProxyRecord | undefined = free[k];
      created.push(this.createProfile({ name: `${o.prefix} ${k + 1}`, proxyId: proxy?.id ?? null, platform: o.platform }));
    }
    return { created: created.length, withoutProxy: created.filter((p) => !p.proxyId).length, profiles: created };
  }

  updateProfile(id: string, patch: Partial<Pick<Profile, "name" | "proxyId" | "matchProxyGeo" | "startUrl" | "tags" | "notes">> & { settings?: Partial<BrowserSettings> }) {
    const p = this.store.profile(id);
    if (!p) throw new Error("profile not found");
    if (this.launcher.isRunning(id)) throw new Error("stop the profile before editing it");
    if (patch.proxyId && !this.store.proxy(patch.proxyId)) throw new Error("proxy not found");
    const settings = { ...p.settings, ...(patch.settings ?? {}) };
    const errors = validateSettings(settings);
    if (errors.length) throw new Error(errors.join("; "));
    const { settings: _s, ...rest } = patch;
    return this.store.saveProfile({ ...p, ...rest, settings });
  }

  regenerateSettings(id: string, platform?: Platform) {
    const p = this.store.profile(id);
    if (!p) throw new Error("profile not found");
    const settings = generateSettings({ platform, chromeMajor: this.chromeMajor(), locale: p.settings.locale, timezoneId: p.settings.timezoneId });
    return this.store.saveProfile({ ...p, settings });
  }

  async deleteProfile(id: string) {
    await this.launcher.stop(id);
    this.store.removeProfile(id, true);
  }
}
