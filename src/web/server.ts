import type { RequestAlert } from "./discord.js";
import { titleService, lookupTitle } from "./title.js";
import type { Entry, createStorage } from "./storage.js";
import { importDiscord } from "./discord-history.js";
import { reconcile } from "./history.js";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, join } from "node:path";
import type { Catalog, DemoCatalog, Job, Selection, Session, Media, Kind, Episode, SearchResponse } from "./types.js";

import { type Viewer, webOrigin } from "./viewer.js";
import { ConnectionIssue, openViewer, type Setup, type Target } from "./discovery.js";
import { createDrafts, DraftLimitError, type Drafts } from "./drafts.js";
import { createMetadata, type Metadata } from "./metadata.js";
import { PlexAccessDenied } from "./plex-library.js";

type Options = { storage?: ReturnType<typeof createStorage>; lookup?: typeof lookupTitle; staticDir?: string; metadata?: Metadata; drafts?: Drafts } & (
  | { mode: "demo"; catalog: DemoCatalog }
  | ({ mode: "plex"; catalog?: never } & (Target | Setup))
  | ({ mode: "live"; catalog: Catalog; discordDir?: string; notify?: RequestAlert } & Target)
);

const lifetimeSeconds = 30 * 86400;
const maxSessions = 256;
const maxJobs = 100;
const contentTypes = new Map(Object.entries({
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".avif": "image/avif",
  ".webp": "image/webp",
  ".webmanifest": "application/manifest+json",
  ".woff": "font/woff",
  ".woff2": "font/woff2"
}));

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

async function serveFile(response: ServerResponse, dir: string, path: string): Promise<void> {
  const name = path === "/" ? "index.html" : path.slice(1);
  const type = contentTypes.get(extname(name));
  if (!type || name.split("/").some(part => !/^[\w-][\w.-]*$/.test(part))) {
    return json(response, 404, { error: "File not found." });
  }
  const contents = await readFile(join(dir, name)).catch(() => undefined);
  if (!contents) return json(response, 404, { error: "File not found." });
  if (name.startsWith("assets/")) response.setHeader("Cache-Control", "public, max-age=86400");
  response.writeHead(200, { "Content-Type": type });
  response.end(contents);
}

async function readBody(request: IncomingMessage): Promise<Record<string, unknown> | undefined> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 65536) return;
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (length > 4096 && !Array.isArray(value?.picks)) return;
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch {
    return;
  }
}

type History = Entry[];
type Login = { expires: number; owner: string; viewer?: Viewer };
type Pending = { expiresAt: number; id: number; code: string; clientId: string };

function validateSeason(media: Media, season: unknown): season is Selection["season"] {
  if (media.kind === "movie") return season === undefined;
  return season === "full" || (typeof season === "number" && Boolean(media.seasons?.includes(season)));
}

