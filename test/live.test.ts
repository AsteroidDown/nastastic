import assert from "node:assert/strict";
import test from "node:test";
import { loadMediaConfig, type MediaConfig } from "../src/config.js";
import { createLiveCatalog } from "../src/web/live.js";

const config: MediaConfig = {
  radarr: {
    url: "http://radarr.test", apiKey: "radarr-secret", rootFolder: "/movies",
    defaultQuality: "HD", minimumAvailability: "released", qualityMap: new Map([["2160p", "UHD"]])
  },
  sonarr: {
    url: "http://sonarr.test", apiKey: "sonarr-secret", rootFolder: "/shows",
    defaultQuality: "HD", seriesType: "standard", qualityMap: new Map([["1080p", "HD"]])
  },
  search: { timeoutMs: 5000, pollIntervalMs: 10 }
};

test("read media configuration from environment", () => {
  const env = process.env;
  try {
    process.env = {
      RADARR_URL: "http://radarr.test/", RADARR_API_KEY: "radarr-secret", RADARR_ROOT_FOLDER: "/movies",
      RADARR_DEFAULT_QUALITY: "HD", RADARR_QUALITY_MAP: "2160p:UHD",
      SONARR_URL: "http://sonarr.test", SONARR_API_KEY: "sonarr-secret", SONARR_ROOT_FOLDER: "/shows",
      SONARR_DEFAULT_QUALITY: "HD", SONARR_QUALITY_MAP: "1080p:HD",
      SEARCH_TIMEOUT_SECONDS: "5", POLL_INTERVAL_SECONDS: "0.01"
    };
    assert.deepEqual(loadMediaConfig(), config);
  } finally {
    process.env = env;
  }
});

const movie = {
  tmdbId: 42, title: "The Movie", year: 2024, titleSlug: "the-movie", ratings: { tmdb: { value: 8.2 } },
  images: [
    { coverType: "poster", remoteUrl: "https://image.tmdb.org/t/p/original/a.jpg?secret=1" },
    { coverType: "fanart", url: "http://radarr.test/private.jpg" }
  ]
};
const show = {
  tvdbId: 42, title: "The Show", year: 2023, titleSlug: "the-show", path: "/private",
  seasons: [0, 1, 2, 3].map(seasonNumber => ({ seasonNumber, monitored: seasonNumber === 1 })),
  images: [{ coverType: "fanart", url: "https://artworks.thetvdb.com/banners/b.jpg" }]
};

test("search distinguishes equal provider IDs, prioritizes exact matches and exposes only display metadata", async t => {
  const catalog = createLiveCatalog(config);
  assert.deepEqual(catalog.qualities, { movie: ["HD", "2160p"], show: ["1080p"] });
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    assert.equal(url.searchParams.get("term"), "the show");
    return Response.json([url.pathname === "/api/v3/movie/lookup" ? movie : show]);
  });
  const results = await catalog.search("the show");
  assert.deepEqual(results.map(m => m.id), ["show:42", "movie:42"]);
  assert.deepEqual(results[0].seasons, [1, 2, 3]);
  assert.equal(results[0].backdrop, "https://artworks.thetvdb.com/banners/b.jpg");
  assert.equal(results[1].poster, "https://image.tmdb.org/t/p/w500/a.jpg");
  assert.equal(results[1].rating, 8.2);
  assert.doesNotMatch(JSON.stringify(results), /secret|private|radarr.test|monitored/);
  assert.deepEqual(await catalog.resolve("show:42"), results[0]);
});

test("fresh lookups require the requested provider ID and reject unknown quality or scope before any write", async t => {
  const catalog = createLiveCatalog(config);
  const terms: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    terms.push(url.searchParams.get("term")!);
    return Response.json([url.pathname === "/api/v3/movie/lookup" ? movie : show]);
  });
  assert.equal(await catalog.resolve("movie:42?foo"), undefined);
  assert.equal(await catalog.resolve("show:1"), undefined);
  assert.equal((await catalog.resolve("movie:42"))?.title, movie.title);
  await assert.rejects(catalog.request({ id: "movie:42", quality: "unknown" }), /quality/);
  await assert.rejects(catalog.request({ id: "movie:42", quality: "HD", season: 1 }), /season/);
  await assert.rejects(catalog.request({ id: "show:42", quality: "1080p", season: 4 }), /season/);
  assert.deepEqual(terms, ["tvdb:1", "tmdb:42", "tvdb:42"]);
});

