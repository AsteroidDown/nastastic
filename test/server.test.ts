import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { localSetup } from "../src/web/discovery.js";
import { createDrafts } from "../src/web/drafts.js";
import { createStorage } from "../src/web/storage.js";
import { createWebServer } from "../src/web/server.js";
import type { DemoCatalog, Job, Media, Outcome, Selection } from "../src/web/types.js";

import type { PlexSettings } from "../src/web/viewer.js";
import { PlexAccessDenied } from "../src/web/plex-library.js";
const movie: Media = { kind: "movie", id: "movie:99", year: 2023, title: "Test movie" };
const show: Media = { kind: "show", id: "show:42", year: 2020, title: "Test show", seasons: [1, 2] };
const selection: Selection = { id: show.id, quality: "HD", season: 1 };
const catalog: DemoCatalog = {
  qualities: { movie: ["SD"], show: ["HD"] },
  browse: async () => [show],
  search: async q => [show, movie].filter(media => media.title.includes(q)),
  resolve: async id => [show, movie].find(media => media.id === id),
  request: async () => ({ status: "found", message: "Queued." })
};

// Exercise the HTTP listener without opening a network socket.
function browser(server: Server, site = "https://media.test", jar = new Map<string, string>()) {
  return async (path: string, body?: unknown, origin = site): Promise<Response> => {
    const request = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), {
      method: body ? "POST" : "GET",
      url: path,
      headers: { host: new URL(site).host, origin, cookie: [...jar.values()].join("; "), "content-type": "application/json" },
      socket: { remoteAddress: "127.0.0.1" }
    });
    const headers = new Headers();
    const response = await new Promise<Response>(resolve => {
      let status = 200;
      server.emit("request", request, {
        setHeader: (name: string, value: string | string[]) => {
          headers.set(name, String(value));
          if (name === "Set-Cookie") for (const line of value) jar.set(line.split("=")[0], line.split(";")[0]);
        },
        writeHead: (code: number, extra: Record<string, string>) => {
          status = code;
          for (const [key, value] of Object.entries(extra)) headers.set(key, value);
        },
        end: (data: string) => resolve(new Response(data, { status, headers }))
      });
    });

    return response;
  };
}

const lookup = async (id:string) => {
  if (id !== show.id) throw new Error("Unknown");
  return {media:show,episodes:[1,2,3,4].map(number=>({season:1,number,title:"Test",
    airDate:number===4?"2999-01-01T00:00:00Z":"2020-01-01T00:00:00Z"}))};
};
function plex(): PlexSettings & {lookup: typeof lookup} {
  const libraryItem = { ...show, seasons: undefined, plexKey: "7", poster: "/api/artwork/7/thumb" };
  return {
    lookup, origin: "https://media.test",
    auth: {
      start: async (_, forwardUrl) => {
        assert.equal(forwardUrl, "https://media.test/?plex=return");
        return { url: "https://app.plex.tv/auth", code: "code", id: 5, expiresAt: Date.now() + 300000 };
      },
      exchange: async () => "account-secret",
      verify: async () => ({ id: "10", name: "Alex", owned: false, serverToken: "server-secret" })
    },
    library: {
      episodes: async () => [{season:1,number:1,title:"Test",url:"https://app.plex.tv/"}],
      list: async (_, token) => {
        assert.equal(token, "server-secret");
        return [libraryItem];
      },
      artwork: async () => ({ type: "image/jpeg", data: Buffer.from("image") })
    }
  };
}

async function login(api: ReturnType<typeof browser>) {
  const start = await api("/api/plex/start", {});
  assert.equal(start.status, 200);
  const finish = await api("/api/plex/finish", {});
  assert.equal(finish.status, 200);
  return finish;
}

