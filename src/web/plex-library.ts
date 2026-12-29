import type { EpisodeDates, Kind, Media } from "./types.js";

export type PlexLibrary = {
  list(clientId: string, serverToken: string): Promise<Media[]>;
  episodeDates?(clientId:string, token:string): Promise<EpisodeDates>;
  episodes?(clientId: string, token: string, key: string): Promise<{season:number; number:number; title:string; url:string; tvdb?:number}[]>;
  artwork(clientId: string, serverToken: string, path: string): Promise<{ data: Uint8Array; type: string } | undefined>;
};

export class PlexAccessDenied extends Error {}

type PlexItem = {
  parentIndex?: number; index?: number;
  ratingKey?: string;
  grandparentRatingKey?: string;
  originallyAvailableAt?: string;
  type?: string;
  title?: string;
  guid?: string;
  Guid?: { id: string }[];
  addedAt?: number;
  deletedAt?: number;
  year?: number;
  thumb?: string;
  art?: string;
  summary?: string;
  duration?: number;
  rating?: number;
  audienceRating?: number;
  Genre?: { tag: string }[];
  leafCount?: number;
  childCount?: number;
};

type Container = {
  machineIdentifier?: string;
  claimed?: boolean;
  Directory?: { type: string; key: string }[];
  Metadata?: PlexItem[];
  offset?: number;
  totalSize?: number;
};

const artworkPath = /^\/api\/artwork\/([1-9]\d*)\/(thumb|art)(?:\/\d+)?$/;
const imageTypes = new Set(["image/jpeg", "image/png", "image/webp", "image/avif"]);

function localArtwork(path: string | undefined, key: string, kind: "thumb" | "art") {
  if (typeof path !== "string" || !path.startsWith("/library/metadata/")) return;
  const local = path.replace("/library/metadata/", "/api/artwork/");
  const match = artworkPath.exec(local);
  return match && match[1] === key && match[2] === kind ? local : undefined;
}

// Modern Plex agents expose Guid[] alongside a plex:// GUID. Older libraries
// can have the external ID directly in guid, sometimes with a language suffix.
function mediaId(item: PlexItem, kind: Kind, key: string): string {
  const pattern = kind === "movie"
    ? /^(?:tmdb|com\.plexapp\.agents\.themoviedb):\/\/([1-9]\d{0,9})(?:\?.*)?$/
    : /^(?:tvdb|com\.plexapp\.agents\.thetvdb):\/\/([1-9]\d{0,9})(?:\?.*)?$/;
  for (const guid of [...(item.Guid ?? []).map(entry => entry.id), item.guid]) {
    const id = guid && pattern.exec(guid)?.[1];
    if (id) return kind + ":" + id;
  }
  return "plex:" + key;
}

function calendarDate(value?:string) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return;
  const stamp = Date.parse(value);
  if (Number.isFinite(stamp) && new Date(stamp).toISOString().startsWith(value)) return value;
}

function mediaFrom(item: PlexItem, kind: Kind, machine: string): Media | undefined {
  const key = String(item.ratingKey);
  if (!/^[1-9]\d*$/.test(key) || !item.title || item.type !== kind || item.deletedAt) return;
  const rating = item.audienceRating ?? item.rating;
  return {
    id: mediaId(item, kind, key),
    kind,
    title: item.title,
    year: item.year ?? 0,
    releaseDate: kind === "movie" ? calendarDate(item.originallyAvailableAt) : undefined,
    overview: item.summary,
    genres: item.Genre?.map(g => g.tag),
    rating: rating && rating > 0 && rating <= 10 ? rating : undefined,
    runtime: item.duration ? Math.round(item.duration / 60_000) : undefined,
    poster: localArtwork(item.thumb, key, "thumb"),
    backdrop: localArtwork(item.art, key, "art"),
    plexKey: key,
    plexUrl: `https://app.plex.tv/desktop/#!/server/${machine}/details?key=%2Flibrary%2Fmetadata%2F${key}`,
    // Counts describe this user's library, not how many seasons aired or are complete.
    episodeCount: kind === "show" ? item.leafCount : undefined,
    seasonCount: kind === "show" ? item.childCount : undefined
  };
}