test("new movie uses the configured quality alias and respects the bot's unreleased handling", async t => {
  const catalog = createLiveCatalog(config);
  const writes: Record<string, unknown>[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    if (init.method === "POST") {
      writes.push(JSON.parse(String(init.body)));
      return Response.json({ id: 7, title: movie.title });
    }
    if (url.pathname.endsWith("/lookup")) return Response.json([{ ...movie, status: "announced" }]);
    if (url.pathname.endsWith("/qualityprofile")) return Response.json([{ id: 8, name: "UHD" }]);
    return Response.json([]);
  });
  const result = await catalog.request({ id: "movie:42", quality: "2160p" });
  assert.equal(result.status, "unreleased");
  assert.equal(writes.length, 1);
  assert.equal(writes[0].qualityProfileId, 8);
  assert.equal(writes[0].monitored, true);
  assert.equal(writes[0].tmdbId, 42);
});

test("a full series request monitors regular seasons and runs the normal Sonarr search", async t => {
  const catalog = createLiveCatalog(config);
  const writes: { name?: string; seasons?: typeof show.seasons }[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    if (init.method === "POST") {
      writes.push(JSON.parse(String(init.body)));
      return Response.json({ id: 7, title: show.title });
    }
    if (url.pathname.endsWith("/lookup")) return Response.json([show]);
    if (url.pathname.endsWith("/qualityprofile")) return Response.json([{ id: 1, name: "HD" }]);
    if (url.pathname.endsWith("/history")) return Response.json({ records: [] });
    if (url.pathname.endsWith("/queue")) return Response.json({ records: [{ seriesId: 7 }] });
    return Response.json([]);
  });
  const result = await catalog.request({ id: "show:42", quality: "1080p", season: "full" });
  assert.equal(result.status, "found");
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[0].seasons?.map(s => s.monitored), [false, true, true, true]);
  assert.deepEqual(writes[1], { name: "SeriesSearch", seriesId: 7 });
});

test("existing shows support season requests without unmonitoring other seasons or exposing manual release options", async t => {
  const catalog = createLiveCatalog(config);
  const existing = { ...show, id: 7, added: "2024-05-05", qualityProfileId: 8 };
  const writes: typeof existing[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    if (init.method !== "GET") {
      writes.push(JSON.parse(String(init.body)));
      return Response.json(writes[0]);
    }
    if (url.pathname.endsWith("/series/lookup")) return Response.json([existing]);
    if (url.pathname.endsWith("/series")) return Response.json([existing]);
    if (url.pathname.endsWith("/episode")) return Response.json([
      { id: 5, seasonNumber: 2, episodeNumber: 1, airDateUtc: "2024-06-01" }
    ]);
    if (url.pathname.endsWith("/queue")) return Response.json({ totalRecords: 0, records: [] });
    if (url.pathname.endsWith("/release")) return Response.json(url.searchParams.has("episodeId") ? [] : [{
      title: "The Show S02 1080p", guid: "secret", indexerId: 3, fullSeason: true,
      rejections: ["private"], downloadAllowed: false
    }]);
    throw new Error("Unexpected request");
  });
  const result = await catalog.request({ id: "show:42", quality: "1080p", season: 2 });
  assert.equal(result.status, "manual_options");
  assert.doesNotMatch(JSON.stringify(result), /private|secret|guid|indexer/);
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].seasons.map(s => s.monitored), [false, true, true, false]);
  assert.equal(writes[0].qualityProfileId, 8);
});