async function submit(
  response: ServerResponse,
  catalog: Catalog,
  jobs: History,
  drafts: Drafts | undefined,
  owner: string,
  { id, season, quality, episode }: Record<string, unknown>, allowed?: number[], picks?: Selection["picks"],
  onAccepted?: (job:Job)=>void, persist?: (entry:Entry)=>void, requester?:string, expected?: Entry["expected"]
): Promise<void> {
  if (typeof id !== "string" || !id || id.length > 128 || typeof quality !== "string") {
    return json(response, 400, { error: "Choose a title and quality." });
  }
  const media = await catalog.resolve(id);
  if (!media) return json(response, 404, { error: "Please search for this title again." });
  if (!catalog.qualities[media.kind].includes(quality)) {
    return json(response, 400, { error: "Choose a supported quality." });
  }
  if (!validateSeason(media, season)) return json(response, 400, { error: "Choose a valid season." });
  const selection: Selection = { id, quality, ...(picks && {picks}), ...(typeof episode === "number" && { episode }), ...(season !== undefined && { season }) };

  // Sonarr updates the whole series when changing monitored seasons. Serialize writes by title.
  const active = jobs.filter(({ job }) => job.status === "searching" && !job.source);
  const existing = active.find(({ job }) => job.media.id === media.id);
  if (existing) {
    if (existing.owner === owner && existing.job.selection.quality === quality && existing.job.selection.season === season && existing.job.selection.episode === episode && JSON.stringify(existing.job.selection.picks) === JSON.stringify(picks)) {
      return json(response, 202, existing.job);
    }
    return json(response, 409, { error: "A request for this title is still running. Try again when it finishes." });
  }
  if (active.length >= 3) return json(response, 429, { error: "Three requests are already running. Try again shortly." });
  const job: Job = {
    id: randomUUID(), media, selection, requester, createdAt: new Date().toISOString(),
    status: "searching", message: "Searching for releases…"
  };
  const entry = {owner, job, expected};
  persist?.(entry);
  jobs.unshift(entry);
  onAccepted?.(job);
  if (!persist && jobs.length > maxJobs) {
    let oldest = jobs.length - 1;
    while (jobs[oldest].job.status === "searching") oldest--;
    jobs.splice(oldest, 1);
  }
  // Only explicit confirmation in live mode consumes a matching draft.
  if (drafts) {
    try {
      const draft = (await drafts.list(owner)).find(d => d.media.id === id && d.season === season && d.episode === episode && JSON.stringify(d.picks) === JSON.stringify(picks));
      if (draft) await drafts.remove(owner, draft.id);
    } catch {
      console.warn("Could not clear a submitted draft.");
    }
  }
  json(response, 202, job);

  // Season searches may last several minutes. Closing the browser must not restart a grab.
  try {
    if (picks) {
      const groups = new Map<number, number[]>();
      for (const [s,n] of picks) {
        if (!groups.has(s)) groups.set(s, []);
        groups.get(s)!.push(n);
      }
      const outcomes = [];
      for (const [s,numbers] of groups) {
        const result = await catalog.request({id, quality, season:s}, numbers)
          .catch(() => ({status:"failed" as const, message:"Search failed."}));
        outcomes.push(result);
      }
      const first = outcomes[0];
      const same = outcomes.every(r=>r.status===first.status);
      job.status = same ? first.status : "partial";
      job.message = same ? first.message : outcomes.map((r,i)=> "Season " + [...groups.keys()][i] + " · " + r.message).join(" ");
      return;
    }
    const result = await catalog.request(selection, allowed);
    job.status = result.status;
    job.message = result.message;
  } catch {
    job.status = "failed";
    job.message = "The request could not be completed. Check with the server owner before retrying.";
  } finally {
    persist?.(entry);
  }
}

