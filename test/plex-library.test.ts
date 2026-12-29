import assert from "node:assert/strict";
import test from "node:test";
import { createPlexLibrary, PlexAccessDenied } from "../src/web/plex-library.js";

const origin = "https://plex.test:32400";
const machineIdentifier = "my-machine";
const library = createPlexLibrary(origin, machineIdentifier);
const body = (data: object, headers?: HeadersInit) => Response.json({ MediaContainer: data }, { headers });
const movie = {
  ratingKey: "20", type: "movie", title: "Film", guid: "plex://movie/abc", year: 2023,
  Guid: [{ id: "imdb://tt001" }, { id: "tmdb://42" }], Genre: [{ tag: "Drama" }],
  thumb: "/library/metadata/20/thumb/100", art: "/library/metadata/20/art", duration: 5_400_000,
  addedAt: 5, Media: [{ Part: [{ file: "/private/location" }] }]
};

test("Plex browses shared movie and show sections only, with header pagination and exact provider IDs", async t => {
  const pages: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    const headers = new Headers(init.headers);
    assert.equal(url.origin, origin);
    assert.equal(init.redirect, "error");
    assert.equal(headers.get("X-Plex-Client-Identifier"), "client");
    assert.equal(headers.get("Accept"), "application/json");
    assert.ok(!url.href.includes("secret"));
    if (url.pathname === "/identity") {
      assert.ok(!headers.has("X-Plex-Token"));
      return body({ machineIdentifier });
    }
    assert.equal(headers.get("X-Plex-Token"), "secret");
    if (url.pathname === "/library/sections") {
      return body({ Directory: [
        { key: "1", type: "movie" }, { key: "2", type: "show" }, { key: "3", type: "artist" },
        { key: "https://untrusted.test", type: "movie" }
      ] });
    }
    const offset = Number(headers.get("X-Plex-Container-Start"));
    assert.ok(Number(headers.get("X-Plex-Container-Size")) > 1);
    assert.equal(url.searchParams.get("includeGuids"), "1");
    pages.push(url.pathname + ":" + offset);
    if (url.pathname === "/library/sections/1/all") {
      assert.equal(url.searchParams.get("type"), "1");
      const item = offset ? { ...movie, ratingKey: "21", addedAt: 1, Guid: [] } : movie;
      return body({ Metadata: [item] }, {
        "X-Plex-Container-Start": String(offset), "X-Plex-Container-Total-Size": "2"
      });
    }
    assert.equal(url.pathname, "/library/sections/2/all");
    assert.equal(url.searchParams.get("type"), "2");
    return body({ offset: 0, totalSize: 1, Metadata: [{
      ratingKey: "22", title: "TV series", type: "show", Guid: [{ id: "tmdb://7" }, { id: "tvdb://42" }],
      childCount: 2, leafCount: 5, addedAt: 10, thumb: "https://untrusted.test"
    }] });
  });
  const result = await library.list("client", "secret");
  assert.deepEqual(pages, ["/library/sections/1/all:0", "/library/sections/1/all:1", "/library/sections/2/all:0"]);
  assert.deepEqual(result.map(item => item.id), ["show:42", "movie:42", "plex:21"]);
  assert.equal(result[0].seasonCount, 2);
  assert.equal(result[0].episodeCount, 5);
  assert.equal(result[0].seasons, undefined);
  assert.equal(result[0].poster, undefined);
  assert.deepEqual(result[1].genres, ["Drama"]);
  assert.equal(result[1].runtime, 90);
  assert.equal(result[1].poster, "/api/artwork/20/thumb/100");
  assert.equal(result[1].backdrop, "/api/artwork/20/art");
  assert.equal(result[1].plexKey, "20");
  assert.equal(result[1].plexUrl, "https://app.plex.tv/desktop/#!/server/my-machine/details?key=%2Flibrary%2Fmetadata%2F20");
  assert.equal(result[2].poster, undefined);
  assert.doesNotMatch(JSON.stringify(result), /private|untrusted|secret|plex\.test/);
});

test("Plex handles legacy IDs, duplicate editions and an unpaged response without mixing users", async t => {
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    if (url.pathname === "/identity") return body({ machineIdentifier });
    if (new Headers(init.headers).get("X-Plex-Token") !== "owner") return body({ size: 0 });
    if (url.pathname === "/library/sections") return body({ Directory: [{ key: "1", type: "movie" }] });
    return body({ Metadata: [
      movie,
      { ...movie, ratingKey: "100", Guid: [], guid: "com.plexapp.agents.themoviedb://42?lang=en", addedAt: 50 },
      { ...movie, ratingKey: "101", deletedAt: 10, addedAt: 80 }
    ] });
  });
  const owner = await library.list("owner-client", "owner");
  assert.deepEqual(owner.map(item => [item.id, item.plexKey]), [["movie:42", "100"]]);
  assert.deepEqual(await library.list("shared-client", "shared"), []);
});