test("a provider outage leaves the other provider usable and errors do not disclose secrets", async t => {
  const catalog = createLiveCatalog(config);
  t.mock.method(console, "warn", () => {});
  t.mock.method(globalThis, "fetch", async (url: URL) => url.pathname.endsWith("/movie/lookup")
    ? Response.json([movie]) : new Response("secret", { status: 401 }));
  assert.equal((await catalog.search("the movie"))[0].id, "movie:42");
  t.mock.method(globalThis, "fetch", async () => new Response("secret", { status: 401 }));
  await assert.rejects(catalog.search("test"), /^Error: Media services unavailable\.$/);
});

test("a TVDB ID search only queries Sonarr and never returns a different series", async t => {
  const catalog = createLiveCatalog(config);
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    assert.equal(url.hostname, "sonarr.test");
    assert.equal(url.pathname, "/api/v3/series/lookup");
    assert.match(url.searchParams.get("term")!, /^tvdb:(42|43)$/);
    return Response.json([show]);
  });
  assert.deepEqual((await catalog.search("TVDB: 42")).map(item => item.id), ["show:42"]);
  assert.deepEqual(await catalog.search("tvdb:43"), []);
});

test("filtered discovery only contacts the selected request service", async t => {
  const catalog = createLiveCatalog(config);
  const lookups: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    lookups.push(url.hostname);
    return Response.json([url.hostname === "radarr.test" ? movie : show]);
  });
  assert.equal((await catalog.discover!("test", "movie")).items[0].id, "movie:42");
  assert.deepEqual(lookups, ["radarr.test"]);
  assert.equal((await catalog.discover!("test", "show")).items[0].id, "show:42");
  assert.deepEqual(lookups, ["radarr.test", "sonarr.test"]);
});

test("episode requests search only the chosen Sonarr episode without changing series monitoring",async t=>{
  const catalog=createLiveCatalog(config);
  const searches:string[]=[];
  t.mock.method(globalThis,"fetch",async(url:URL,init:RequestInit)=>{
    assert.equal(init.method,"GET");
    if(url.pathname.endsWith("/lookup") || url.pathname.endsWith("/series"))return Response.json([{...show,id:7}]);
    if(url.pathname.endsWith("/episode"))return Response.json([1,2,3].map(n=>({
      id:n+10,episodeNumber:n,seasonNumber:2,airDateUtc:"2020-01-01",hasFile:false
    })));
    if(url.pathname.endsWith("/queue"))return Response.json({records:[],totalRecords:0});
    searches.push(url.searchParams.get("episodeId")!);
    return Response.json([]);
  });
  await catalog.request({id:"show:42",season:2,episode:2,quality:"1080p"},[2]);
  assert.deepEqual(searches,["12"]);
});

test("live transfers separate movie and TV IDs, scope picks and count a pack once", async t => {
  const transfers = createLiveCatalog(config).transfers!;
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    calls.push(url.hostname);
    assert.equal(url.pathname,"/api/v3/queue");
    const row = {status:"downloading", size:100, sizeleft:25, timeleft:"00:01:25", downloadId:"private"};
    const episode = (n:number)=>({...row, series:show, episode:{seasonNumber:1,episodeNumber:n}});
    const records = url.hostname === "radarr.test" ? [{...row,movie}] : [
      episode(1),episode(2),
      {...episode(3), downloadId:"second", size:200, sizeleft:150, timeleft:"1.02:03:04"},
      {...episode(4),trackedDownloadState:"importBlocked"}
    ];
    return Response.json({records,totalRecords:records.length});
  });
  const entries = [request("movie"),request("show",1,2,3)];
  const results = await transfers(entries);
  assert.equal(results.get("movie")?.percent,75);
  assert.equal(results.get("movie")?.etaSeconds,85);
  assert.equal(results.get("show")?.stage,"downloading");
  assert.equal(results.get("show")?.percent,Math.floor(12500/300));
  assert.equal(results.get("show")?.etaSeconds,93784);
  assert.doesNotMatch(JSON.stringify([...results]),/private|secret|radarr.test/);
  await transfers(entries);
  assert.equal(calls.length,2);
  assert.ok(entries.every(e=>!("transfer" in e.job)));
});

