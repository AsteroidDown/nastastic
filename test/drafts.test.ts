import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createDrafts, DraftLimitError } from "../src/web/drafts.js";
import type { Media } from "../src/web/types.js";

const show: Media = { id: "show:7", kind: "show", title: "Test", year: 2022, seasons: [1, 2] };
const movie: Media = { id: "movie:7", kind: "movie", title: "Film", year: 2023 };

async function setup(t: TestContext) {
  const base = await mkdtemp(join(tmpdir(), "nastastic-drafts-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const dir = join(base, ".data");
  return { dir, drafts: createDrafts(dir) };
}

test("simultaneous saves preserve distinct seasons, deduplicate, and survive restart", async t => {
  const { dir, drafts } = await setup(t);
  assert.deepEqual(await drafts.list("user1"), []);
  const [one, same, two, full, film] = await Promise.all([
    drafts.save("user1", show, 1), drafts.save("user1", show, 1),
    drafts.save("user1", show, 2), drafts.save("user1", show, "full"), drafts.save("user1", movie)
  ]);
  assert.deepEqual(one, same);
  const reopened = createDrafts(dir);
  assert.deepEqual(await reopened.list("user1"), [film, full, two, one]);
  assert.deepEqual(await reopened.list("user2"), []);
  await reopened.remove("user2", two.id);
  assert.equal((await reopened.list("user1")).length, 4);
  await reopened.remove("user1", two.id);
  await reopened.remove("user1", two.id);
  assert.deepEqual(await drafts.list("user1"), [film, full, one]);
});

test("files are private, self-contained and exclude credentials and Plex state", async t => {
  const { dir, drafts } = await setup(t);
  const media = { ...movie, plexKey: "123", plexUrl: "https://app.plex.tv/secret", inLibrary: true,
    poster: "https://name:secret@image.tmdb.org/t/p/w500/poster.jpg?token=secret", serverToken: "secret" };
  const result = await drafts.save("../account", media);
  assert.deepEqual(result.media, { ...movie, poster: "https://image.tmdb.org/t/p/w500/poster.jpg" });
  await drafts.save("../account", { ...show, poster: "/api/artwork/secret" }, "full");
  await assert.rejects(drafts.save("../account", { ...movie, id: "plex:123" }));
  const files = await readdir(dir);
  assert.equal(files.length, 1);
  const file = join(dir, files[0]);
  if (process.platform !== "win32") {
    assert.equal((await stat(dir)).mode & 0o077, 0);
    assert.equal((await stat(file)).mode & 0o077, 0);
  }
  assert.doesNotMatch(await readFile(file, "utf8"), /account|secret|plex|inLibrary/);
});

test("capacity is per account and does not evict saved requests", async t => {
  const { drafts } = await setup(t);
  for (let n = 1; n <= 100; n++) await drafts.save("one", { ...movie, id: "movie:" + n });
  const existing = await drafts.save("one", movie);
  await assert.rejects(drafts.save("one", show, 1), DraftLimitError);
  await drafts.save("two", show, 1);
  await drafts.remove("one", existing.id);
  await drafts.save("one", show, 1);
  assert.equal((await drafts.list("one")).length, 100);
  assert.equal((await drafts.list("two")).length, 1);
});

test("a damaged file is never overwritten on a failed save", async t => {
  const { drafts, dir } = await setup(t);
  await drafts.save("owner", movie);
  const path = join(dir, (await readdir(dir))[0]);
  await writeFile(path, "{");
  await assert.rejects(drafts.save("owner", show, 1));
  assert.equal(await readFile(path, "utf8"), "{");
});
