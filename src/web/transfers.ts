import { createTorrentReader, type Reading } from "./qbittorrent.js";
import { ArrHttpClient } from "../arr/http.js";
import type { MediaConfig } from "../config.js";
import type { Entry } from "./storage.js";
import type { Catalog, Kind, Transfer } from "./types.js";

type Episode = {seasonNumber: number; episodeNumber: number; tvdbId?: number; hasFile?: boolean};
type Item = {
  movie?: {tmdbId: number};
  series?: {tvdbId: number};
  episode?: Episode;
  seasonNumber?: number;
  downloadId?: string;
  protocol?: string;
  live?: Reading;
  status: string;
  trackedDownloadState?: string;
  trackedDownloadStatus?: string;
  size?: number;
  sizeleft?: number;
  timeleft?: string;
  estimatedCompletionTime?: string;
  errorMessage?: string;
  statusMessages?: {messages?: string[]}[];
};

function matches(entry: Pick<Entry, "job" | "expected">, item: Item) {
  const {media, selection} = entry.job;
  if (media.kind === "movie") return media.id === "movie:" + item.movie?.tmdbId;
  if (media.id !== "show:" + item.series?.tvdbId) return false;
  const episode = item.episode;
  const season = episode?.seasonNumber ?? item.seasonNumber;
  const picks = entry.expected ?? selection.picks;
  if (picks?.length) return picks.some(([s,n,id]) =>
    (id && id === episode?.tvdbId) || (s === season && n === episode?.episodeNumber));
  return (selection.season === "full" || selection.season === season) &&
    (selection.episode === undefined || selection.episode === episode?.episodeNumber);
}

function eta(item: Item) {
  if (item.live) return item.live.etaSeconds;
  const time = /^(?:(\d+)\.)?(\d+):(\d+):(\d+)(?:\.\d+)?$/.exec(item.timeleft ?? "");
  if (time) return (+time[1] || 0)*86400 + +time[2]*3600 + +time[3]*60 + +time[4];
  const end = Date.parse(item.estimatedCompletionTime ?? "");
  if (end > Date.now()) return Math.ceil((end-Date.now())/1000);
}

// Never expose raw service messages, release names or filesystem paths.
function importReason(item: Item) {
  const reason = [item.errorMessage, ...(item.statusMessages?.flatMap(m=>m.messages ?? []) ?? [])].join(" ");
  if (/permission|access.*denied/i.test(reason)) return "The server cannot access the downloaded files.";
  if (/space|disk full/i.test(reason)) return "There is not enough disk space to import the download.";
  if (/no files|no video|not a video/i.test(reason)) return "No eligible video files were found.";
  if (/not found|does not exist|missing path/i.test(reason)) return "The download folder could not be found.";
  if (/match|parse|unknown movie|unknown series/i.test(reason)) return "The server could not match the download to the request.";
  if (/upgrade|quality/i.test(reason)) return "The download did not meet the import quality rules.";
  return "The download needs manual review by the server owner.";
}

export function summarize(items: Item[]): Transfer | undefined {
  const blocked = items.find(i=>["importBlocked","importFailed"].includes(i.trackedDownloadState ?? "") ||
    (i.status === "completed" && ["warning","error"].includes(i.trackedDownloadStatus ?? "")));
  if (blocked) return {stage:"import_failed", message:importReason(blocked)};
  if (items.some(i=>i.status === "failed" || i.trackedDownloadState === "failed"))
    return {stage:"download_failed", message:"The download failed. Ask the server owner to check it."};

  // Sonarr can return one row per episode for a single season pack.
  const unique = new Map(items.map(i=>[i.downloadId?.toLowerCase() || i, i]));
  const pending = [...unique.values()].filter(i=>i.status !== "completed" &&
    !["importPending","importing","imported"].includes(i.trackedDownloadState ?? ""));
  if (!pending.length) {
    if (items.some(i=>i.trackedDownloadState !== "imported"))
      return {stage:"importing", message:"Download finished. Waiting for the library import."};
    return;
  }
  const downloading = pending.some(i=>i.status === "downloading");
  const paused = pending.some(i=>i.status === "paused");
  if (!downloading && !paused) return {stage:"queued", message:"Waiting for the download to start."};
  let size = 0, left = 0;
  for (const item of pending) {
    if (!item.size || item.size <= 0 || item.sizeleft == null || item.sizeleft < 0 || item.sizeleft > item.size) {
      size = 0;
      break;
    }
    size += item.size;
    left += item.sizeleft;
  }
  const times = pending.map(i=>i.status === "downloading" ? eta(i) ?? 0 : 0);
  return {
    stage: downloading ? "downloading" : "paused",
    message: pending.length === 1 ? "" : pending.length + " remaining downloads",
    percent: size ? Math.floor((size-left)*100/size + 1e-8) : undefined,
    bytesPerSecond: pending.every(i=>i.live) ? pending.reduce((sum,i)=>sum+i.live!.bytesPerSecond,0) : undefined,
    etaSeconds: times.every(t=>t > 0) ? Math.max(...times) : undefined
  };
}

