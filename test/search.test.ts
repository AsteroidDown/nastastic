import assert from "node:assert/strict";
import test from "node:test";
import { combineResults, matchLibrary } from "../src/web/search.js";
import type { Media } from "../src/web/types.js";

const series: Media = { title:"Shōgun", kind:"show", id:"show:42", year:2024, plexKey:"12", episodeCount:10 };
const movie: Media = { title:"Shogun", kind:"movie", id:"movie:42", year:1979, plexKey:"51" };

test("in-memory Plex search handles accents, partial matches, years and TVDB IDs", () => {
  const library = [movie, series];
  assert.deepEqual(matchLibrary(library, "shog"), library);
  assert.deepEqual(matchLibrary(library, "shogun 2024"), [series]);
  assert.deepEqual(matchLibrary(library, "TVDB: 42"), [series]);
});

test("duplicates merge only by provider ID and retain both playback and season metadata", () => {
  const lookup = { title:"Shogun", kind:"show", id:series.id, year:2024, seasons:[1,2] } as const;
  const other: Media = {title:"Shogun", kind:"show", id:"show:123",year:1980};
  const {ready,other: more} = combineResults([series],"shogun",[
    {...lookup, seasons:[1,2]}, other, other, {...movie, plexKey:undefined}
  ]);
  assert.equal(ready.length, 1);
  assert.equal(ready[0].plexKey, "12");
  assert.equal(ready[0].title, series.title);
  assert.equal(ready[0].episodeCount,10);
  assert.deepEqual(ready[0].seasons,[1,2]);
  assert.deepEqual(more.map(item=>item.id), ["show:123","movie:42"]);
});
