import { closeSync, constants, fstatSync, openSync, readFileSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { snapshot } from "./drafts.js";
import type { Entry } from "./storage.js";
import type { Job } from "./types.js";

const messages = {
  searching: "Searching for releases…",
  found: "A download was found or is already queued.",
  already_exists: "Waiting for confirmation from Plex.",
  failed: "The Discord request failed.",
  partial: "Some downloads were queued.",
  manual_options: "Choose a release in Discord.",
  search_failed: "The search failed.",
  unreleased: "Monitoring for release.",
  not_found: "No matching release was queued."
};

function decode(raw: string, id: string, revision: number): Entry {
  const value = JSON.parse(raw);
  const {mediaId, requester, title, year, quality, season, poster, createdAt, status} = value;
  const text = (v:unknown, limit:number) => typeof v==="string" && v.trim() && v.length<=limit;
  if (value.id !== id || value.revision !== revision || typeof mediaId !== "string" ||
      !/^(movie|show):[1-9]\d{0,9}$/.test(mediaId) || !text(requester,128) || !text(title,512) ||
      !text(quality,128) || !Number.isInteger(year) || typeof createdAt !== "string" ||
      !Number.isFinite(Date.parse(createdAt)) || typeof status !== "string" || !Object.hasOwn(messages,status) ||
      (mediaId.startsWith("movie:") ? season !== undefined :
        season !== "full" && !(Number.isSafeInteger(season) && season > 0))) throw new Error("Invalid Discord event");
  const media = snapshot({id:mediaId,kind:mediaId.startsWith("movie:")?"movie":"show",title,year,
    poster:typeof poster==="string"?poster:undefined});
  const state = status as keyof typeof messages;
  const job: Job = {
    id:"discord-"+id, source:"discord", requester, media, selection:{id:mediaId,quality,season},
    createdAt:new Date(createdAt).toISOString(),status:state,message:messages[state]
  };
  return {job,owner:"discord",revision};
}

// Single-process importer. Only acknowledge events once their sanitized record is durable.
export function importDiscord(dir: string, jobs: Entry[], save: (entry:Entry)=>void) {
  let changed = false;
  try {
    for (const name of readdirSync(dir)) {
      const match = /^discord-([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})-([1-4])\.event$/.exec(name);
      if (!match) continue;
      const revision = Number(match[2]);
      const path = join(dir,name);
      try {
        const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        let next: Entry;
        try {
          const info = fstatSync(fd);
          if (!info.isFile() || info.size>16384) throw new Error("Invalid event file");
          next = decode(readFileSync(fd,"utf8"),match[1],revision);
        } finally { closeSync(fd); }
        const index = jobs.findIndex(e=>e.job.id===next.job.id);
        const previous = jobs[index];
        if ((previous?.revision ?? 0) < revision && previous?.job.status !== "complete") {
          save(next);
          if (previous) jobs[index] = next;
          else jobs.push(next);
          changed = true;
        }
        unlinkSync(path);
      } catch {
        console.warn("Could not import Discord history event. Check format and shared folder permissions.");
      }
    }
  } catch {
    console.warn("Could not read Discord request history. Check the shared folder.");
  }
  if (changed) jobs.sort((a,b)=>b.job.createdAt.localeCompare(a.job.createdAt));
  for (const entry of jobs) {
    if (entry.job.source==="discord" && entry.job.status==="searching" &&
        Date.parse(entry.job.createdAt)<Date.now()-3600000) {
      entry.job.status="interrupted";
      entry.job.message="No recent update from Discord.";
      save(entry);
    }
  }
}
