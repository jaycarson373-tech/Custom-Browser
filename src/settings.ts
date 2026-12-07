/**
 * Per-profile browser settings. Everything here is a standard Playwright/Chromium option
 * (user agent, locale, timezone, viewport, screen, scale, color scheme, geolocation).
 * Values are kept internally consistent: the UA uses the real Chromium major version, the
 * default platform is the host OS, and timezone/locale/geolocation can follow the proxy's
 * exit location so a profile doesn't contradict its own network.
 */
import os from "node:os";
import type { BrowserSettings, ProxyCheck } from "./types.ts";

export type Platform = "windows" | "mac" | "linux";

export function hostPlatform(): Platform {
  return os.platform() === "win32" ? "windows" : os.platform() === "darwin" ? "mac" : "linux";
}

const UA_OS: Record<Platform, string> = {
  windows: "Windows NT 10.0; Win64; x64",
  mac: "Macintosh; Intel Mac OS X 10_15_7",
  linux: "X11; Linux x86_64",
};

/** Chrome's reduced User-Agent format: only the major version is real, the rest is frozen. */
export function userAgentFor(platform: Platform, chromeMajor: number): string {
  return `Mozilla/5.0 (${UA_OS[platform]}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeMajor}.0.0.0 Safari/537.36`;
}

const SCREENS: Record<Platform, { w: number; h: number; dpr: number }[]> = {
  windows: [
    { w: 1920, h: 1080, dpr: 1 },
    { w: 1536, h: 864, dpr: 1.25 },
    { w: 2560, h: 1440, dpr: 1 },
    { w: 1366, h: 768, dpr: 1 },
  ],
  mac: [
    { w: 1440, h: 900, dpr: 2 },
    { w: 1512, h: 982, dpr: 2 },
    { w: 1728, h: 1117, dpr: 2 },
    { w: 1920, h: 1080, dpr: 1 },
  ],
  linux: [
    { w: 1920, h: 1080, dpr: 1 },
    { w: 2560, h: 1440, dpr: 1 },
    { w: 1600, h: 900, dpr: 1 },
  ],
};

/** Country → default locale (extend as needed). */
const COUNTRY_LOCALE: Record<string, string> = {
  US: "en-US", GB: "en-GB", CA: "en-CA", AU: "en-AU", IE: "en-IE", NZ: "en-NZ", IN: "en-IN", SG: "en-SG",
  DE: "de-DE", AT: "de-AT", CH: "de-CH", FR: "fr-FR", BE: "fr-BE", ES: "es-ES", MX: "es-MX", AR: "es-AR",
  IT: "it-IT", NL: "nl-NL", PT: "pt-PT", BR: "pt-BR", PL: "pl-PL", SE: "sv-SE", NO: "nb-NO", DK: "da-DK",
  FI: "fi-FI", CZ: "cs-CZ", RO: "ro-RO", TR: "tr-TR", RU: "ru-RU", UA: "uk-UA", JP: "ja-JP", KR: "ko-KR",
  CN: "zh-CN", TW: "zh-TW", HK: "zh-HK", TH: "th-TH", VN: "vi-VN", ID: "id-ID", PH: "en-PH", AE: "ar-AE", IL: "he-IL", ZA: "en-ZA",
};

export function acceptLanguageFor(locale: string): string {
  const lang = locale.split("-")[0];
  if (lang === "en") return `${locale},en;q=0.9`;
  return `${locale},${lang};q=0.9,en-US;q=0.8,en;q=0.7`;
}

function pick<T>(xs: T[], seed: number): T {
  return xs[Math.abs(seed) % xs.length];
}

export interface GenerateOptions {
  platform?: Platform;
  chromeMajor: number;
  locale?: string;
  timezoneId?: string;
  colorScheme?: "light" | "dark";
  seed?: number;
}

export function generateSettings(o: GenerateOptions): BrowserSettings {
  const platform = o.platform ?? hostPlatform();
  const seed = o.seed ?? Math.floor(Math.random() * 1e9);
  const s = pick(SCREENS[platform], seed);
  const chrome = platform === "mac" ? 87 : 80; // browser UI height eats into the window
  const locale = o.locale ?? "en-US";
  return {
    preset: `${platform}-chrome`,
    userAgent: userAgentFor(platform, o.chromeMajor),
    locale,
    acceptLanguage: acceptLanguageFor(locale),
    timezoneId: o.timezoneId ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    screen: { width: s.w, height: s.h },
    viewport: { width: s.w, height: s.h - chrome },
    deviceScaleFactor: s.dpr,
    colorScheme: o.colorScheme ?? (seed % 3 === 0 ? "dark" : "light"),
    webrtcProxyOnly: true,
  };
}

/** Align timezone / locale / geolocation with the proxy's exit location. */
export function alignWithProxy(s: BrowserSettings, c: ProxyCheck | undefined): BrowserSettings {
  if (!c?.ok) return s;
  const locale = (c.countryCode && COUNTRY_LOCALE[c.countryCode]) || s.locale;
  return {
    ...s,
    timezoneId: c.timezone || s.timezoneId,
    locale,
    acceptLanguage: acceptLanguageFor(locale),
    ...(typeof c.lat === "number" && typeof c.lon === "number" ? { geolocation: { latitude: c.lat, longitude: c.lon, accuracy: 5000 } } : {}),
  };
}

export function validateSettings(s: BrowserSettings): string[] {
  const e: string[] = [];
  if (!/^Mozilla\/5\.0 \(.+\) AppleWebKit/.test(s.userAgent)) e.push("userAgent looks malformed");
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: s.timezoneId });
  } catch {
    e.push(`unknown timezone ${s.timezoneId}`);
  }
  try {
    new Intl.Locale(s.locale);
  } catch {
    e.push(`invalid locale ${s.locale}`);
  }
  if (s.viewport.width > s.screen.width || s.viewport.height > s.screen.height) e.push("viewport larger than screen");
  if (!(s.deviceScaleFactor >= 1 && s.deviceScaleFactor <= 4)) e.push("deviceScaleFactor out of range");
  return e;
}
