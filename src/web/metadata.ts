import { tvdbSeries } from "./tvdb.js";
import { rankResults } from "./search.js";
import type { Kind, Media, SearchResponse } from "./types.js";

export type Metadata = {
  search(query: string, kind?: Kind): Promise<SearchResponse>;
  resolve(id: string): Promise<Media | undefined>;
};

const skyhook = "https://skyhook.sonarr.tv/v1/tvdb/";
const movies = "https://api.radarr.video/v1/search";
const artHosts = new Set(["image.tmdb.org", "artworks.thetvdb.com", "images.thetvdb.com", "thetvdb.com"]);

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function artwork(images: unknown, type: "poster" | "fanart"): string | undefined {
  if (!Array.isArray(images)) return;
  for (const image of images) {
    if (!record(image) || String(image.coverType ?? image.CoverType).toLowerCase() !== type) continue;
    const raw = image.url ?? image.Url;
    if (typeof raw !== "string" || !URL.canParse(raw)) continue;
    const url = new URL(raw);
    if (url.protocol !== "https:" || !artHosts.has(url.host) || url.username || url.password) continue;
    if (url.hostname === "image.tmdb.org") {
      url.pathname = url.pathname.replace("/t/p/original/", type === "poster" ? "/t/p/w500/" : "/t/p/w1280/");
    }
    return url.origin + url.pathname;
  }
}

// Skyhook includes TMDB IDs for shows too. Only use TVDB for shows and TMDB for movies.
export function media(raw: unknown, kind: Kind): Media | undefined {
  if (!record(raw)) return;
  const show = kind === "show";
  const id = show ? raw.tvdbId : raw.TmdbId;
  const title = show ? raw.title : raw.Title;
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0 || id > 9999999999 ||
      typeof title !== "string" || !title.trim()) return;
  const images = show ? raw.images : raw.Images;
  const genres = show ? raw.genres : raw.Genres;
  const overview = show ? raw.overview : raw.Overview;
  const runtime = show ? raw.runtime : raw.Runtime;
  const year = show ? Number(String(raw.firstAired).slice(0, 4)) : Number(raw.Year);
  const rating = show && record(raw.rating) ? Number(raw.rating.value)
    : record(raw.MovieRatings) && record(raw.MovieRatings.Tmdb) ? Number(raw.MovieRatings.Tmdb.Value) : 0;
  const seasons = show && Array.isArray(raw.seasons)
    ? [...new Set(raw.seasons.map(s => s?.seasonNumber).filter(n => Number.isSafeInteger(n) && n > 0))].sort((a, b) => a - b)
    : undefined;
  return {
    id: kind + ":" + id, kind, title: title.trim(), year: Number.isInteger(year) && year > 0 ? year : 0,
    overview: typeof overview === "string" ? overview : undefined,
    runtime: typeof runtime === "number" && runtime > 0 ? runtime : undefined,
    genres: Array.isArray(genres) ? genres.filter(g => typeof g === "string") : undefined,
    rating: rating > 0 && rating <= 10 ? Math.round(rating * 10) / 10 : undefined,
    poster: artwork(images, "poster"), backdrop: artwork(images, "fanart"), seasons
  };
}

async function lookup(kind: Kind, query: string, exact?: string): Promise<Media[]> {
  const url = new URL(kind === "movie" ? movies :
    skyhook + (exact ? "shows/en/" + exact.slice(5) : "search/en/"));
  if (!exact) url.searchParams.set(kind === "movie" ? "q" : "term", query);
  // These are metadata-only services. Never forward Plex cookies, tokens or Arr keys.
  const response = await fetch(url, {
    headers: { Accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(25000)
  });
  if (response.status === 404 && exact) return [];
  if (!response.ok) throw new Error("Metadata unavailable.");
  const data: unknown = await response.json();
  const records = exact && record(data) ? [data] : data;
  if (!Array.isArray(records)) throw new Error("Unexpected metadata response.");
  const items = records.map(row => media(row, kind)).filter(item => item !== undefined);
  return exact ? items.filter(item => item.id === exact) : items.slice(0, 24);
}

export function createMetadata(): Metadata {
  const cache = new Map<string, { expires: number; items: Media[] }>();
  const pending = new Map<string, Promise<Media[]>>();
  const known = new Map<string, { expires: number; item: Media }>();

  async function load(kind: Kind, term: string, exact?: string) {
    const key = exact ? "id:" + exact : kind + ":" + term;
    const cached = cache.get(key);
    if (cached && cached.expires > Date.now()) return cached.items;
    const running = pending.get(key);
    if (running) return running;
    if (pending.size >= 16) throw new Error("Too many searches.");
    const task = lookup(kind, term, exact).then(items => {
      cache.delete(key);
      if (cache.size >= 200) cache.delete(cache.keys().next().value!);
      cache.set(key, { expires: Date.now() + 600_000, items });
      return items;
    }).finally(() => pending.delete(key));
    pending.set(key, task);
    return task;
  }

  return {
    async search(query, kind) {
      const term = query.trim().toLowerCase().replace(/\s+/g, " ");
      const exact = tvdbSeries(term);
      if (!term || term.length > 128 || (exact && kind === "movie")) return { items: [], unavailable: [] };
      const kinds: Kind[] = exact ? ["show"] : kind ? [kind] : ["show", "movie"];
      const responses = await Promise.allSettled(kinds.map(k => load(k, term, exact)));
      const unavailable = kinds.filter((_, i) => responses[i].status === "rejected");
      const items = rankResults(term, ...responses.map(r => r.status === "fulfilled" ? r.value : []));
      const expires = Date.now() + 30 * 60_000;
      for (const item of items) {
        known.delete(item.id);
        if (known.size >= 1024) known.delete(known.keys().next().value!);
        known.set(item.id, { expires, item });
      }
      return { items: structuredClone(items), unavailable };
    },
    async resolve(id) {
      // Only prepare drafts from a recent server-side lookup, never a browser-supplied record.
      const hit = known.get(id);
      if (hit && hit.expires > Date.now()) return structuredClone(hit.item);
      known.delete(id);
    }
  };
}