test("a server mismatch never receives the user's Plex access token", async t => {
  assert.throws(() => createPlexLibrary("https://user@host", machineIdentifier));
  assert.throws(() => createPlexLibrary("file:///tmp/test", machineIdentifier));
  const request = t.mock.method(globalThis, "fetch", async (_url: URL, init: RequestInit) => {
    assert.equal(new Headers(init.headers).has("X-Plex-Token"), false);
    return body({ machineIdentifier: "different" });
  });
  await assert.rejects(library.list("client", "token"), PlexAccessDenied);
  await assert.rejects(library.list("client", ""), PlexAccessDenied);
  assert.equal(request.mock.callCount(), 1);
});

test("Plex 401/403 block library and artwork and an outage does not return an empty collection", async t => {
  let status = 401;
  t.mock.method(globalThis, "fetch", async (url: URL) =>
    url.pathname === "/identity" ? body({ machineIdentifier }) : new Response("secret", { status }));
  await assert.rejects(library.list("client", "token"), PlexAccessDenied);
  status = 403;
  await assert.rejects(library.artwork("client", "token", "/api/artwork/20/art"), PlexAccessDenied);
  status = 503;
  await assert.rejects(library.list("client", "token"), /Plex library unavailable/);
});

test("Plex artwork accepts only metadata images from the configured server", async t => {
  let type = "image/jpeg";
  const request = t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    assert.equal(url.href, origin + "/library/metadata/20/thumb/100");
    assert.equal(init.redirect, "error");
    assert.equal(new Headers(init.headers).get("X-Plex-Token"), "user");
    return new Response("image", { headers: { "Content-Type": type } });
  });
  for (const path of ["//remote.test/path", "/api/artwork/20/thumb?x", "/api/artwork/20/thumb/../99", "/api/artwork/20/file"]) {
    assert.equal(await library.artwork("client", "user", path), undefined);
  }
  assert.equal(request.mock.callCount(), 0);
  const image = await library.artwork("client", "user", "/api/artwork/20/thumb/100");
  assert.equal(image?.type, type);
  assert.equal(new TextDecoder().decode(image?.data), "image");
  type = "image/svg+xml";
  assert.equal(await library.artwork("client", "user", "/api/artwork/20/thumb/100"), undefined);
});

test("Plex episode inventory pages through allLeaves and returns playback links without credentials",async t=>{
  t.mock.method(globalThis,"fetch",async(url:URL,init:RequestInit)=>{
    const headers=new Headers(init.headers);
    assert.equal(headers.get("X-Plex-Token"),"secret");
    assert.equal(url.pathname,"/library/metadata/42/allLeaves");
    const offset=Number(headers.get("X-Plex-Container-Start"));
    return body({offset,totalSize:2,Metadata:[{type:"episode",index:offset+1,parentIndex:1,
      title:"Test",ratingKey:String(101+offset),Guid:[{id:"tvdb://"+(501+offset)}]}]});
  });
  const rows=await library.episodes!("client","secret","42");
  assert.deepEqual(rows.map(e=>e.tvdb),[501,502]);
  assert.match(rows[1].url,/my-machine.*102$/);
  assert.doesNotMatch(JSON.stringify(rows),/secret/);
});

test("Plex date sorting uses full movie dates and aired regular episodes across pages", async t => {
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    if (url.pathname === "/identity") return body({machineIdentifier});
    if (url.pathname === "/library/sections") return body({Directory:[{key:"1",type:"movie"},{key:"2",type:"show"}]});
    if (url.pathname === "/library/sections/1/all") return body({Metadata:[{...movie,originallyAvailableAt:"2023-09-11"}]});
    if (url.searchParams.get("type")==="2") return body({Metadata:[]});
    assert.equal(url.searchParams.get("type"),"4");
    const offset = Number(new Headers(init.headers).get("X-Plex-Container-Start"));
    const ep = {type:"episode",grandparentRatingKey:"22",parentIndex:1};
    const rows = [
      {...ep,originallyAvailableAt:"2020-11-03"},
      {...ep,originallyAvailableAt:"9999-01-01"},
      {...ep,originallyAvailableAt:"2020-03-14"},
      {...ep,originallyAvailableAt:"2017-01-01",parentIndex:0},
      {...ep,originallyAvailableAt:"2019-01-01",deletedAt:1},
      {...ep,originallyAvailableAt:"2020-02-31"},
      {...ep,grandparentRatingKey:"23",originallyAvailableAt:"2020-06-01"}
    ];
    return body({offset,totalSize:rows.length,Metadata:rows.slice(offset,offset+2)});
  });
  assert.equal((await library.list("client","secret"))[0].releaseDate,"2023-09-11");
  assert.deepEqual(await library.episodeDates!("client","secret"), {
    "22":{earliest:"2020-03-14",latest:"2020-11-03"},
    "23":{earliest:"2020-06-01",latest:"2020-06-01"}
  });
});
