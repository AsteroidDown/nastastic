import { media } from "./metadata.js";
import { withAvailability } from "./search.js";
import type { Episode, TitleInfo, Catalog } from "./types.js";
import type { Viewer } from "./viewer.js";

function episodeImage(value: unknown) {
  if (typeof value !== "string" || !URL.canParse(value)) return;
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password ||
      !["artworks.thetvdb.com", "images.thetvdb.com", "image.tmdb.org"].includes(url.host)) return;
  return url.origin + url.pathname;
}

export async function lookupTitle(id: string): Promise<TitleInfo> {
  const [kind, key] = id.split(":");
  const url = kind === "show" ? "https://skyhook.sonarr.tv/v1/tvdb/shows/en/" + key
    : "https://api.radarr.video/v1/movie/" + key;
  const response = await fetch(url, {redirect:"error", signal:AbortSignal.timeout(20000)});
  if (!response.ok) throw new Error("Lookup unavailable");
  const data = await response.json();
  const item = media(data, kind === "show" ? "show" : "movie");
  if (!item || item.id !== id) throw new Error("Unknown title");
  const episodes: Episode[] = [];
  for (const row of data.episodes ?? []) {
    if (!Number.isInteger(row.seasonNumber) || row.seasonNumber < 1 ||
        !Number.isInteger(row.episodeNumber) || row.episodeNumber < 1) continue;
    episodes.push({season:row.seasonNumber, number:row.episodeNumber, tvdb:row.tvdbId,
      title: row.title || "Episode " + row.episodeNumber, overview:row.overview, image:episodeImage(row.image),
      airDate: row.airDateUtc || (row.airDate ? row.airDate + "T23:59:59Z" : undefined)});
  }
  return {media:item, episodes};
}

export function titleService(lookup = lookupTitle) {
  // Cache only public metadata. Recheck the signed-in viewer's inventory for every selection.
  const cache = new Map<string, {until:number; value:Promise<TitleInfo>}>();
  function load(id:string) {
    const hit = cache.get(id);
    if (hit && hit.until > Date.now()) return hit.value;
    if (cache.size >= 60) cache.delete(cache.keys().next().value!);
    const value = lookup(id).catch(error => {cache.delete(id); throw error;});
    cache.set(id,{until:Date.now()+300000,value});
    return value;
  }
  return async (id:string, viewer?:Viewer, catalog?:Catalog):Promise<TitleInfo | undefined> => {
    if (!/^(show|movie|plex):[1-9]\d{0,9}$/.test(id)) return;
    if (!viewer) {
      const item = await catalog?.resolve(id);
      if (!item) return;
      return {media:item,episodes:(item.seasons ?? []).flatMap(season =>
        Array.from({length:8},(_,i)=>({season,number:i+1,title:"Demo episode " + (i+1),eligible:true})))};
    }
    const local = (await viewer.library()).byId.get(id);
    if (!local && id.startsWith("plex:")) return;
    if (local?.kind === "movie") return {media:local,episodes:[]};
    const [info, owned] = await Promise.all([
      id.startsWith("plex:") ? undefined : load(id).catch(()=>undefined),
      local ? viewer.episodes(id) : []
    ]);
    const item = info?.media ?? local ?? await catalog?.resolve(id);
    if (!item) return;
    const remaining = new Set(owned);
    const episodes:Episode[] = (info?.episodes ?? []).map(ep=>{
      const match = owned.find(o=>o.tvdb && o.tvdb === ep.tvdb)
        ?? owned.find(o=>o.season === ep.season && o.number === ep.number);
      if (match) remaining.delete(match);
      return {...ep,url:match?.url,eligible:!match && !!ep.airDate && Date.parse(ep.airDate)<=Date.now()};
    });
    episodes.push(...remaining);
    episodes.sort((a,b)=>a.season-b.season || a.number-b.number);
    return {media:withAvailability(item,local), episodes, incomplete:item.kind==="show" && !info?.episodes.length};
  };
}
