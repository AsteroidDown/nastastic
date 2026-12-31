import type { MediaConfig } from "../config.js";

type Torrent = {
  hash: string;
  state: string;
  progress: number;
  size: number;
  dlspeed: number;
  eta: number;
};

export type Reading = {
  status: "downloading" | "paused" | "queued" | "completed" | "failed";
  size: number;
  sizeleft: number;
  bytesPerSecond: number;
  etaSeconds?: number;
};

function reading(t: Torrent): Reading | undefined {
  if (!Number.isFinite(t.progress) || t.progress < 0 || t.progress > 1 ||
      !Number.isFinite(t.size) || t.size < 0) return;
  let status: Reading["status"];
  if (["error","missingFiles"].includes(t.state)) status = "failed";
  else if (t.progress === 1) status = "completed";
  else if (["pausedDL","stoppedDL"].includes(t.state)) status = "paused";
  else if (["queuedDL","checkingDL","allocating","checkingResumeData"].includes(t.state)) status = "queued";
  else if (["downloading","forcedDL","stalledDL","metaDL","forcedMetaDL"].includes(t.state)) status = "downloading";
  else return;
  const bytesPerSecond = status === "downloading" && Number.isFinite(t.dlspeed) ? Math.max(0,t.dlspeed) : 0;
  return {
    status, size:t.size, sizeleft:t.size*(1-t.progress), bytesPerSecond,
    // qBittorrent uses 8640000 for an unknown ETA.
    etaSeconds: bytesPerSecond && t.eta > 0 && t.eta < 8640000 ? t.eta : undefined
  };
}

export function createTorrentReader(config: NonNullable<MediaConfig["qbittorrent"]>) {
  const {url, username, password} = config;
  let cookie: string | undefined;
  let login: Promise<void> | undefined;
  let retryAt = 0;
  const cache = new Map<string,{until:number;data:Promise<Map<string,Reading>>}>();

  function request(path:string, body?: URLSearchParams) {
    return fetch(url+"/api/v2/"+path, {
      method: body ? "POST" : "GET", body, redirect:"error", signal:AbortSignal.timeout(2500),
      headers: {Referer:url+"/", Origin:new URL(url).origin, ...(cookie && {Cookie:cookie})}
    });
  }

  async function authenticate() {
    if (!username || !password || cookie) return;
    login ??= (async ()=>{
      const response = await request("auth/login",new URLSearchParams({username,password}));
      const sid = response.headers.getSetCookie().find(value=>value.startsWith("SID="))?.split(";")[0];
      if (!response.ok || !sid || sid === "SID=") {
        retryAt = Date.now()+300000;
        throw new Error("Login rejected");
      }
      cookie = sid;
    })().finally(()=>{login=undefined;});
    await login;
  }

  async function read(hashes: string[]) {
    const data = new Map<string,Reading>();
    try {
      await authenticate();
      const session = cookie;
      const path = "torrents/info?"+new URLSearchParams({hashes:hashes.join("|")});
      let response = await request(path);
      if ((response.status === 403 || response.status === 401) && session) {
        if (cookie === session) cookie = undefined;
        await authenticate();
        response = await request(path);
      }
      if (!response.ok) throw new Error("Read failed");
      const torrents: Torrent[] = await response.json();
      for (const torrent of torrents) {
        const value = reading(torrent);
        if (value) data.set(torrent.hash.toLowerCase(),value);
      }
    } catch {
      if (retryAt <= Date.now()) {
        retryAt = Date.now()+30000;
        console.warn("qBittorrent unavailable. Using Radarr and Sonarr queue data.");
      } else if (retryAt > Date.now()+30000) {
        console.warn("qBittorrent login rejected. Check the website's Web UI credentials.");
      }
    }
    return data;
  }

  return async (ids:string[])=>{
    const now = Date.now();
    const hashes = [...new Set(ids.map(id=>id.toLowerCase()).filter(id=>/^[a-f0-9]{40}([a-f0-9]{24})?$/.test(id)))].sort();
    for (const [key,value] of cache) if (value.until <= now) cache.delete(key);
    const result = new Map<string,Reading>();
    for (let i=0;i<hashes.length && now>=retryAt;i+=50) {
      const batch = hashes.slice(i,i+50);
      const key = batch.join("|");
      let hit = cache.get(key);
      if (!hit) {
        hit = {until:Date.now()+2500,data:read(batch)};
        cache.set(key,hit);
      }
      for (const [hash,value] of await hit.data) result.set(hash,value);
    }
    return result;
  };
}