function request(kind:"movie"|"show", ...numbers:number[]) {
  const id = kind+":42";
  return {
    job: {id:kind, media:{id,kind,title:"Test",year:2024}, selection:{id,quality:"HD"},
      createdAt:"2026-01-01",status:"found" as const,message:"Queued"},
    expected:numbers.map(n=>[1,n] as [number,number])
  };
}

test("empty queue requires files for every requested episode before awaiting Plex", async t => {
  t.mock.method(globalThis,"fetch",async (url: URL)=>{
    switch (url.pathname) {
      case "/api/v3/queue": return Response.json({records:[],totalRecords:0});
      case "/api/v3/movie": return Response.json([{tmdbId:42,hasFile:true}]);
      case "/api/v3/series": return Response.json([{tvdbId:42,id:9}]);
      case "/api/v3/episode": return Response.json([{seasonNumber:1,episodeNumber:2,hasFile:true}]);
      default: throw Error("unexpected request");
    }
  });
  const transfers = createLiveCatalog(config).transfers!;
  const result = await transfers([request("movie"),request("show",1,2)]);
  assert.equal(result.get("movie")?.stage,"awaiting_plex");
  assert.equal(result.has("show"),false);
  assert.equal((await transfers([request("show",2)])).get("show")?.stage,"awaiting_plex");
  const complete = request("movie");
  assert.equal((await transfers([{job:{...complete.job,status:"complete"}}])).size,0);
});

test("queue failures are isolated and import errors hide service details",async t=>{
  t.mock.method(globalThis,"fetch",async (url:URL)=>{
    if (url.hostname === "radarr.test") return new Response("",{status:503});
    return Response.json({totalRecords:1,records:[{
      series:show,episode:{seasonNumber:1,episodeNumber:2},status:"completed",
      trackedDownloadState:"importBlocked",statusMessages:[{messages:["Permission denied /private/movies"]}]
    }]});
  });
  const result = await createLiveCatalog(config).transfers!([request("movie"),request("show",2)]);
  assert.equal(result.get("movie")?.stage,"unavailable");
  assert.equal(result.get("show")?.stage,"import_failed");
  assert.match(result.get("show")!.message,/access/);
  assert.doesNotMatch(JSON.stringify([...result]),/private/);
});

test("queued, importing, paused and unknown estimates", async ()=>{
  const {summarize} = await import("../src/web/transfers.js");
  assert.equal(summarize([{status:"queued"}])?.stage,"queued");
  assert.equal(summarize([{status:"completed",trackedDownloadState:"importPending"}])?.stage,"importing");
  assert.equal(summarize([{status:"paused"}])?.stage,"paused");
  assert.equal(summarize([{status:"downloading",size:0,sizeleft:0}])?.percent,undefined);
  assert.equal(summarize([{status:"downloading",timeleft:"00:05:00"},{status:"queued"}])?.etaSeconds,undefined);
});

const qbittorrent = {url:"http://qbt.test/web", username:"user", password:"private-password"};
const movieHash = "A".repeat(40);
const packHash = "B".repeat(40);
const secondHash = "C".repeat(40);

