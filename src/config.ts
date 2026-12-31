import "dotenv/config";

export type MediaConfig = {
  qbittorrent?: {url: string; username?: string; password?: string};
  radarr: {
    url: string;
    apiKey: string;
    rootFolder: string;
    minimumAvailability: string;
    defaultQuality: string;
    qualityMap: Map<string, string>;
  };
  sonarr: {
    url: string;
    apiKey: string;
    rootFolder: string;
    seriesType: "standard" | "anime" | "daily";
    defaultQuality: string;
    qualityMap: Map<string, string>;
  };
  search: {
    timeoutMs: number;
    pollIntervalMs: number;
  };
};

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function parseQualityMap(raw: string | undefined): Map<string, string> {
  const map = new Map<string, string>();
  if (!raw) return map;

  for (const pair of raw.split(",")) {
    const [key, ...valueParts] = pair.split(":");
    const value = valueParts.join(":").trim();
    if (key?.trim() && value) {
      map.set(key.trim().toLowerCase(), value);
    }
  }

  return map;
}

function numberFromEnv(name: string, fallback: number): number {
  const value = process.env[name];
  if (!value) return fallback;

  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive number`);
  }

  return parsed;
}

function seriesTypeFromEnv(value: string): "standard" | "anime" | "daily" {
  if (value === "standard" || value === "anime" || value === "daily") {
    return value;
  }

  throw new Error("SONARR_SERIES_TYPE must be standard, anime, or daily");
}

function torrentConfig(): MediaConfig["qbittorrent"] {
  const {QBITTORRENT_URL: url, QBITTORRENT_USERNAME: username, QBITTORRENT_PASSWORD: password} = process.env;
  if (!url) return;
  const base = new URL(url);
  if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || base.search || base.hash)
    throw new Error("QBITTORRENT_URL must be an HTTP(S) Web UI address without credentials or query parameters.");
  if (!!username !== !!password) throw new Error("Set both QBITTORRENT_USERNAME and QBITTORRENT_PASSWORD.");
  return {url: url.replace(/\/+$/, ""), username, password};
}

export function loadMediaConfig(): MediaConfig {
  const qbittorrent = torrentConfig();
  return {
    ...(qbittorrent && {qbittorrent}),
    radarr: {
      url: required("RADARR_URL").replace(/\/$/, ""),
      apiKey: required("RADARR_API_KEY"),
      rootFolder: required("RADARR_ROOT_FOLDER"),
      minimumAvailability: process.env.RADARR_MINIMUM_AVAILABILITY || "released",
      defaultQuality: process.env.RADARR_DEFAULT_QUALITY || "HD 1080p",
      qualityMap: parseQualityMap(process.env.RADARR_QUALITY_MAP)
    },
    sonarr: {
      url: required("SONARR_URL").replace(/\/$/, ""),
      apiKey: required("SONARR_API_KEY"),
      rootFolder: required("SONARR_ROOT_FOLDER"),
      seriesType: seriesTypeFromEnv(process.env.SONARR_SERIES_TYPE || "standard"),
      defaultQuality: process.env.SONARR_DEFAULT_QUALITY || "HD 1080p",
      qualityMap: parseQualityMap(process.env.SONARR_QUALITY_MAP)
    },
    search: {
      timeoutMs: numberFromEnv("SEARCH_TIMEOUT_SECONDS", 60) * 1000,
      pollIntervalMs: numberFromEnv("POLL_INTERVAL_SECONDS", 5) * 1000
    }
  };
}

