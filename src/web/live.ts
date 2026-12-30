import { createTransfers } from "./transfers.js";
import { rankResults } from "./search.js";
import { tvdbSeries } from "./tvdb.js";
import { RadarrClient, type RadarrMovieLookup, type RadarrSearchResult } from "../arr/radarr.js";
import { SonarrClient, type SonarrSeriesLookup, type SonarrSearchResult } from "../arr/sonarr.js";
import { loadMediaConfig, type MediaConfig } from "../config.js";
import type { Catalog, Kind, Media, Outcome } from "./types.js";

type Match = (RadarrMovieLookup | SonarrSeriesLookup) & {
  id?: number;
  overview?: string;
  remotePoster?: string;
  genres?: string[];
  runtime?: number;
  ratings?: { value?: number; tmdb?: { value?: number }; imdb?: { value?: number } };
};

const artworkHosts = new Set(["image.tmdb.org", "artworks.thetvdb.com", "images.thetvdb.com", "thetvdb.com"]);

function artwork(value: unknown, size: "w500" | "w1280"): string | undefined {
  if (typeof value !== "string" || !URL.canParse(value)) return;
  const url = new URL(value);
  if (url.protocol !== "https:" || !artworkHosts.has(url.host) || url.username || url.password) return;
  if (url.hostname === "image.tmdb.org") url.pathname = url.pathname.replace("/t/p/original/", `/t/p/${size}/`);
  return url.origin + url.pathname;
}

function image(match: Match, type: "poster" | "fanart"): string | undefined {
  const size = type === "poster" ? "w500" : "w1280";
  for (const item of match.images ?? []) {
    if (!item || typeof item !== "object" || !("coverType" in item) || item.coverType !== type) continue;
    const remote = artwork("remoteUrl" in item ? item.remoteUrl : undefined, size);
    const url = remote ?? artwork("url" in item ? item.url : undefined, size);
    if (url) return url;
  }
  if (type === "poster") return artwork(match.remotePoster, size);
}

function mediaId(match: Match): string {
  return "tvdbId" in match ? `show:${match.tvdbId}` : `movie:${match.tmdbId}`;
}

// Only publish display metadata. The full Arr records can contain file paths and private URLs.
function toMedia(match: Match): Media {
  const show = "tvdbId" in match;
  const rating = match.ratings?.tmdb?.value ?? match.ratings?.imdb?.value ?? match.ratings?.value;
  return {
    id: mediaId(match),
    kind: show ? "show" : "movie",
    title: match.title,
    year: match.year,
    overview: match.overview,
    poster: image(match, "poster"),
    backdrop: image(match, "fanart"),
    genres: match.genres,
    runtime: match.runtime,
    rating: typeof rating === "number" && rating > 0 && rating <= 10 ? rating : undefined,
    seasons: show ? match.seasons?.map(s => s.seasonNumber)
      .filter(n => Number.isSafeInteger(n) && n > 0).sort((a, b) => a - b) : undefined,
    inLibrary: (match.id ?? 0) > 0
  };
}

function profiles({ qualityMap, defaultQuality }: MediaConfig["radarr"] | MediaConfig["sonarr"]) {
  const key = [...qualityMap].find(([, profile]) => profile.toLowerCase() === defaultQuality.toLowerCase())?.[0];
  const choices = new Map([[key ?? defaultQuality, defaultQuality]]);
  for (const [name, profile] of qualityMap) {
    if (!choices.has(name)) choices.set(name, profile);
  }
  return choices;
}

function outcome(kind: Kind, result: RadarrSearchResult | SonarrSearchResult): Outcome {
  const { status } = result;
  switch (status) {
    case "already_exists":
      return { status, message: kind === "movie" ? "Already managed by Radarr." : "All aired episodes are already on disk." };
    case "found":
      return { status, message: "A download was found or is already queued." };
    case "unreleased":
      return { status, message: "Monitoring for release." };
    case "not_found":
      return { status, message: "No download was confirmed. The title is being monitored." };
    case "partial":
      return { status, message: `Queued ${result.queuedCount} of ${result.plannedCount} downloads. Ask the server owner to check Sonarr.` };
    case "manual_options":
      return { status, message: "A season pack needs manual review by the server owner in Sonarr." };
    case "search_failed":
      return { status, message: "Sonarr could not finish the episode search. Try again later." };
  }
}

