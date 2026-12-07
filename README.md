# Profile Browser

Run many isolated Chromium profiles side by side, each with its own imported proxy and its own consistent browser settings. It comes with a local control panel and a CLI.

## What each profile gets

| | |
|---|---|
| **Isolated storage** | Its own Chromium user-data dir: cookies, localStorage, IndexedDB, cache, history and extensions. Nothing is shared between profiles, and everything persists across launches. |
| **Its own proxy** | HTTP, HTTPS, SOCKS4 or SOCKS5, with or without auth. Traffic goes through a local relay on `127.0.0.1` (proxy-chain), so credentials never reach the browser or the sites. |
| **Consistent settings** | User agent (the real Chrome major version), language and `Accept-Language`, timezone, viewport and screen, device scale, and color scheme. |
| **Geo follows the proxy** | Optional, on by default. On each launch the proxy is checked, and timezone, locale and geolocation are set from its exit location, so the profile doesn't contradict its own IP. |
| **WebRTC locked to the proxy** | `disable_non_proxied_udp`, so pages can't discover your real or local IP around the proxy. Verified in the e2e test. |
| **Dead-proxy guard** | A profile won't open if its proxy fails the launch-time check. It never silently falls back to your own connection. |

Settings use standard Chromium/Playwright options. Canvas, WebGL or audio "noise" injection and other anti-detection patches aren't included.

## Quick start

```bash
npm install
npx playwright-core install chromium   # or point PB_CHROME at an installed Chrome/Chromium
npm start                              # control panel → http://127.0.0.1:7420
```

CLI (same data):

```bash
bin/pb proxy import proxies.txt              # also: --type socks5, or pipe via "-"
bin/pb proxy check                           # exit IP, country, latency for every proxy
bin/pb profile create "Shop A" --proxy <id>  # --platform windows|mac|linux  --no-geo  --url https://…
bin/pb profile bulk 10 --prefix Shop         # 10 profiles, one healthy unassigned proxy each
bin/pb profile list
bin/pb open <profileId>                      # opens the window; Ctrl-C or close it to stop
```

### Proxy formats (one per line)

```
host:port
host:port:user:pass
user:pass@host:port
user:pass:host:port
http://user:pass@host:port      https://…   socks5://…   socks4://…
```

Blank lines and `# comments` are ignored, duplicates are skipped, and bad lines are reported with their line number (passwords masked).

## Configuration

| env | default | |
|---|---|---|
| `PB_DATA` | `./data` | Data dir. `proxies.json` holds credentials and is written with mode 600. |
| `PB_CHROME` | Playwright's Chromium | Path to a Chrome/Chromium binary. |
| `PB_PORT` | `7420` | Control panel port (always bound to 127.0.0.1). |
| `PB_CHECK_URL` | ip-api.com (HTTP) | Geo/IP endpoint used for proxy checks; must return ip-api-style JSON. |
| `PB_EXTRA_ARGS` | — | Extra Chromium flags for every profile (space-separated). |

## Layout

```
src/proxy.ts      parse/import, local relay, health + geo check
src/settings.ts   per-profile settings generation, proxy-geo alignment, validation
src/store.ts      JSON store (atomic writes), per-profile user-data dirs
src/launcher.ts   persistent Chromium contexts per profile, session tracking
src/app.ts        operations shared by API and CLI (bulk create, checks, edits)
src/server.ts     local control panel API (loopback only, x-pb header + Host check against CSRF/DNS rebinding)
src/cli.ts        pb command
public/index.html control panel UI (no build step)
test/             unit tests + real-Chromium end-to-end test
```

## Tests

```bash
npm test         # unit + e2e (e2e needs Chromium: PB_CHROME=/path/to/chrome)
npm run typecheck
```

The e2e test starts a local password-protected upstream proxy and a local target, then launches real headless Chromium profiles. It verifies:
- routing goes through the proxy, and credentials aren't forwarded;
- user agent, `Accept-Language`, timezone, language, screen and DPR all apply;
- WebRTC exposes no local IPs;
- storage is isolated per profile and persists across launches;
- dead proxies are refused;
- the API never returns passwords and rejects requests without the `x-pb` header or with a foreign Host.

## Roadmap ideas

- Electron/Tauri shell (the core is UI-agnostic: `App` drives everything)
- Encrypted credential store (OS keychain)
- Per-profile extensions and a cookie import/export
- Proxy rotation and sticky-session support for providers that use session usernames
