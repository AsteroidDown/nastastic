import assert from "node:assert/strict";
import test from "node:test";
import { createMetadata } from "../src/web/metadata.js";

const show = {
  tvdbId: 42, tmdbId: 67, title: "The Program", firstAired: "2025-12-30",
  rating: { value: "7.2" }, genres: ["Drama"], runtime: 25, overview: "Description",
  seasons: [{ seasonNumber: 3 }, { seasonNumber: 0 }, { seasonNumber: 1 }, { seasonNumber: 1 }, {}],
  images: [
    { coverType: "Poster", url: "https://artworks.thetvdb.com/banners/p.jpg?private=1" },
    { coverType: "Fanart", url: "https://artworks.thetvdb.com.invalid/secret.jpg" }
  ],
  private: "filtered"
};
const film = {
  TmdbId: 42, Title: "Program", Year: 2020, MovieRatings: { Tmdb: {Value: 8.251} },
  Images: [
    { CoverType: "Poster", Url: "https://image.tmdb.org/t/p/original/film.jpg" },
    { CoverType: "Fanart", Url: "http://localhost/secret" }
  ]
};

test("metadata separates TVDB shows and TMDB movies, prioritizes exact titles and sanitizes artwork", async t => {
  const metadata = createMetadata();
  const urls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    urls.push(url.href);
    assert.equal(init.redirect, "error");
    assert.ok(init.signal);
    assert.deepEqual(init.headers, { Accept: "application/json" });
    return Response.json(url.hostname === "skyhook.sonarr.tv" ? [show, show, {}] : [film, null, { ...film, TmdbId: -1 }]);
  });
  const { items, unavailable } = await metadata.search(" Program ");
  assert.deepEqual(urls, ["https://skyhook.sonarr.tv/v1/tvdb/search/en/?term=program", "https://api.radarr.video/v1/search?q=program"]);
  assert.deepEqual(unavailable, []);
  assert.deepEqual(items.map(item => item.id), ["movie:42", "show:42"]);
  assert.equal(items[0].poster, "https://image.tmdb.org/t/p/w500/film.jpg");
  assert.equal(items[0].rating, 8.3);
  assert.equal(items[1].poster, "https://artworks.thetvdb.com/banners/p.jpg");
  assert.equal(items[1].year, 2025);
  assert.equal(items[1].rating, 7.2);
  assert.deepEqual(items[1].seasons, [1, 3]);
  assert.doesNotMatch(JSON.stringify(items), /filtered|private|secret/);
  items[0].plexKey = "private";
  assert.equal((await metadata.resolve("movie:42"))?.plexKey, undefined);
  assert.equal(await metadata.resolve("movie:67"), undefined);
});

test("exact TVDB lookup never queries Radarr and rejects an unrelated or missing match", async t => {
  const metadata = createMetadata();
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    requests.push(url.href);
    return url.pathname.endsWith("/44") ? new Response(null, { status: 404 }) : Response.json(show);
  });
  assert.equal((await metadata.search("TVDB: 42")).items[0].id, "show:42");
  assert.deepEqual((await metadata.search("tvdb:43")).items, []);
  assert.deepEqual(await metadata.search("tvdb:44"), {items: [], unavailable: []});
  assert.deepEqual(requests, [42, 43, 44].map(id => "https://skyhook.sonarr.tv/v1/tvdb/shows/en/" + id));
});

test("metadata timeouts and malformed responses are reported per provider without leaking errors", async t => {
  const metadata = createMetadata();
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    if (url.hostname === "skyhook.sonarr.tv") throw new Error("internal timeout details");
    return Response.json(url.searchParams.get("q") === "program" ? [film] : {});
  });
  const result = await metadata.search("program");
  assert.equal(result.items[0].id, "movie:42");
  assert.deepEqual(result.unavailable, ["show"]);
  assert.deepEqual(await metadata.search("other"), {items: [], unavailable: ["show", "movie"]});
});

test("equivalent searches share in-flight work and cache only until expiry", async t => {
  const metadata = createMetadata();
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const request = t.mock.method(globalThis, "fetch", async (url: URL) =>
    Response.json(url.hostname === "skyhook.sonarr.tv" ? [show] : [film]));
  await Promise.all([metadata.search("The  Program"), metadata.search("the program")]);
  await metadata.search(" THE PROGRAM ");
  assert.equal(request.mock.callCount(), 2);
  now += 601_000;
  assert.equal((await metadata.resolve("show:42"))?.title, show.title);
  await metadata.search("the program");
  assert.equal(request.mock.callCount(), 4);
  now += 1_801_000;
  assert.equal(await metadata.resolve("show:42"), undefined);
});

test("one-provider lookups stay independent, reuse cached results and retry failures", async t => {
  const metadata = createMetadata();
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    calls.push(url.hostname);
    if (url.hostname === "api.radarr.video") return Response.json([film]);
    if (calls.length === 2) return new Response(null, {status: 503});
    return Response.json([show]);
  });
  const movies = await metadata.search("program", "movie");
  assert.deepEqual(movies.items.map(item => item.id), ["movie:42"]);
  assert.deepEqual(calls, ["api.radarr.video"]);
  assert.deepEqual((await metadata.search("program", "show")).unavailable, ["show"]);
  assert.equal((await metadata.search("program", "show")).items[0].id, "show:42");
  assert.equal((await metadata.search("program")).items.length, 2);
  assert.deepEqual(calls, ["api.radarr.video", "skyhook.sonarr.tv", "skyhook.sonarr.tv"]);
});

test("title details return safe episode stills and tolerate absent or invalid images", async t=>{
  const {lookupTitle}=await import("../src/web/title.js");
  const images=["https://artworks.thetvdb.com/banners/episode.jpg?token=private",undefined,
    "https://artworks.thetvdb.com.example.org/image.jpg","http://images.thetvdb.com/image.jpg"];
  t.mock.method(globalThis,"fetch",async()=>Response.json({...show,episodes:images.map((image,i)=>({
    seasonNumber:1,episodeNumber:i+1,image
  }))}));
  const info=await lookupTitle("show:42");
  assert.deepEqual(info.episodes.map(e=>e.image),["https://artworks.thetvdb.com/banners/episode.jpg",undefined,undefined,undefined]);
});