test("only the initiating browser can redeem a PIN, once, with no password fallback", async () => {
  const server = createWebServer({ mode: "live", ...plex(), catalog });
  const api = browser(server);
  assert.equal((await api("/api/login", {password:"old"})).status, 401);
  for (const path of ["/api/browse", "/api/search?q=Test", "/api/requests", "/api/artwork/7/thumb"]) {
    assert.equal((await api(path)).status, 401);
  }
  assert.equal((await api("/api/requests", selection)).status, 401);
  assert.equal((await api("/api/plex/start", {}, "https://elsewhere.test")).status, 403);
  assert.equal((await api("/api/plex/start", {})).status, 200);
  assert.equal((await browser(server)("/api/plex/finish", {})).status, 400);
  const response = await api("/api/plex/finish", {});
  assert.equal(response.status, 200);
  assert.match(response.headers.get("Set-Cookie") ?? "", /HttpOnly; SameSite=Strict; Secure/);
  assert.deepEqual(await response.json(), { mode: "live", authenticated: true, name: "Alex", qualities: catalog.qualities });
  assert.equal((await api("/api/plex/finish", {})).status, 400);
  const browse = await (await api("/api/browse")).json();
  assert.equal(browse.length, 1);
  assert.equal(browse[0].plexKey, "7");
  assert.equal((await api("/api/artwork/7/thumb")).status, 200);
  assert.equal((await api("/api/artwork/99/thumb")).status, 404);
  const results = await (await api("/api/search?q=Test")).json();
  assert.equal(results.length, 2);
  assert.equal(results[0].plexKey, "7");
  assert.deepEqual(results[0].seasons, [1,2]);
  assert.equal(results[1].plexKey, undefined);
  assert.doesNotMatch(JSON.stringify([results,browse]), /secret/);
  assert.equal((await api("/api/requests", selection, "https://elsewhere.test")).status, 403);
  await api("/api/logout", {});
  assert.equal((await api("/api/requests")).status, 401);
});

test("expired PINs, nonmembers and incorrect server identity never establish sessions", async () => {
  for (const status of [400,401,403,502]) {
    const config = plex();
    if (status === 400) config.auth.start = async () => ({id:1,code:"old",url:"expired",expiresAt:0});
    if (status === 401) config.auth.exchange = async () => undefined;
    if (status === 403) config.auth.verify = async () => undefined;
    if (status === 502) config.auth.verify = async () => { throw new Error("secret"); };
    const api = browser(createWebServer({ mode: "live", ...config, catalog }));
    await api("/api/plex/start", {});
    const response = await api("/api/plex/finish", {});
    assert.equal(response.status,status);
    assert.doesNotMatch(await response.text(), /secret/);
    assert.equal((await api("/api/browse")).status, 401);
  }
  const config = plex();
  config.library.list = async () => { throw new PlexAccessDenied(); };
  const api = browser(createWebServer({ mode: "live", ...config, catalog }));
  await api("/api/plex/start", {});
  assert.equal((await api("/api/plex/finish", {})).status, 403);
});

test("requests recheck membership and revocation ends cached access", async () => {
  const config = plex();
  const api = browser(createWebServer({ mode: "live", ...config, catalog }));
  await login(api);
  config.auth.verify = async () => undefined;
  assert.equal((await api("/api/requests", selection)).status, 401);
  assert.equal((await api("/api/browse")).status, 401);
});

test("sessions do not share library snapshots, artwork or request history across accounts", async () => {
  const config = plex();
  const server = createWebServer({mode: "live", ...config, catalog});
  const first = browser(server);
  await login(first);
  assert.equal((await first("/api/requests", selection)).status, 202);
  config.auth.verify = async () => ({ id: "11", name: "Sam", owned: true, serverToken: "another" });
  config.library.list = async () => [{...movie, plexKey:"9"}];
  const second = browser(server);
  await login(second);
  assert.deepEqual(await (await second("/api/requests")).json(), []);
  assert.equal((await second("/api/artwork/7/thumb")).status,404);
  assert.equal((await second("/api/requests", {id:movie.id,quality:"SD"})).status,409);
  assert.equal((await (await first("/api/browse")).json())[0].plexKey,"7");
});

test("repeated PIN starts are throttled", async () => {
  const api = browser(createWebServer({mode: "live", ...plex(), catalog}));
  for (let count = 0; count < 15; count++) await api("/api/plex/start", {});
  assert.equal((await api("/api/plex/start", {})).status, 429);
});

