/**
 * Local JSON store. Data dir layout ($PB_DATA, default ./data):
 *   proxies.json            proxy list (contains credentials → file mode 600)
 *   profiles.json           profile definitions
 *   profiles/<id>/          Chromium user-data dir (cookies, storage, cache) — one per profile
 * Writes are atomic (temp file + rename).
 */
import fs from "node:fs";
import path from "node:path";
import { newId, proxyKey } from "./proxy.ts";
import type { Profile, ProxyRecord } from "./types.ts";

export class Store {
  readonly dir: string;
  constructor(dir = process.env.PB_DATA ?? path.resolve("data")) {
    this.dir = dir;
    fs.mkdirSync(path.join(dir, "profiles"), { recursive: true, mode: 0o700 });
  }

  private read<T>(file: string, fallback: T): T {
    try {
      return JSON.parse(fs.readFileSync(path.join(this.dir, file), "utf8")) as T;
    } catch {
      return fallback;
    }
  }
  private write(file: string, data: unknown) {
    const target = path.join(this.dir, file);
    const tmp = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, target);
  }

  // ── proxies ──
  proxies(): ProxyRecord[] {
    return this.read<ProxyRecord[]>("proxies.json", []);
  }
  proxy(id: string): ProxyRecord | undefined {
    return this.proxies().find((p) => p.id === id);
  }
  addProxies(list: Omit<ProxyRecord, "id" | "createdAt">[]): { added: ProxyRecord[]; duplicates: number } {
    const all = this.proxies();
    const keys = new Set(all.map(proxyKey));
    const added: ProxyRecord[] = [];
    let duplicates = 0;
    for (const p of list) {
      if (keys.has(proxyKey(p))) {
        duplicates++;
        continue;
      }
      const rec = { ...p, id: newId(), createdAt: new Date().toISOString() };
      keys.add(proxyKey(rec));
      all.push(rec);
      added.push(rec);
    }
    this.write("proxies.json", all);
    return { added, duplicates };
  }
  updateProxy(id: string, patch: Partial<ProxyRecord>) {
    const all = this.proxies();
    const i = all.findIndex((p) => p.id === id);
    if (i < 0) throw new Error("proxy not found");
    all[i] = { ...all[i], ...patch, id };
    this.write("proxies.json", all);
    return all[i];
  }
  removeProxy(id: string) {
    this.write("proxies.json", this.proxies().filter((p) => p.id !== id));
    const profiles = this.profiles().map((pr) => (pr.proxyId === id ? { ...pr, proxyId: null } : pr));
    this.write("profiles.json", profiles);
  }

  // ── profiles ──
  profiles(): Profile[] {
    return this.read<Profile[]>("profiles.json", []);
  }
  profile(id: string): Profile | undefined {
    return this.profiles().find((p) => p.id === id);
  }
  saveProfile(p: Profile) {
    const all = this.profiles();
    const i = all.findIndex((x) => x.id === p.id);
    if (i >= 0) all[i] = p;
    else all.push(p);
    this.write("profiles.json", all);
    return p;
  }
  removeProfile(id: string, deleteData = true) {
    this.write("profiles.json", this.profiles().filter((p) => p.id !== id));
    if (deleteData) {
      const dir = this.userDataDir(id);
      // only ever delete inside our own profiles directory
      if (path.dirname(dir) === path.join(this.dir, "profiles")) fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  userDataDir(id: string): string {
    if (!/^[A-Za-z0-9_-]{4,32}$/.test(id)) throw new Error("bad profile id");
    return path.join(this.dir, "profiles", id);
  }
}