test("qBittorrent overrides a stale paused queue, reuses login and counts packs once",async t=>{
  const transfers = createLiveCatalog({...config,qbittorrent}).transfers!;
  let now = Date.now(), logins = 0, reads = 0;
  t.mock.method(Date,"now",()=>now);
  const row = {status:"paused",trackedDownloadState:"downloading",size:100,sizeleft:90,timeleft:"00:01:00"};
  const episode = (episodeNumber:number, downloadId:string)=>({...row, series:show,
    episode:{seasonNumber:1,episodeNumber},downloadId});
  t.mock.method(globalThis,"fetch",async (input:URL|string,init:RequestInit)=>{
    const url = new URL(input);
    if (url.hostname !== "qbt.test") {
      const records = url.hostname === "radarr.test" ? [{...row,movie,downloadId:movieHash}] :
        [episode(1,packHash),episode(2,packHash),episode(3,secondHash),episode(4,"D".repeat(40))];
      return Response.json({records,totalRecords:records.length});
    }
    if (url.pathname.endsWith("/auth/login")) {
      logins++;
      assert.equal(init.method,"POST");
      assert.equal((init.body as URLSearchParams).get("password"),qbittorrent.password);
      return new Response("Ok.",{headers:{"Set-Cookie":"SID=private-cookie; HttpOnly"}});
    }
    reads++;
    assert.equal(url.pathname,"/web/api/v2/torrents/info");
    assert.equal(new Headers(init.headers).get("Cookie"),"SID=private-cookie");
    const hashes = url.searchParams.get("hashes")!.split("|");
    assert.ok(!hashes.includes("d".repeat(40)));
    return Response.json(hashes.map(hash=>({
      hash,state:reads>2 ? "stoppedDL" : "downloading",
      size:hash.startsWith("c")?300:100,progress:hash.startsWith("c")?0.2:0.8,
      dlspeed:hash.startsWith("c")?500:1000,eta:hash.startsWith("c")?90:30
    })));
  });
  const entries = [request("movie"), request("show",1,2,3)];
  const first = await transfers(entries);
  assert.equal(first.get("movie")?.stage,"downloading");
  assert.equal(first.get("movie")?.percent,80);
  assert.equal(first.get("movie")?.bytesPerSecond,1000);
  assert.equal(first.get("movie")?.etaSeconds,30);
  assert.equal(first.get("show")?.percent,35);
  assert.equal(first.get("show")?.bytesPerSecond,1500);
  assert.equal(first.get("show")?.etaSeconds,90);
  assert.doesNotMatch(JSON.stringify([...first]),/private|cookie|hash|qbt.test/i);
  await transfers(entries);
  assert.equal(reads,2);
  now+=3000;
  const next = await transfers(entries);
  assert.equal(next.get("movie")?.stage,"paused");
  assert.equal(next.get("show")?.etaSeconds,undefined);
  assert.equal(logins,1);
});

test("qBittorrent renews expired sessions and ignores unknown ETA and stale Arr estimates",async t=>{
  let logins = 0;
  t.mock.method(globalThis,"fetch",async(input:string|URL)=>{
    const url = new URL(input);
    if(url.hostname==="radarr.test") return Response.json({totalRecords:1,records:[
      {movie,status:"downloading",downloadId:movieHash,timeleft:"00:04:11"}
    ]});
    if(url.pathname.endsWith("/login")) return new Response("Ok.",{headers:{"Set-Cookie":"SID="+(++logins)}});
    if(logins===1) return new Response("Forbidden",{status:403});
    return Response.json([{hash:movieHash,state:"forcedDL",progress:0.57,size:1000,dlspeed:101,eta:8640000}]);
  });
  const result = await createLiveCatalog({...config,qbittorrent}).transfers!([request("movie")]);
  assert.equal(logins,2);
  assert.equal(result.get("movie")?.percent,57);
  assert.equal(result.get("movie")?.etaSeconds,undefined);
});

test("qBittorrent outages fall back to Arr and completed downloads retain import errors",async t=>{
  t.mock.method(console,"warn",()=>{});
  let reads = 0;
  t.mock.method(globalThis,"fetch",async(input:string|URL)=>{
    const url = new URL(input);
    if (url.hostname==="qbt.test") {
      reads++;
      return new Response("Forbidden",{status:403});
    }
    const record = url.hostname==="sonarr.test" ?
      {series:show,episode:{seasonNumber:1,episodeNumber:1},downloadId:packHash,status:"completed",trackedDownloadState:"importBlocked"} :
      {movie,downloadId:movieHash,status:"downloading",size:100,sizeleft:25,timeleft:"00:00:13"};
    return Response.json({totalRecords:1,records:[record]});
  });
  const result = await createLiveCatalog({...config,qbittorrent:{url:qbittorrent.url}}).transfers!([request("show",1),request("movie")]);
  assert.equal(reads,1);
  assert.equal(result.get("movie")?.percent,75);
  assert.equal(result.get("movie")?.etaSeconds,13);
  assert.equal(result.get("movie")?.bytesPerSecond,undefined);
  assert.equal(result.get("show")?.stage,"import_failed");
});