test("the app shell is public but hidden files and unrecognized assets are not served", async t => {
  const staticDir = await mkdtemp(join(tmpdir(), "nastastic-web-"));
  t.after(() => rm(staticDir, { recursive: true }));
  await writeFile(join(staticDir, "index.html"), "<main>NAStastic</main>");
  await writeFile(join(staticDir, ".private.js"), "private");
  await writeFile(join(staticDir, "config.ts"), "private");
  const api = browser(createWebServer({ mode: "live", ...plex(), staticDir, catalog }));
  const page = await api("/");
  assert.match(page.headers.get("content-type") ?? "", /^text\/html/);
  assert.match(page.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
  assert.equal(await page.text(), "<main>NAStastic</main>");
  for (const path of ["/.private.js", "/config.ts", "/%2e%2e%2fprivate.js", "/missing.js"]) {
    assert.equal((await api(path)).status, 404);
  }
});

test("validate title IDs, plan choices and body sizes before starting jobs", async () => {
  const api = browser(createWebServer({ mode: "demo", catalog }));
  await api("/api/session");
  assert.equal((await api("/api/requests", { ...selection, id: "missing" })).status, 404);
  for (const invalid of [
    { ...selection, quality: "SD" }, { ...selection, season: 3 }, { ...selection, season: "1" },
    { id: show.id, quality: "HD" }, { id: movie.id, quality: "SD", season: "full" },
    { ...selection, extra: "x".repeat(4096) }
  ]) {
    assert.equal((await api("/api/requests", invalid)).status, 400);
  }
  assert.deepEqual(await (await api("/api/requests")).json(), []);
});

test("a long-running request is shared across sessions for the same account, deduplicated and updated", async t => {
  const dir = await mkdtemp(join(tmpdir(), "nastastic-history-"));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const alerts:string[] = [];
  const calls: Selection[] = [];
  let complete!: (result: Outcome) => void;
  const server = createWebServer({
    mode: "live", ...plex(), drafts: createDrafts(dir),
    notify: async (job,name)=>{ alerts.push(name+" "+job.media.title); },
    catalog: { ...catalog, request: input => {
      calls.push(input);
      return new Promise(resolve => { complete = resolve; });
    } }
  });
  const api = browser(server);
  const other = browser(server);
  await login(api);
  await login(other);
  const res = await api("/api/requests", { ...selection, title: "forged", rootFolder: "/private" });
  assert.equal(res.status, 202);
  const job = await res.json() as Job;
  assert.equal(job.status, "searching");
  assert.deepEqual(job.media, show);
  assert.deepEqual(await (await other("/api/requests", selection)).json(), job);
  assert.equal((await other("/api/requests", { ...selection, season: "full" })).status, 409);
  assert.deepEqual(calls, [selection]);
  assert.deepEqual(alerts, ["Alex Test show"]);
  complete({ status: "found", message: "Queued." });
  await api("/api/logout", {});
  assert.deepEqual(await (await other("/api/requests")).json(), [{ ...job, status: "found", message: "Queued." }]);
});

test("only three concurrent searches can run, then additional requests can be submitted", async () => {
  let complete!: (result: Outcome) => void;
  const pending = new Promise<Outcome>(resolve => { complete = resolve; });
  const api = browser(createWebServer({
    mode: "demo", catalog: { ...catalog, resolve: async id => ({ ...movie, id }), request: () => pending }
  }));
  await api("/api/session");
  const submit = (id: number) => api("/api/requests", { id: `movie:${id}`, quality: "SD" });
  for (let id = 1; id <= 3; id++) assert.equal((await submit(id)).status, 202);
  assert.equal((await submit(4)).status, 429);
  complete({ status: "found", message: "Queued." });
  assert.equal((await submit(4)).status, 202);
});

test("demo histories are isolated and service failures never disclose internal details", async () => {
  const fail = async () => { throw new Error("private.test/api?key=secret"); };
  const server = createWebServer({ mode: "demo", catalog: { ...catalog, search: fail, request: fail } });
  const api = browser(server);
  const other = browser(server);
  await api("/api/session");
  await other("/api/session");
  const search = await api("/api/search?q=test");
  assert.equal(search.status, 502);
  assert.doesNotMatch(await search.text(), /private|secret/);
  assert.equal((await api("/api/requests", selection)).status, 202);
  await api("/api/session");
  const jobs = await (await api("/api/requests")).json() as Job[];
  assert.equal(jobs[0].status, "failed");
  assert.doesNotMatch(jobs[0].message, /private|secret/);
  assert.deepEqual(await (await other("/api/requests")).json(), []);
});

test("Plex-only mode authenticates and searches the shared library without any request providers", async () => {
  const api = browser(createWebServer({ mode: "plex", ...plex(), metadata: {
    search: async () => ({items: [], unavailable: []}), resolve: async () => undefined
  } }));
  assert.equal((await api("/api/browse")).status, 401);
  const loginResponse = await login(api);
  assert.deepEqual(await loginResponse.json(), { mode: "plex", name: "Alex", authenticated: true,
    qualities: { movie: [], show: [] } });
  assert.equal((await (await api("/api/browse")).json())[0].plexKey, "7");
  assert.equal((await (await api("/api/search?q=tvdb:42")).json())[0].plexKey, "7");
  assert.deepEqual(await (await api("/api/search?q=unshared")).json(), []);
  assert.equal((await api("/api/requests", selection)).status, 403);
  assert.deepEqual(await (await api("/api/requests")).json(), []);
});

test("loopback discovery requires ownership, verifies the library and saves only the selected server", async t => {
  const dir = await mkdtemp(join(tmpdir(), "nastastic-setup-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, ".env");
  const config = localSetup(3000, file);
  const server = createWebServer({ mode: "plex", ...config });
  const api = browser(server, config.origin);
  let owned = false;
  let second = false;
  let machine = "wrong-server";
  const direct = "https://8-8-8-8.example.plex.direct:32400";
  t.mock.method(globalThis, "fetch", async (input: string | URL, init: RequestInit) => {
    const url = new URL(input);
    const headers = new Headers(init.headers);
    if (url.pathname.endsWith("/pins")) return Response.json({ id: 1, code: "strong-code" });
    if (url.pathname.endsWith("/pins/1")) return Response.json({ authToken: "private-account" });
    if (url.pathname.endsWith("/user")) return Response.json({ id: 10, username: "Tester" });
    if (url.pathname.endsWith("/resources")) {
      const device = { clientIdentifier: "mine", name: "My server", owned, provides: "server",
        accessToken: "private-server", connections: [{uri: direct, local: false}] };
      return Response.json([
        device, { ...device, clientIdentifier: "another", owned: second },
        { ...device, clientIdentifier: "shared", owned: false }
      ]);
    }
    assert.equal(url.origin, direct);
    if (url.pathname === "/identity") {
      assert.equal(headers.get("X-Plex-Token"), null);
      return Response.json({ MediaContainer: { machineIdentifier: machine, claimed: true } });
    }
    assert.equal(url.pathname, "/library/sections");
    assert.equal(headers.get("X-Plex-Token"), "private-server");
    return Response.json({ MediaContainer: {} });
  });
  assert.equal((await browser(server)("/api/session")).status, 403);
  assert.equal((await (await api("/api/session")).json()).setup, true);
  await api("/api/plex/start", {});
  assert.equal((await api("/api/plex/finish", {})).status, 403);
  owned = true;
  await api("/api/plex/start", {});
  assert.equal((await api("/api/plex/finish", {})).status, 502);
  await assert.rejects(readFile(file), { code: "ENOENT" });
  machine = "mine";
  second = true;
  const response = await login(api);
  const data = await response.json();
  assert.equal(data.authenticated, false);
  assert.deepEqual(data.servers.map((v: { id: string }) => v.id), ["mine", "another"]);
  assert.doesNotMatch(JSON.stringify(data), /private|plex.direct/);
  assert.equal((await api("/api/browse")).status, 401);
  assert.equal((await browser(server, config.origin)("/api/plex/select", {id:"mine"})).status, 400);
  assert.equal((await api("/api/plex/select", {id:"shared"})).status, 400);
  const connected = await api("/api/plex/select", {id:"mine"});
  assert.equal((await connected.json()).authenticated, true);
  assert.equal((await api("/api/browse")).status, 200);
  const saved = await readFile(file, "utf8");
  assert.match(saved, /PLEX_MACHINE_IDENTIFIER=mine\n/);
  assert.match(saved, /PLEX_URL=auto\n/);
  assert.doesNotMatch(saved, /private|plex.direct|strong-code/);
  await assert.rejects(config.save("another"));
  assert.equal((await api("/api/plex/select", {id:"another"})).status, 404);
  await api("/api/logout", {});
  owned = false;
  assert.equal((await (await login(api)).json()).authenticated, true);
});

test("authenticated metadata search prepares a personal draft, only live confirmation sends it", async t => {
  const dir = await mkdtemp(join(tmpdir(), "nastastic-draft-"));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const drafts = createDrafts(dir);
  const config = plex();
  const metadata = {
    search: async () => ({items: [movie, show], unavailable: []}),
    resolve: catalog.resolve,
  };
  const server = createWebServer({mode: "plex", ...config, drafts, metadata});
  const api = browser(server);
  for (const path of ["/api/discover?q=Test", "/api/drafts"]) assert.equal((await api(path)).status, 401);
  assert.equal((await api("/api/drafts", selection)).status, 401);
  await login(api);
  const results = await (await api("/api/search?q=Test")).json();
  assert.deepEqual(results.map((item: Media) => item.id), [show.id, movie.id]);
  assert.equal(results[0].plexKey, "7");
  assert.deepEqual(results[0].seasons, [1,2]);
  assert.equal((await api("/api/drafts", {...selection,season: 7})).status,400);
  assert.equal((await api("/api/drafts", {id: movie.id, season: "full"})).status,400);
  assert.equal((await api("/api/drafts", {id: "show:1122", title: "forged", season: 1})).status,404);
  const draft = await (await api("/api/drafts", {...selection, title: "forged"})).json();
  assert.deepEqual(draft.media, show);
  assert.equal((await api("/api/requests", selection)).status,403);
  const film = await (await api("/api/drafts", {id:movie.id})).json();
  await api("/api/drafts/remove", { id: film.id });
  assert.deepEqual(await (await api("/api/drafts")).json(),[draft]);
  config.auth.verify = async () => ({id:"12",name:"Jamie",owned:false,serverToken:"server-secret"});
  const other = browser(server);
  await login(other);
  assert.deepEqual(await (await other("/api/drafts")).json(),[]);
  await other("/api/drafts/remove", {id:draft.id});
  const send = t.mock.fn(catalog.request);
  const live = browser(createWebServer({mode:"live", ...plex(), drafts:createDrafts(dir),
    catalog: {...catalog, request:send}}));
  await login(live);
  assert.deepEqual(await (await live("/api/drafts")).json(),[draft]);
  assert.equal(send.mock.callCount(),0);
  assert.equal((await live("/api/requests", selection)).status,202);
  assert.equal(send.mock.callCount(),1);
  assert.deepEqual(await (await live("/api/drafts")).json(),[]);
});

test("episode details, drafts and live requests enforce Plex availability and air dates",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"episodes-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const drafts=createDrafts(dir);
  const api=browser(createWebServer({mode:"plex",...plex(),drafts,metadata:{
    resolve:catalog.resolve,search:async()=>({items:[],unavailable:[]})
  }}));
  const path="/api/title?id=show:42";
  assert.equal((await api(path)).status,401);
  await login(api);
  const data=await (await api(path)).json();
  assert.deepEqual(data.episodes.map((e:{eligible:boolean})=>e.eligible),[false,true,true,false]);
  for(const episode of [1,4,5,"2",null]){
    assert.equal((await api("/api/drafts",{...selection,episode})).status,400);
  }
  for(const episode of [2,3]) assert.equal((await api("/api/drafts",{...selection,episode})).status,200);
  assert.equal((await (await api("/api/drafts")).json()).length,2);
  const calls:number[][]=[];
  const live=browser(createWebServer({mode:"live",...plex(),drafts,catalog:{...catalog,
    request:async (_,allowed)=>{calls.push(allowed!);return {status:"found",message:"Test"};}
  }}));
  await login(live);
  assert.equal((await live("/api/requests",{...selection,episode:1})).status,400);
  assert.equal((await live("/api/requests",{...selection,episode:2})).status,202);
  assert.equal((await (await live("/api/drafts")).json()).length,1);
  assert.equal((await live("/api/requests",selection)).status,202);
  assert.deepEqual(calls,[[2],[2,3]]);
});

test("multi-season requests persist exact selections and run each season in order",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"multi-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const drafts=createDrafts(dir);
  const config={...plex(),drafts,lookup:async(id:string)=>{
    const info=await lookup(id);
    info.episodes.push({...info.episodes[1],season:2});
    return info;
  }};
  const api=browser(createWebServer({mode:"plex",...config,metadata:{
    resolve:catalog.resolve,search:async()=>({items:[],unavailable:[]})
  }}));
  await login(api);
  const picks=[[1,2],[2,2]];
  for(const invalid of [[],[[1,1]],[[1,4]],[[1,2],[1,2]],[[1,2],[2,99]]]){
    assert.equal((await api("/api/drafts",{...selection,picks:invalid})).status,400);
  }
  const saved=await (await api("/api/drafts",{...selection,picks})).json();
  assert.deepEqual(saved.picks,picks);
  const calls:unknown[]=[];
  const live=browser(createWebServer({mode:"live",...config,catalog:{...catalog,
    request:async (plan,allowed)=>{calls.push([plan.season,allowed]);return {status:"found",message:"Test"};}
  }}));
  await login(live);
  assert.equal((await live("/api/requests",{...selection,picks})).status,202);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls,[[1,[2]],[2,[2]]]);
  assert.deepEqual(await (await live("/api/drafts")).json(),[]);
});

