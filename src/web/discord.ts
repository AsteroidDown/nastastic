import { writeFile, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { Job, Selection } from "./types.js";

export type RequestAlert = (job: Job, requester: string) => Promise<void>;

function scope({picks, season, episode}: Selection) {
  if (picks?.length) {
    const groups = new Map<number,number[]>();
    for (const [s,n] of picks) {
      if (!groups.has(s)) groups.set(s,[]);
      groups.get(s)!.push(n);
    }
    return picks.length + (picks.length === 1 ? " episode" : " episodes") + " · " +
      [...groups].map(([s,ns]) => "S"+s+" E"+ns.join(", ")).join(" · ");
  }
  if (season === "full") return "Full series";
  if (season) return "Season " + season + (episode ? " · Episode " + episode : "");
  return "Movie";
}

// A single bot consumes only finished JSON files on the shared volume.
export function discordAlerts(directory?: string): RequestAlert | undefined {
  if (!directory?.trim()) return;
  return async ({ id, media, selection, createdAt }, requester) => {
    const alert = {
      title: (media.title + (media.year ? " (" + media.year + ")" : "")).slice(0, 256),
      mediaId: media.id,
      requester: requester.replace(/[\r\n]/g, " ").slice(0, 128) || "Plex user",
      service: media.kind === "show" ? "Sonarr" : "Radarr",
      selection: scope(selection).slice(0, 1024),
      createdAt
    };
    const pending = join(directory, id + ".tmp");
    await writeFile(pending, JSON.stringify(alert), { flag: "wx", mode: 0o600 });
    try {
      await rename(pending, join(directory, id + ".json"));
    } catch (error) {
      await unlink(pending).catch(() => {});
      throw error;
    }
  };
}
