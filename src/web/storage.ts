import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Job } from "./types.js";

export type Entry = {
  revision?: number;
  owner: string;
  job: Job;
  // Freeze the missing, already-aired episodes at submission, including whole-season requests.
  expected?: [number, number, number?][];
};
type Credentials = { expires: number; owner: string; clientId: string; token: string };

function write(path: string, value: unknown) {
  const tmp = path + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(tmp, JSON.stringify(value), { flag: "wx", mode: 0o600 });
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, {force:true});
  }
}

export function createStorage(dir: string, machine: string) {
  const root = join(dir, createHash("sha256").update(machine).digest("hex"));
  const history = join(root, "requests");
  const sessions = join(root, "sessions");
  for (const path of [history, sessions]) mkdirSync(path, {recursive:true, mode:0o700});
  const valid = (key: string) => /^[a-f0-9]{64}$/.test(key);
  const file = (key: string) => join(sessions, createHash("sha256").update(key).digest("hex"));
  function prune() {
    for (const name of readdirSync(sessions).filter(valid)) {
      const path = join(sessions, name);
      if (JSON.parse(readFileSync(path,"utf8")).expires <= Date.now()) rmSync(path);
    }
  }
  prune();
  return {
    // The random HttpOnly cookie is the key. Neither the key nor plaintext Plex credentials live on disk.
    remember(key: string, credentials: Credentials) {
      prune();
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", Buffer.from(key, "hex"), iv);
      const data = Buffer.concat([cipher.update(JSON.stringify(credentials)), cipher.final()]);
      write(file(key), {expires: credentials.expires, iv:iv.toString("hex"),
        tag:cipher.getAuthTag().toString("hex"), data:data.toString("base64")});
    },
    restore(key: string): Credentials | undefined {
      if (!valid(key)) return;
      let raw: string;
      try { raw = readFileSync(file(key), "utf8"); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
        throw error;
      }
      const {iv, tag, data} = JSON.parse(raw);
      const cipher = createDecipheriv("aes-256-gcm", Buffer.from(key,"hex"), Buffer.from(iv,"hex"));
      cipher.setAuthTag(Buffer.from(tag,"hex"));
      const value: Credentials = JSON.parse(Buffer.concat([cipher.update(Buffer.from(data,"base64")), cipher.final()]).toString());
      if (value.expires > Date.now()) return value;
      rmSync(file(key), {force:true});
    },
    forget(key: string) {
      if (valid(key)) rmSync(file(key), {force:true});
    },
    save(entry: Entry) {
      write(join(history, entry.job.id + ".json"), entry);
    },
    list(): Entry[] {
      return readdirSync(history).filter(name=>name.endsWith(".json")).map(name=>{
        const entry: Entry = JSON.parse(readFileSync(join(history,name),"utf8"));
        if (entry.job.status === "searching" && entry.job.source !== "discord") {
          entry.job.status = "interrupted";
          entry.job.message = "Search interrupted by a restart. Check availability before retrying.";
        }
        return entry;
      }).sort((a,b)=>b.job.createdAt.localeCompare(a.job.createdAt));
    }
  };
}