test("calendar authorizes each show against the viewer library and returns only upcoming metadata", async () => {
  const tomorrow = new Date(Date.now()+86400000).toISOString();
  const episode = {season:2,number:1,title:"New episode",airDate:tomorrow};
  let calls = 0;
  const api = browser(createWebServer({mode:"plex",...plex(),lookup:async id=>{
    assert.equal(id,show.id);
    calls++;
    return {media:show,episodes:[{...episode,url:"private"},{...episode,airDate:"2020-01-01"},{...episode,airDate:undefined}]};
  }}));
  const path = "/api/calendar?id=show:42";
  assert.equal((await api(path)).status,401);
  await login(api);
  assert.equal((await api("/api/calendar?id=show:43")).status,404);
  assert.equal((await api("/api/calendar?id=movie:99")).status,404);
  assert.deepEqual(await (await api(path)).json(),[episode]);
  assert.deepEqual(await (await api(path)).json(),[episode]);
  assert.equal(calls,1);
});

test("encrypted browser login survives restarts, respects logout and rechecks Plex access", async t => {
  const dir = await mkdtemp(join(tmpdir(), "nastastic-session-"));
  t.after(() => rm(dir, {recursive:true,force:true}));
  const config = plex();
  const jar = new Map<string,string>();
  const restart = (cookies = jar, machine = "one") => browser(createWebServer({
    mode:"live", ...config, catalog, storage:createStorage(dir, machine)
  }),config.origin,cookies);
  const finish = await login(restart());
  assert.match(finish.headers.get("set-cookie")!, /Max-Age=2592000; HttpOnly; SameSite=Strict; Secure/);
  const id = jar.get("nastastic_live")!.split("=")[1];
  assert.equal(id.length,64);
  const filename = (await readdir(dir,{recursive:true})).find(name=>name.includes("sessions/"))!;
  const raw = await readFile(join(dir,filename),"utf8");
  assert.doesNotMatch(raw,/account-secret|server-secret|Alex/);
  assert.ok(!raw.includes(id) && !filename.includes(id));
  assert.equal((await restart(new Map(jar),"two")("/api/browse")).status,401);
  const restored = restart();
  assert.equal((await (await restored("/api/session")).json()).name,"Alex");
  const replay = new Map(jar);
  await restored("/api/logout",{});
  assert.equal((await restart(replay)("/api/browse")).status,401);
  await login(restart());
  const revoked = jar.get("nastastic_live")!.split("=")[1];
  config.auth.verify = async () => undefined;
  assert.equal((await restart()("/api/browse")).status,401);
  assert.equal(createStorage(dir,"one").restore(revoked),undefined);
});

