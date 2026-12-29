import type { Media } from "./types.js";
import { tvdbSeries } from "./tvdb.js";

function normalize(value: string) {
  return value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/['’]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

// Shared with the browser so a title already on Plex doesn't wait for the network.
export function matchLibrary(library: Media[], query: string) {
  const id = tvdbSeries(query);
  if (id) return library.filter(item => item.id === id);
  const text = normalize(query);
  if (!text) return [];
  const words = text.split(" ");
  const ranked: { item: Media; score: number }[] = [];
  for (const item of library) {
    const title = normalize(item.title);
    const name = title + " " + item.year;
    if (!words.every(word => name.includes(word))) continue;
    ranked.push({item, score: title === text || name === text ? 0 : title.startsWith(text) ? 1 : 2});
  }
  return ranked.sort((a, b) => a.score - b.score).map(row => row.item);
}

// Preserve provider order for ties so one source cannot fill the first page.
export function rankResults(query: string, ...groups: Media[][]) {
  const matches = new Map<string, Media>();
  const term = normalize(query);
  const rank = ({ title, year }: Media) => {
    const name = normalize(title);
    if (name === term || name + " " + year === term) return 0;
    return name.startsWith(term) ? 1 : 2;
  };
  for (let i = 0; i < 24; i++) {
    for (const group of groups) {
      const item = group[i];
      if (item && !matches.has(item.id)) matches.set(item.id, item);
    }
  }
  return [...matches.values()].sort((a, b) => rank(a) - rank(b));
}

// Plex playback links and artwork come exclusively from the viewer's own snapshot.
// A provider's season choices can include seasons that haven't reached Plex yet.
export function withAvailability(result: Media, plex?: Media): Media {
  if (!plex || result.id !== plex.id || !plex.plexKey) return result;
  return {
    ...result, title: plex.title, year: plex.year || result.year,
    plexKey: plex.plexKey, plexUrl: plex.plexUrl,
    overview: plex.overview ?? result.overview, genres: plex.genres?.length ? plex.genres : result.genres,
    rating: plex.rating ?? result.rating, runtime: plex.runtime ?? result.runtime,
    poster: plex.poster ?? result.poster, backdrop: plex.backdrop ?? result.backdrop,
    episodeCount: plex.episodeCount, seasonCount: plex.seasonCount
  };
}

export function combineResults(library: Media[], query: string, external: Media[]) {
  const matches = matchLibrary(library, query);
  const ready = new Map(matches.map(item => [item.id, item]));
  const other = new Map<string, Media>();
  if (external.length) {
    const byId = new Map(library.map(item => [item.id, item]));
    for (const item of external) {
      const plex = byId.get(item.id);
      if (plex) ready.set(item.id, withAvailability(item, plex));
      else other.set(item.id, item);
    }
  }
  return { ready: [...ready.values()], other: [...other.values()] };
}