// Keep the healthy service usable during an outage without exposing upstream errors to visitors.
async function both(movies: Promise<RadarrMovieLookup[]>, shows: Promise<SonarrSeriesLookup[]>) {
  const [movie, show] = await Promise.allSettled([movies, shows]);
  if (movie.status === "rejected" && show.status === "rejected") throw new Error("Media services unavailable.");
  if (movie.status === "rejected") console.warn("Radarr unavailable. Returning shows only.");
  if (show.status === "rejected") console.warn("Sonarr unavailable. Returning movies only.");
  const unavailable: Kind[] = [];
  if (movie.status === "rejected") unavailable.push("movie");
  if (show.status === "rejected") unavailable.push("show");
  return [movie.status === "fulfilled" ? movie.value : [], show.status === "fulfilled" ? show.value : [], unavailable] as const;
}

export function createLiveCatalog(config = loadMediaConfig()): Catalog {
  const { radarr, sonarr, search } = config;
  const movies = new RadarrClient(radarr.url, radarr.apiKey, radarr.rootFolder, radarr.minimumAvailability,
    search.timeoutMs, search.pollIntervalMs);
  const shows = new SonarrClient(sonarr.url, sonarr.apiKey, sonarr.rootFolder, sonarr.seriesType,
    search.timeoutMs, search.pollIntervalMs);
  const quality = { movie: profiles(radarr), show: profiles(sonarr) };

  // Requests carry stable provider IDs, never raw records from the browser.
  const cache = new Map<string, { match: Match; expires: number }>();
  function remember(match: Match) {
    const id = mediaId(match);
    cache.delete(id);
    cache.set(id, { match, expires: Date.now() + 5 * 60_000 });
    if (cache.size > 300) cache.delete(cache.keys().next().value!);
    return toMedia(match);
  }

  async function find(id: string): Promise<Match | undefined> {
    const parsed = /^(movie|show):([1-9]\d{0,9})$/.exec(id);
    if (!parsed) return;
    const cached = cache.get(id);
    if (cached && cached.expires > Date.now()) return cached.match;
    const records = parsed[1] === "movie"
      ? await movies.lookupMovies(`tmdb:${parsed[2]}`)
      : await shows.lookupSeries(`tvdb:${parsed[2]}`);
    const match = records.find(record => mediaId(record) === id);
    if (match) remember(match);
    return match;
  }

  async function resolve(id: string) {
    const match = await find(id);
    return match ? toMedia(match) : undefined;
  }

  async function discover(query: string, kind?: Kind) {
    const id = tvdbSeries(query);
    if (id) {
      const media = kind === "movie" ? undefined : await resolve(id);
      return { items: media ? [media] : [], unavailable: [] };
    }
    const [films, series, unavailable] = await both(
      kind === "show" ? Promise.resolve([]) : movies.lookupMovies(query),
      kind === "movie" ? Promise.resolve([]) : shows.lookupSeries(query)
    );
    const items = rankResults(query, series.slice(0, 24).map(remember), films.slice(0, 24).map(remember));
    return { items, unavailable };
  }

  return {
    transfers: createTransfers(config),
    qualities: { movie: [...quality.movie.keys()], show: [...quality.show.keys()] },
    resolve,
    discover,
    async search(query) {
      return (await discover(query)).items;
    },
    async request(selection, allowed) {
      const match = await find(selection.id);
      if (!match) throw new Error("Title unavailable.");
      const media = toMedia(match);
      const profile = quality[media.kind].get(selection.quality);
      if (!profile) throw new Error("Unknown quality.");
      if (!("tvdbId" in match)) {
        if (selection.season !== undefined) throw new Error("Movies have no seasons.");
        return outcome("movie", await movies.addLookupAndSearch(match, profile));
      }
      const { season } = selection;
      const seasons = media.seasons?.length ? media.seasons : [1];
      if (season !== "full" && (!season || !seasons.includes(season))) throw new Error("Unknown season.");
      const result = await shows.addLookupAndSearch(match, profile, season === "full"
        ? { scope: "full", monitorWholeShow: true }
        : { scope: "season", seasonNumber: season, monitorWholeShow: false, allowed: allowed ?? (selection.episode ? [selection.episode] : undefined) });
      if (allowed && result.status === "not_found") {
        return {status:"not_found", message:"No matching release was queued. You can retry later."};
      }
      return outcome("show", result);
    }
  };
}