test("shared history is opt-in, survives restarts and completes only when all requested episodes arrive", async t => {
  const dir = await mkdtemp(join(tmpdir(), "nastastic-requests-"));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const config = plex();
  const start = () => createWebServer({mode:"live", ...config, catalog, drafts:createDrafts(dir), storage:createStorage(dir,"one")});
  const first = browser(start());
  await login(first);
  await first("/api/requests",selection);
  await first("/api/requests",{id:movie.id,quality:"SD"});
  config.auth.verify = async () => ({id:"12",name:"Sam",owned:false,serverToken:"secret"});
  config.library.list = async () => [{...show,plexKey:"7"}, {...movie,plexKey:"8"}];
  const episode = (number:number)=>({season:1, number, title:"Test", url:"private"});
  config.library.episodes = async () => [episode(1),episode(2)];
  const all = "/api/requests?scope=all";
  const second = browser(start());
  assert.equal((await second(all)).status,401);
  await login(second);
  assert.deepEqual(await (await second("/api/requests")).json(),[]);
  const rows: Job[] = await (await second(all)).json();
  assert.equal(rows.length,2);
  assert.ok(rows.every(j=>j.mine===false && j.requester==="Alex"));
  assert.doesNotMatch(JSON.stringify(rows), /secret|private|"owner"|plexKey|serverToken/);
  assert.equal(rows.find(j=>j.media.kind==="movie")!.status,"complete");
  assert.equal(rows.find(j=>j.media.kind==="show")!.status,"found");
  assert.deepEqual(rows.find(j=>j.media.kind==="show")!.availability,{ready:1,total:2});
  config.library.episodes = async () => [episode(1),episode(2),episode(3)];
  const third = browser(start());
  await login(third);
  const completed: Job[] = await (await third(all)).json();
  assert.ok(completed.every(j=>j.status==="complete" && j.completedAt));
  config.library.list = async () => [];
  const after = browser(start());
  await login(after);
  assert.deepEqual(await (await after(all)).json(),completed);
});

