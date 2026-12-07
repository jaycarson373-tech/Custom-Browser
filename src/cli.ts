/**
 * pb — command line for the same store the control panel uses.
 *
 *   pb proxy import <file|-> [--type http|socks5]
 *   pb proxy list
 *   pb proxy check [id...]
 *   pb proxy rm <id>
 *   pb profile create <name> [--proxy <id>] [--platform windows|mac|linux] [--no-geo] [--url <start url>]
 *   pb profile bulk <count> [--prefix Name] [--platform …]     (one healthy proxy per profile)
 *   pb profile list
 *   pb profile show <id>
 *   pb profile rm <id>
 *   pb open <profileId> [--headless]                           (runs until the window is closed / Ctrl-C)
 */
import fs from "node:fs";
import { parseArgs } from "node:util";
import { App } from "./app.ts";
import type { Platform } from "./settings.ts";

const app = new App();
const { values: v, positionals: [group, cmd, ...rest] } = parseArgs({
  allowPositionals: true,
  options: {
    type: { type: "string", default: "http" },
    proxy: { type: "string" },
    platform: { type: "string" },
    prefix: { type: "string", default: "Profile" },
    url: { type: "string" },
    "no-geo": { type: "boolean", default: false },
    headless: { type: "boolean", default: false },
  },
});

const table = (rows: Record<string, unknown>[]) => (rows.length ? console.table(rows) : console.log("(none)"));

async function main() {
  if (group === "proxy") {
    if (cmd === "import") {
      const src = rest[0] ?? "-";
      const text = src === "-" ? fs.readFileSync(0, "utf8") : fs.readFileSync(src, "utf8");
      const r = app.importProxies(text, v.type as never);
      console.log(`imported ${r.added}, skipped ${r.duplicates} duplicates, ${r.errors.length} errors`);
      for (const e of r.errors) console.log(`  line ${e.line}: ${e.error}  (${e.text})`);
      return;
    }
    if (cmd === "list") return table(app.publicProxies().map((p) => ({ id: p.id, proxy: p.label, ok: p.check?.ok ?? "", ip: p.check?.exitIp ?? "", geo: p.check?.countryCode ?? "", ms: p.check?.latencyMs ?? "" })));
    if (cmd === "check") return table(await app.checkProxies(rest.length ? rest : undefined));
    if (cmd === "rm") return app.store.removeProxy(rest[0]);
  }
  if (group === "profile") {
    if (cmd === "create") {
      const p = app.createProfile({ name: rest.join(" "), proxyId: v.proxy ?? null, platform: v.platform as Platform | undefined, matchProxyGeo: !v["no-geo"], startUrl: v.url });
      return console.log(`created ${p.id}  ${p.name}  ${p.settings.preset}  ${p.settings.timezoneId}  proxy=${p.proxyId ?? "none"}`);
    }
    if (cmd === "bulk") {
      const r = app.bulkCreate({ count: Number(rest[0]), prefix: v.prefix!, platform: v.platform as Platform | undefined });
      return console.log(`created ${r.created} profiles (${r.withoutProxy} without a proxy — import/check more proxies to fill them)`);
    }
    if (cmd === "list") return table(app.store.profiles().map((p) => ({ id: p.id, name: p.name, preset: p.settings.preset, tz: p.settings.timezoneId, locale: p.settings.locale, proxy: p.proxyId ?? "none", last: p.lastLaunchedAt ?? "" })));
    if (cmd === "show") return console.log(JSON.stringify(app.store.profile(rest[0]) ?? "not found", null, 2));
    if (cmd === "rm") return app.deleteProfile(rest[0]);
  }
  if (group === "open") {
    const s = await app.launcher.launch(cmd, { headless: v.headless });
    console.log(`opened ${cmd}${s.exitIp ? ` via ${s.exitIp}` : " (no proxy)"} — close the window or press Ctrl-C to stop`);
    process.on("SIGINT", () => app.launcher.stop(cmd).then(() => process.exit(0)));
    await new Promise<void>((resolve) => s.context.on("close", () => resolve()));
    return;
  }
  console.log(fs.readFileSync(new URL(import.meta.url), "utf8").split("*/")[0].replace(/^\/\*\*?\n?/, "").replace(/^ \* ?/gm, ""));
}

main().catch((e) => {
  console.error(`error: ${e.message}`);
  process.exit(1);
});
