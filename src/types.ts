export type ProxyType = "http" | "https" | "socks5" | "socks4";

export interface ProxyRecord {
  id: string;
  type: ProxyType;
  host: string;
  port: number;
  username?: string;
  password?: string;
  label?: string;
  /** Last health check result. */
  check?: ProxyCheck;
  createdAt: string;
}

export interface ProxyCheck {
  ok: boolean;
  at: string;
  latencyMs?: number;
  exitIp?: string;
  country?: string;
  countryCode?: string;
  city?: string;
  timezone?: string;
  lat?: number;
  lon?: number;
  error?: string;
}

export interface BrowserSettings {
  /** Preset the settings were generated from. */
  preset: string;
  userAgent: string;
  locale: string;
  /** Accept-Language value derived from locale. */
  acceptLanguage: string;
  timezoneId: string;
  viewport: { width: number; height: number };
  screen: { width: number; height: number };
  deviceScaleFactor: number;
  colorScheme: "light" | "dark";
  geolocation?: { latitude: number; longitude: number; accuracy: number };
  /** Block WebRTC from using non-proxied UDP (prevents real-IP leaks behind a proxy). */
  webrtcProxyOnly: boolean;
}

export interface Profile {
  id: string;
  name: string;
  notes?: string;
  tags: string[];
  proxyId: string | null;
  settings: BrowserSettings;
  /** Re-derive timezone/locale/geolocation from the proxy's exit location on each launch. */
  matchProxyGeo: boolean;
  startUrl?: string;
  createdAt: string;
  lastLaunchedAt?: string;
}