export function createWebServer(options: Options): Server {
  const { catalog, mode, staticDir = "dist/web" } = options;
  const origin = mode !== "demo" ? webOrigin(options.origin) : undefined;
  const setup = "owned" in options ? options : undefined;
  let target: Target | undefined = "library" in options ? options : undefined;
  if (setup && new URL(setup.origin).hostname !== "127.0.0.1") throw new Error("Setup requires localhost.");
  const choices = new Map<string, {
    token: string; clientId: string; servers: NonNullable<Session["servers"]>;
  }>();
  const sessions = new Map<string, Login>();
  const pending = new Map<string, Pending>();
  const attempts = new Map<string, { until: number; count: number }>();
  const store = options.storage;
  const jobs: History = mode === "live" && store ? store.list() : [];
  const title = titleService(options.lookup);
  // Cache only public episode listings. Check viewer access even on cache hits.
  const schedules = new Map<string, {expires:number; data:Promise<CalendarEpisode[]>}>();
  type CalendarEpisode = Pick<Episode,"season"|"number"|"title"|"airDate">;
  function schedule(id:string) {
    const hit = schedules.get(id);
    if (hit && hit.expires > Date.now()) return hit.data;
    // Leave a timezone buffer around the rolling three months filtered in the browser.
    const start = Date.now() - 2*86400000;
    const data = (options.lookup ?? lookupTitle)(id).then(info =>
      info.episodes.flatMap(({season,number,title,airDate})=>{
        const date = Date.parse(airDate ?? "");
        return date >= start && date < start + 102*86400000 ? [{season,number,title,airDate}] : [];
      })
    ).catch(error=>{ schedules.delete(id); throw error; });
    if (schedules.size >= 1000) schedules.delete(schedules.keys().next().value!);
    schedules.set(id,{expires:Date.now()+6*3600000,data});
    return data;
  }
  const metadata = options.metadata ?? createMetadata();
  const drafts = options.drafts ?? createDrafts();

  async function discover(query: string, kind?: Kind): Promise<SearchResponse> {
    if (!catalog) return metadata.search(query, kind);
    if (catalog.discover) return catalog.discover(query, kind);
    const items = await catalog.search(query);
    return { items: kind ? items.filter(item => item.kind === kind) : items, unavailable: [] };
  }

  const cookie = mode !== "demo" ? "nastastic_live" : "nastastic_demo";

  async function route(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (setup && (request.socket.remoteAddress !== "127.0.0.1" || request.headers.host !== new URL(setup.origin).host)) {
      return json(response, 403, { error: "Use the local setup address." });
    }
    const url = new URL(request.url || "/", "http://localhost");
    const path = url.pathname;
    if (request.method !== "GET" && request.method !== "POST" && request.method !== "HEAD") {
      return json(response, 405, { error: "Method not allowed." });
    }
    if (!path.startsWith("/api/") && request.method !== "POST") {
      return serveFile(response, staticDir, path);
    }
    function getCookie(name: string) {
      return request.headers.cookie?.split(/;\s*/).find(pair => pair.startsWith(name + "="))?.slice(name.length + 1) ?? "";
    }
    const cookies: string[] = [];
    function setCookie(name: string, value: string, age: number) {
      const secure = origin?.startsWith("https:") ? "; Secure" : "";
      cookies.push(`${name}=${value}; Path=/; Max-Age=${age}; HttpOnly; SameSite=Strict${secure}`);
      response.setHeader("Set-Cookie", cookies);
    }
    const key = getCookie(cookie);
    function forget() {
      sessions.delete(key);
      store?.forget(key);
    }
    let session = sessions.get(key);
    if (session && session.expires <= Date.now()) {
      forget();
      session = undefined;
    }
    const flow = getCookie("nastastic_flow");
    const choice = choices.get(flow);
    function sendSession() {
      const info: Session = {
        ...(setup && !target && { setup: true, servers: choices.get(flow)?.servers }),
        mode, authenticated: Boolean(session), name: session?.viewer?.name,
        qualities: session && catalog ? catalog.qualities : { movie: [], show: [] }
      };
      json(response, 200, info);
    }
    function signIn(viewer?: Viewer, credentials?: {clientId:string; token:string}) {
      forget();
      if (sessions.size >= maxSessions) sessions.delete(sessions.keys().next().value!);
      const token = randomBytes(32).toString("hex");
      session = { expires: Date.now() + lifetimeSeconds * 1000, owner: viewer?.id ?? randomUUID(), viewer };
      if (credentials) store?.remember(token, { ...credentials, expires:session.expires, owner:session.owner });
      sessions.set(token, session);
      setCookie(cookie, token, lifetimeSeconds);
      sendSession();
    }
    const route = `${request.method} ${path}`;
    let body: Record<string, unknown> | undefined;
    if (request.method === "POST") {
      const { origin: source, host } = request.headers;
      if (!host || (origin ? source !== origin : source !== `http://${host}` && source !== `https://${host}`)) {
        return json(response, 403, { error: "Only same-origin requests are allowed." });
      }
      if (request.headers["content-type"]?.split(";")[0].trim() !== "application/json") {
        return json(response, 415, { error: "Expected a JSON request." });
      }
      body = await readBody(request);
      if (!body) return json(response, 400, { error: "Invalid request body." });
    }
    if (route === "POST /api/logout") {
      choices.delete(flow);
      forget();
      pending.delete(flow);
      session = undefined;
      setCookie(cookie, "", 0);
      return sendSession();
    }
    if (route === "POST /api/plex/start" && options.mode !== "demo") {
      const address = request.socket.remoteAddress ?? "";
      const now = Date.now();
      for (const [ip, entry] of attempts) if (entry.until <= now) attempts.delete(ip);
      for (const [nonce, pin] of pending) if (pin.expiresAt <= now) pending.delete(nonce);
      const attempt = attempts.get(address) ?? { until: now + 60_000, count: 0 };
      if (attempt.count >= 15 || attempts.size >= 1024 || pending.size >= maxSessions) {
        return json(response, 429, { error: "Too many attempts. Try again in a minute." });
      }
      attempt.count++;
      attempts.set(address, attempt);
      const previous = getCookie("nastastic_device");
      const clientId = /^[0-9a-f-]{36}$/.test(previous) ? previous : randomUUID();
      const pin = await options.auth.start(clientId, origin + "/?plex=return");
      const nonce = randomUUID();
      pending.delete(flow);
      choices.delete(flow);
      pending.set(nonce, { id: pin.id, code: pin.code, expiresAt: pin.expiresAt, clientId });
      setCookie("nastastic_device", clientId, 365 * 86400);
      setCookie("nastastic_flow", nonce, 300);
      return json(response, 200, { url: pin.url });
    }
    async function selectServer(id: string, clientId: string, token: string) {
      if (!setup || target) return json(response, 409, { error: "Setup is already complete." });
      const selected = setup.target(id);
      const viewer = await openViewer(selected, clientId, token, true);
      // Exclusive file creation prevents racing setup attempts from switching servers.
      await setup.save(id);
      target = selected;
      choices.clear();
      pending.clear();
      setCookie("nastastic_flow", "", 0);
      signIn(viewer);
    }
    try {
      if (route === "POST /api/plex/select" && setup && !target) {
        if (!choice || choice.clientId !== getCookie("nastastic_device")) {
          return json(response, 400, { error: "Selection expired. Sign in again." });
        }
        if (typeof body?.id !== "string" || !choice.servers.some(server => server.id === body.id)) {
          return json(response, 400, { error: "Select one of your own Plex servers." });
        }
        return await selectServer(body.id, choice.clientId, choice.token);
      }
      if (route === "POST /api/plex/finish" && options.mode !== "demo") {
        const pin = pending.get(flow);
        pending.delete(flow);
        setCookie("nastastic_flow", "", 0);
        if (!pin || pin.expiresAt <= Date.now() || getCookie("nastastic_device") !== pin.clientId) {
          return json(response, 400, { error: "Sign-in expired. Start again in this browser." });
        }
        const token = await options.auth.exchange(pin.clientId, pin.id, pin.code);
        if (!token) return json(response, 401, { error: "Plex sign-in was not completed. Please try again." });
        if (target) return signIn(await openViewer(target, pin.clientId, token), {clientId:pin.clientId, token});
        if (!setup) throw new PlexAccessDenied();
        const servers = await setup.owned(pin.clientId, token);
        if (!servers.length) {
          return json(response, 403, { error: "No owned Plex servers found. Sign in with the server owner's account." });
        }
        if (servers.length === 1) return await selectServer(servers[0].id, pin.clientId, token);
        choices.set(flow, { token, clientId: pin.clientId, servers });
        setTimeout(() => choices.delete(flow), 300_000).unref();
        setCookie("nastastic_flow", flow, 300);
        return sendSession();
      }
      if (!session && store && target) {
        const saved = store.restore(key);
        if (saved) {
          const viewer = await openViewer(target, saved.clientId, saved.token);
          if (viewer.id !== saved.owner) throw new PlexAccessDenied();
          // Logout may have run while Plex was responding.
          if (store.restore(key)) {
            session = {viewer, owner:saved.owner, expires:saved.expires};
            if (sessions.size >= maxSessions) sessions.delete(sessions.keys().next().value!);
            sessions.set(key, session);
          }
        }
      }
      if (route === "GET /api/session") {
        if (mode === "demo" && !session) return signIn();
        await session?.viewer?.verify(true);
        return sendSession();
      }
      if (!session || (mode !== "demo" && !session.viewer)) return json(response, 401, { error: "Please sign in again." });
      const { viewer, owner } = session;
      await viewer?.verify(request.method === "POST");
      if (viewer && route === "GET /api/calendar") {
        const id = url.searchParams.get("id") ?? "";
        if (!/^show:[1-9]\d{0,9}$/.test(id) || (await viewer.library()).byId.get(id)?.kind !== "show") {
          return json(response,404,{error:"Show not in library."});
        }
        return json(response,200,await schedule(id));
      }
      if (viewer && route === "GET /api/episode-dates") {
        return json(response, 200, await viewer.episodeDates());
      }
      if (route === "GET /api/browse") {
        const items = options.mode === "demo" ? await options.catalog.browse() : (await viewer!.library()).items;
        return json(response, 200, items);
      }
      if (viewer && request.method === "GET" && path.startsWith("/api/artwork/")) {
        const image = await viewer.artwork(path);
        if (!image) return json(response, 404, { error: "Artwork unavailable." });
        response.writeHead(200, { "Content-Type": image.type });
        response.end(image.data);
        return;
      }
      if (route === "GET /api/search" || route === "GET /api/discover") {
        const query = url.searchParams.get("q")?.trim();
        if (!query || query.length > 128) return json(response, 400, { error: "Enter a title up to 128 characters long." });
        if (route === "GET /api/discover") {
          const kind = url.searchParams.get("kind") ?? undefined;
          if (kind !== undefined && kind !== "show" && kind !== "movie") {
            return json(response, 400, { error: "Choose movies or TV shows." });
          }
          return json(response, 200, await discover(query, kind));
        }
        if (options.mode === "demo") return json(response, 200, await options.catalog.search(query));
        const external = discover(query).then(result => {
          if (!result.items.length && result.unavailable.length) throw new Error("Search unavailable");
          return result.items;
        });
        return json(response, 200, await viewer!.search(query, external));
      }
      if (route === "GET /api/title") {
        const info = await title(url.searchParams.get("id") ?? "", viewer, catalog);
        if (!info) return json(response, 404, {error:"Title unavailable. Try again."});
        return json(response, 200, info);
      }
      let expected: Entry["expected"];
      let allowed: number[] | undefined;
      let picks: Selection["picks"];
      const saving = route === "POST /api/drafts";
      if (body && (saving || (route === "POST /api/requests" && catalog))) {
        const {id, season, episode} = body;
        if (episode !== undefined && (!Number.isSafeInteger(episode) || typeof season !== "number" ||
            typeof id !== "string" || !id.startsWith("show:"))) {
          return json(response, 400, {error:"Choose a valid episode."});
        }
        if (body.picks !== undefined) {
          if (typeof id !== "string" || !id.startsWith("show:") || !Array.isArray(body.picks) ||
              !body.picks.length || episode !== undefined) {
            return json(response,400,{error:"Select episodes."});
          }
          const info = await title(id, viewer, catalog);
          const requested = new Set(body.picks.map(p=>JSON.stringify(p)));
          expected = info?.episodes.filter(e=>e.eligible && requested.has(JSON.stringify([e.season,e.number])))
            .map(e=>[e.season,e.number,e.tvdb]);
          picks = expected?.map(([s,n])=>[s,n]);
          if (!picks || picks.length !== body.picks.length || picks[0][0] !== season) {
            return json(response,400,{error:"Availability changed. Refresh and select missing aired episodes."});
          }
        } else if (viewer && typeof id === "string" && id.startsWith("show:")) {
          if (season === "full") return json(response, 409, {error:"Select a season or episode to request."});
          const info = await title(id, viewer, catalog);
          if (!info) return json(response, 404, {error:"Series unavailable."});
          expected = info.episodes.filter(e => e.eligible && e.season === season &&
            (episode === undefined || e.number === episode)).map(e => [e.season,e.number,e.tvdb]);
          allowed = expected.map(([,number]) => number);
          if (!allowed.length) return json(response, 400, {error:"Only missing episodes that have aired can be requested."});
        }
      }
      if (viewer && route === "GET /api/drafts") return json(response, 200, await drafts.list(owner));
      if (viewer && route === "POST /api/drafts/remove" && body) {
        if (typeof body.id !== "string" || body.id.length > 128) return json(response, 400, {error: "Invalid draft."});
        await drafts.remove(owner, body.id);
        return json(response, 200, { ok: true });
      }
      if (viewer && route === "POST /api/drafts" && body) {
        const { id, season } = body;
        if (typeof id !== "string" || !/^(movie|show):[1-9]\d{0,9}$/.test(id)) {
          return json(response, 400, { error: "Invalid title." });
        }
        const media = await (catalog ?? metadata).resolve(id) ?? (await title(id, viewer, catalog))?.media;
        if (!media) return json(response, 404, {error: "Refresh the search and select this title again."});
        if (!validateSeason(media, season)) return json(response, 400, {error: "Choose a valid season."});
        if (media.kind === "movie" && (await viewer.library()).byId.has(id)) {
          return json(response, 409, {error: "This movie is already on Plex."});
        }
        return json(response, 200, await drafts.save(owner, media, season, body.episode as number | undefined, picks));
      }
      if (route === "GET /api/requests") {
        const shared = mode === "live" && url.searchParams.get("scope") === "all";
        if (shared && options.mode === "live" && options.discordDir && store) {
          importDiscord(options.discordDir, jobs, store.save);
        }
        const entries = shared ? jobs : jobs.filter(entry => entry.owner === owner);
        const progress = viewer ? await reconcile(entries, viewer, entry=>store?.save(entry), options.lookup) : undefined;
        const transfers = shared ? await catalog?.transfers?.(entries) : undefined;
        return json(response, 200, entries.map(({job,owner:requesterId}) => ({
          ...job, ...(shared && {mine:requesterId === owner, transfer:transfers?.get(job.id)}), availability:progress?.get(job.id)
        })));
      }
      if (route === "POST /api/requests" && body) {
        if (!catalog) return json(response, 403, { error: "Requests are disabled in Plex-only mode." });
        if (viewer && typeof body.id === "string" && body.id.startsWith("movie:") &&
            (await viewer.library()).byId.has(body.id)) {
          return json(response, 409, { error: "This movie is already on Plex." });
        }
        const notify = options.mode === "live" ? options.notify : undefined;
        return await submit(response, catalog, jobs, viewer ? drafts : undefined, owner, body, allowed, picks, job=>{
          if (!notify || !viewer) return;
          // Queue failures must not interrupt a search or expose request details.
          void Promise.resolve().then(()=>notify(job, viewer.name))
            .catch(()=>console.warn("Discord request notification failed."));
        }, store?.save, viewer?.name, expected);
      }
      json(response, 404, { error: "Unknown endpoint." });
    } catch (error) {
      if (error instanceof DraftLimitError) return json(response, 409, {error: "Remove a draft before saving another."});
      if (error instanceof ConnectionIssue) return json(response, 502, { error: error.message });
      if (!(error instanceof PlexAccessDenied)) throw error;
      forget();
      setCookie(cookie, "", 0);
      json(response, route.startsWith("POST /api/plex/") ? 403 : 401,
        { error: "This Plex account does not have access to this server." });
    }
  }

  return createServer((request, response) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "same-origin");
    response.setHeader("Content-Security-Policy", [
      "default-src 'self'", "base-uri 'none'", "frame-ancestors 'none'", "object-src 'none'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: https://image.tmdb.org https://artworks.thetvdb.com https://thetvdb.com https://images.thetvdb.com"
    ].join("; "));
    void route(request, response).catch(() => {
      if (!response.headersSent) json(response, 502, { error: "The media service is unavailable. Try again later." });
    });
  });
}