test("expired login records are removed and interrupted requests are retained without replay", async t => {
  const dir = await mkdtemp(join(tmpdir(), "nastastic-expiry-"));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const storage = createStorage(dir, "one");
  const key = "ab".repeat(32);
  storage.remember(key,{owner:"10",expires:Date.now()-1,clientId:"browser",token:"expired"});
  assert.equal(storage.restore(key), undefined);
  for (let i = 0; i < 102; i++) {
    storage.save({owner:"10",job:{id:String(i),media:movie,selection:{id:movie.id,quality:"SD"},
      status:"searching",message:"Searching",createdAt:new Date().toISOString()}});
  }
  const jobs = createStorage(dir,"one").list();
  assert.equal(jobs.length,102);
  assert.ok(jobs.every(entry=>entry.job.status==="interrupted"));
});

test("Discord requests import only into authenticated shared history, deduplicate, and complete via Plex",async t=>{
  const dir = await mkdtemp(join(tmpdir(),"nastastic-discord-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const config = plex();
  const start = ()=> browser(createWebServer({mode:"live",...config,catalog,discordDir:dir,storage:createStorage(dir,"one")}));
  const all = "/api/requests?scope=all";
  const id = "12345678-1234-1234-1234-123456789abc";
  const event = (revision:number,status:string)=>writeFile(join(dir,"discord-"+id+"-"+revision+".event"),JSON.stringify({
    id, revision, status, mediaId:show.id, requester:"Alex", quality:"HD", title:show.title,
    year:show.year, season:"full", createdAt:new Date().toISOString(), poster:"https://private.invalid/image", token:"secret"
  }));
  await event(2,"found");
  await writeFile(join(dir,id+".json"),"website notification");
  const api = start();
  assert.equal((await api(all)).status,401);
  await login(api);
  assert.deepEqual(await (await api("/api/requests")).json(),[]);
  const rows = await (await api(all)).json();
  assert.equal(rows.length,1);
  assert.equal(rows[0].mine,false);
  assert.equal(rows[0].source,"discord");
  assert.equal(rows[0].requester,"Alex");
  assert.deepEqual(rows[0].availability,{ready:1,total:3});
  assert.doesNotMatch(JSON.stringify(rows),/secret|private/);
  await event(1,"searching");
  assert.deepEqual(await (await api(all)).json(),rows);
  assert.equal(await readFile(join(dir,id+".json"),"utf8"),"website notification");
  assert.equal((await readdir(dir)).filter(n=>n.endsWith(".event")).length,0);
  config.library.episodes = async()=>[1,2,3].map(number=>({season:1,number,title:"Test",url:"private"}));
  const next = start();
  await login(next);
  const completed = await (await next(all)).json();
  assert.equal(completed.length,1);
  assert.equal(completed[0].status,"complete");
  assert.deepEqual(await (await next("/api/requests")).json(),[]);
});