export function createPlexLibrary(baseUrl: string, machineIdentifier: string): PlexLibrary {
  const base = new URL(baseUrl);
  if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
    throw new Error("Configure a Plex HTTP(S) server URL without credentials or query parameters.");
  }
  if (!/^[\w-]+$/.test(machineIdentifier)) throw new Error("Invalid Plex machine identifier.");

  // Never follow connection URLs from a resource response or redirect a user's token.
  async function get(path: string, clientId: string, serverToken?: string, headers?: Record<string, string>) {
    const url = new URL(base.href.replace(/\/$/, "") + path);
    const response = await fetch(url, {
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
      headers: {
        "Accept": "application/json",
        "X-Plex-Client-Identifier": clientId,
        "X-Plex-Product": "NAStastic",
        ...(serverToken && { "X-Plex-Token": serverToken }),
        ...headers
      }
    });
    if (response.status === 401 || response.status === 403) throw new PlexAccessDenied("Plex access denied.");
    return response;
  }

  async function container(response: Response): Promise<Container> {
    if (!response.ok) throw new Error("Plex library unavailable.");
    const body = (await response.json()).MediaContainer;
    if (!body || typeof body !== "object") throw new Error("Invalid Plex media container.");
    return body;
  }

  async function sharedSections(clientId:string, serverToken:string) {
    if (!serverToken) throw new PlexAccessDenied("Missing Plex access token.");
    const identity = await container(await get("/identity", clientId));
    if (identity.machineIdentifier !== machineIdentifier || identity.claimed === false) {
      throw new PlexAccessDenied("Plex server identity mismatch.");
    }
    return await container(await get("/library/sections", clientId, serverToken));
  }

  async function* pages(path:string, clientId:string, token:string, size=250) {
    for (let start = 0; ;) {
      const response = await get(path, clientId, token, {
        "X-Plex-Container-Start": String(start), "X-Plex-Container-Size": String(size)
      });
      const page = await container(response);
      const rows = page.Metadata ?? [];
      const offset = page.offset ?? response.headers.get("X-Plex-Container-Start");
      const total = page.totalSize ?? response.headers.get("X-Plex-Container-Total-Size");
      if (offset !== null && Number(offset) !== start) throw new Error("Unexpected episode offset.");
      yield rows;
      start += rows.length;
      if (total === null ? offset === null || !rows.length : start >= Number(total)) break;
      if (!rows.length) throw new Error("Incomplete episode inventory.");
    }
  }

  return {
    async list(clientId, serverToken) {
      const sections = await sharedSections(clientId, serverToken);
      const titles = new Map<string, { media: Media; added: number }>();
      for (const { key, type } of sections.Directory ?? []) {
        if ((type !== "movie" && type !== "show") || !/^[1-9]\d*$/.test(key)) continue;
        const path = `/library/sections/${key}/all?type=${type === "movie" ? 1 : 2}&includeGuids=1`;
        let start = 0;
        for (;;) {
          const response = await get(path, clientId, serverToken, {
            "X-Plex-Container-Start": String(start), "X-Plex-Container-Size": "250"
          });
          const page = await container(response);
          const records = page.Metadata ?? [];
          if (!records.length) break;
          const offset = page.offset ?? response.headers.get("X-Plex-Container-Start");
          const total = page.totalSize ?? response.headers.get("X-Plex-Container-Total-Size");
          if (offset !== null && Number(offset) !== start) throw new Error("Unexpected Plex library offset.");
          for (const item of records) {
            const media = mediaFrom(item, type, machineIdentifier);
            if (!media) continue;
            const added = item.addedAt ?? 0;
            if ((titles.get(media.id)?.added ?? -1) < added) titles.set(media.id, { media, added });
          }
          // Plex can return fewer items than requested or an entire unpaged section.
          start += records.length;
          if (total !== null ? start >= Number(total) : offset === null) break;
        }
      }
      return [...titles.values()].sort((a, b) => b.added - a.added).map(item => item.media);
    },
    async episodeDates(clientId, token) {
      const sections = await sharedSections(clientId, token);
      const dates: EpisodeDates = {};
      const today = new Date().toISOString().slice(0,10);
      for (const {key,type} of sections.Directory ?? []) {
        if (type !== "show" || !/^[1-9]\d*$/.test(key)) continue;
        // Request episode metadata in bulk only when a viewer sorts by air date.
        const path = "/library/sections/"+key+"/all?type=4&includeMedia=0&includeFields=grandparentRatingKey,originallyAvailableAt,parentIndex";
        for await (const rows of pages(path,clientId,token,1000)) {
          for (const row of rows) {
            const show = row.grandparentRatingKey;
            const day = calendarDate(row.originallyAvailableAt);
            if (row.type !== "episode" || row.deletedAt || row.parentIndex === 0 ||
                !show || !/^[1-9]\d*$/.test(show) || !day || day > today) continue;
            const range = dates[show] ??= { earliest:day, latest:day };
            if (day < range.earliest) range.earliest = day;
            if (day > range.latest) range.latest = day;
          }
        }
      }
      return dates;
    },
    async episodes(clientId, token, key) {
      if (!token || !/^[1-9]\d*$/.test(key)) throw new PlexAccessDenied();
      const path = "/library/metadata/" + key + "/allLeaves?includeGuids=1";
      const result = [];
      for await (const rows of pages(path, clientId, token)) {
        for (const row of rows) {
          if (row.type !== "episode" || row.deletedAt || !row.parentIndex || !row.index) continue;
          const tvdb = row.Guid?.find(g => g.id?.startsWith("tvdb://"))?.id?.slice(7);
          result.push({season: row.parentIndex, number: row.index, title: row.title ?? "",
            tvdb: tvdb ? Number(tvdb) : undefined,
            url: "https://app.plex.tv/desktop/#!/server/" + machineIdentifier + "/details?key=%2Flibrary%2Fmetadata%2F" + row.ratingKey});
        }
      }
      return result;
    },
    async artwork(clientId, serverToken, path) {
      if (!serverToken) throw new PlexAccessDenied("Missing Plex access token.");
      if (!artworkPath.test(path)) return;
      const response = await get(path.replace("/api/artwork/", "/library/metadata/"), clientId, serverToken,
        { Accept: "image/*" });
      const type = response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
      if (!response.ok || !type || !imageTypes.has(type) || !response.body) {
        await response.body?.cancel();
        return;
      }
      const chunks: Uint8Array[] = [];
      let length = 0;
      for await (const chunk of response.body) {
        length += chunk.byteLength;
        if (length > 12 * 1024 * 1024) return;
        chunks.push(chunk);
      }
      return { data: Buffer.concat(chunks, length), type };
    }
  };
}