async function queue(http: ArrHttpClient, kind: Kind) {
  const rows: Item[] = [];
  for (let page=1; page<=10; page++) {
    const data = await http.get<{records:Item[];totalRecords:number}>("/api/v3/queue", {
      page, pageSize: 100, ...(kind === "movie" ? {includeMovie:"true"} : {includeSeries:"true", includeEpisode:"true"})
    });
    rows.push(...data.records);
    if (!data.records.length || rows.length >= data.totalRecords || data.totalRecords == null) break;
  }
  return rows;
}

async function files(http: ArrHttpClient, id: string) {
  const [kind, provider] = id.split(":");
  if (kind === "movie") {
    const movies = await http.get<{tmdbId:number;hasFile:boolean}[]>("/api/v3/movie",{tmdbId:provider});
    return movies.some(m=>String(m.tmdbId) === provider && m.hasFile);
  }
  const shows = await http.get<{tvdbId:number;id:number}[]>("/api/v3/series",{tvdbId:provider});
  const show = shows.find(s=>String(s.tvdbId) === provider);
  if (!show) return false;
  const episodes = await http.get<Episode[]>("/api/v3/episode",{seriesId:show.id});
  return new Set(episodes.filter(e=>e.hasFile).flatMap(e=>[e.seasonNumber+":"+e.episodeNumber,"tvdb:"+e.tvdbId]));
}

export function createTransfers(config: MediaConfig): NonNullable<Catalog["transfers"]> {
  const client = ({url,apiKey}: {url:string;apiKey:string})=>new ArrHttpClient(url,apiKey,3500);
  const torrents = config.qbittorrent && createTorrentReader(config.qbittorrent);
  const clients = {movie:client(config.radarr), show:client(config.sonarr)};
  const queues = new Map<Kind,{until:number;data:Promise<Item[]>}>();
  const inventory = new Map<string,{until:number;data:ReturnType<typeof files>}>();
  const unavailable: Transfer = {stage:"unavailable", message:"Live progress is temporarily unavailable."};
  return async entries=>{
    const result = new Map<string,Transfer>();
    const now = Date.now();
    for (const [id, cached] of inventory) if (cached.until <= now) inventory.delete(id);
    await Promise.all((["movie","show"] as const).map(async kind=>{
      const jobs = entries.filter(({job})=>job.media.kind === kind &&
        ["found","partial","already_exists","unreleased","not_found"].includes(job.status));
      if (!jobs.length) return;
      const http = clients[kind];
      let snapshot = queues.get(kind);
      if (!snapshot || snapshot.until <= now) {
        snapshot = {until: now+5000, data: queue(http,kind)};
        queues.set(kind,snapshot);
      }
      const rows = await snapshot.data.catch(()=>undefined);
      // Never mutate the cached queue. Keep Arr import and failure states authoritative.
      const candidates = rows?.filter(row=>row.downloadId && row.protocol !== "usenet" &&
        ["downloading","paused","queued"].includes(row.status) &&
        (!row.trackedDownloadState || row.trackedDownloadState === "downloading") &&
        jobs.some(entry=>matches(entry,row))) ?? [];
      const readings = torrents && candidates.length ? await torrents(candidates.map(row=>row.downloadId!)) : undefined;
      const current = rows?.map(row=>{
        const live = readings?.get(row.downloadId?.toLowerCase() ?? "");
        if (!live || !candidates.includes(row)) return row;
        return {...row, status:live.status, size:live.size, sizeleft:live.sizeleft, live};
      });
      let checks = 0;
      await Promise.all(jobs.map(async entry=>{
        const {job,expected} = entry;
        const id = job.media.id;
        if (!current) {
          if (["found","already_exists"].includes(job.status)) result.set(job.id, unavailable);
          return;
        }
        const matched = current.filter(row=>matches(entry,row));
        const transfer = summarize(matched);
        if (transfer) {
          inventory.delete(id);
          result.set(job.id,transfer);
          return;
        }
        // Queue disappearance alone does not prove an import. Bound lookups for old requests.
        if (!["found","partial","already_exists"].includes(job.status) && !matched.length) return;
        let cached = inventory.get(id);
        if (!cached) {
          if (++checks > 4) return;
          cached = {until:now+60000,data:files(http,id)};
          inventory.set(id,cached);
        }
        const owned = await cached.data.catch(()=>undefined);
        if (owned === undefined) result.set(job.id,unavailable);
        else if (owned === true || (owned && expected?.length && expected.every(([s,n,t])=>
          owned.has(s+":"+n) || (t && owned.has("tvdb:"+t)))))
          result.set(job.id,{stage:"awaiting_plex",message:"Imported. Waiting for Plex to update its library."});
      }));
    }));
    return result;
  };
}
