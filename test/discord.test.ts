import test from "node:test";
import assert from "node:assert/strict";
import { discordAlerts } from "../src/web/discord.js";
import type { Job } from "../src/web/types.js";

import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
const job:Job = {
  media:{id:"show:42",kind:"show",title:"Show",year:2025,plexUrl:"private"},
  selection:{id:"show:42",season:1,picks:[[1,2],[1,3],[2,1]],quality:"HD"},
  status:"searching", id:"internal", createdAt:new Date().toISOString(), message:"private"
};
test("only the scoped alert reaches the bot directory", async t => {
  assert.equal(discordAlerts(""), undefined);
  const dir = await mkdtemp(join(tmpdir(), "requests-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await discordAlerts(dir)!(job, "Alex");
  assert.deepEqual(await readdir(dir), ["internal.json"]);
  const raw = await readFile(join(dir, "internal.json"), "utf8");
  assert.doesNotMatch(raw, /private|internal/);
  assert.deepEqual(JSON.parse(raw), {
    title: "Show (2025)", mediaId: "show:42", requester: "Alex",
    service: "Sonarr", selection: "3 episodes · S1 E2, 3 · S2 E1", createdAt: job.createdAt
  });
  await assert.rejects(discordAlerts(join(dir, "missing"))!(job, "Alex"));
});
