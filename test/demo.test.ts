import assert from "node:assert/strict";
import test from "node:test";
import { createDemoCatalog } from "../src/web/demo.js";

test("demo search and requests work without calling a media provider", async t => {
  const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("Unexpected provider call"); });
  const demo = createDemoCatalog();
  const [show] = await demo.search("tvdb:371980");
  assert.equal(show.title, "Severance");
  assert.deepEqual(await demo.search("Severance"), [show]);
  assert.deepEqual(await demo.search("tvdb:9999999"), []);
  assert.equal((await demo.search("Shogun"))[0].title, "Shōgun");
  const result = await demo.request({ id: show.id, quality: "1080p", season: 1 });
  assert.match(result.message, /Simulated/);
  assert.equal(fetch.mock.callCount(), 0);
});
