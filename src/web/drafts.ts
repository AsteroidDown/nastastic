import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Draft, Media } from "./types.js";

export type Drafts = {
  list(owner: string): Promise<Draft[]>;
  save(owner: string, media: Media, season?: number | "full", episode?: number, picks?: Draft["picks"]): Promise<Draft>;
  remove(owner: string, id: string): Promise<void>;
};

export class DraftLimitError extends Error {
  constructor() {
    super("You have 100 saved requests. Remove one before saving another.");
  }
}

// Store display metadata and provider IDs only. Playback and local artwork URLs
// belong to a particular Plex session, and availability can change over time.
export function snapshot(media: Media): Media {
  const { id, kind, title, year, overview, genres, runtime, rating, seasons } = media;
  if (!/^(movie|show):[1-9]\d{0,9}$/.test(id) || !id.startsWith(kind + ":")) {
    throw new Error("A provider ID is required.");
  }
  const result: Media = { id, kind, title, year };
  if (overview) result.overview = overview;
  if (genres) result.genres = genres;
  if (runtime) result.runtime = runtime;
  if (rating) result.rating = rating;
  if (seasons) result.seasons = seasons;
  if (media.poster && URL.canParse(media.poster)) {
    const url = new URL(media.poster);
    if (url.protocol === "https:" && ["image.tmdb.org", "artworks.thetvdb.com", "images.thetvdb.com", "thetvdb.com"].includes(url.host)) {
      result.poster = url.origin + url.pathname;
    }
  }
  return result;
}

export function createDrafts(dir = ".data"): Drafts {
  function filename(owner: string) {
    if (!owner) throw new Error("An account is required.");
    const key = createHash("sha256").update(owner).digest("hex");
    return join(dir, `drafts-${key}.json`);
  }

  async function read(path: string): Promise<Draft[]> {
    try {
      const drafts = JSON.parse(await readFile(path, "utf8"));
      if (!Array.isArray(drafts)) throw new Error("Invalid saved requests.");
      return drafts;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  async function write(path: string, drafts: Draft[]) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const temp = path + "." + randomUUID() + ".tmp";
    try {
      await writeFile(temp, JSON.stringify(drafts), { flag: "wx", mode: 0o600 });
      await rename(temp, path);
    } finally {
      await rm(temp, { force: true });
    }
  }

  // Serialize read-modify-write operations from simultaneous tabs in this server.
  let tail = Promise.resolve();
  function run<T>(operation: () => Promise<T>): Promise<T> {
    const result = tail.then(operation);
    tail = result.then(() => {}, () => {});
    return result;
  }

  return {
    list: owner => run(() => read(filename(owner))),
    save: (owner, media, season, episode, picks) => run(async () => {
      const path = filename(owner);
      const drafts = await read(path);
      const existing = drafts.find(draft => draft.media.id === media.id && draft.season === season && draft.episode === episode && JSON.stringify(draft.picks) === JSON.stringify(picks));
      if (existing) return existing;
      if (drafts.length >= 100) throw new DraftLimitError();
      const draft: Draft = { id: randomUUID(), media: snapshot(media), createdAt: new Date().toISOString() };
      if (picks) draft.picks = picks;
      if (season !== undefined) draft.season = season;
      if (episode !== undefined) draft.episode = episode;
      await write(path, [draft, ...drafts]);
      return draft;
    }),
    remove: (owner, id) => run(async () => {
      const path = filename(owner);
      const drafts = await read(path);
      const remaining = drafts.filter(draft => draft.id !== id);
      if (remaining.length !== drafts.length) await write(path, remaining);
    })
  };
}
