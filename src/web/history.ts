import { lookupTitle } from "./title.js";
import { PlexAccessDenied } from "./plex-library.js";
import type { Viewer } from "./viewer.js";
import type { Entry } from "./storage.js";

// Coalesce repeated polling by title and viewer. Never share Plex inventory between users.
type Cached = {until:number; data: Promise<Set<string>>};
const inventories = new WeakMap<Viewer, Map<string, Cached>>();
function inventory(viewer: Viewer, id: string) {
  const cache = inventories.get(viewer) ?? new Map<string, Cached>();
  inventories.set(viewer, cache);
  const previous = cache.get(id);
  if (previous && previous.until > Date.now()) return previous.data;
  const data = viewer.episodes(id).then(rows=>new Set(rows.flatMap(e=>[e.season+":"+e.number, "tvdb:"+e.tvdb])))
    .catch(error=>{ cache.delete(id); throw error; });
  cache.set(id, {until:Date.now()+60000, data});
  return data;
}

// Discord requests cover a season or the series. Use episodes aired at request time.
// For an upcoming premiere, wait for its first air date instead of counting future episodes.
const nextLookup = new WeakMap<Entry, number>();
async function expectedEpisodes(entry: Entry, lookup: typeof lookupTitle, save: (entry:Entry)=>void) {
  if (entry.expected || entry.job.source !== "discord") return entry.expected;
  if ((nextLookup.get(entry) ?? 0) > Date.now()) return;
  nextLookup.set(entry, Date.now()+300000);
  const {media,selection,createdAt} = entry.job;
  const info = await lookup(media.id);
  if (info.incomplete || info.media.id !== media.id) return;
  const episodes = info.episodes.filter(e=>selection.season==="full" || selection.season===e.season);
  const aired = episodes.filter(e=>Date.parse(e.airDate ?? "") <= Date.parse(createdAt));
  const selected = aired.length ? aired : episodes.filter(e=>Date.parse(e.airDate ?? "") <= Date.now());
  if (!selected.length) return;
  entry.expected = selected.map(e=>[e.season,e.number,e.tvdb]);
  save(entry);
  return entry.expected;
}

export async function reconcile(entries: Entry[], viewer: Viewer, save: (entry: Entry)=>void, lookup = lookupTitle) {
  const progress = new Map<string, {ready:number; total:number}>();
  const pending = entries.filter(({job})=>job.status !== "complete" && job.status !== "searching");
  if (!pending.length) return;
  const library = await viewer.library();
  const queue = pending.values();
  async function worker() {
    for (const entry of queue) {
      const {job} = entry;
      if (!library.byId.has(job.media.id)) continue;
      if (job.media.kind === "show") {
        try {
          const expected = await expectedEpisodes(entry, lookup, save);
          if (!expected?.length) continue;
          const owned = await inventory(viewer, job.media.id);
          const ready = expected.filter(([s,n,tvdb])=>
            (tvdb && owned.has("tvdb:"+tvdb)) || owned.has(s+":"+n)).length;
          if (ready < expected.length) {
            if (ready) progress.set(job.id, {ready,total:expected.length});
            continue;
          }
        } catch (error) {
          if (error instanceof PlexAccessDenied) throw error;
          continue;
        }
      }
      if (job.status === "complete") continue;
      const complete = {...job, status:"complete" as const, message:"Added to Plex.", completedAt:new Date().toISOString()};
      save({...entry,job:complete});
      entry.job = complete;
    }
  }
  await Promise.all([worker(),worker(),worker()]);
  return progress;
}
