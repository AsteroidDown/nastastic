import test from "node:test";
import assert from "node:assert/strict";
import { discordAlerts } from "../src/web/discord.js";
import type { Job } from "../src/web/types.js";

const url = "https://discord.com/api/webhooks/123/fake-token";
const origin = "https://nastastic.app";
const job:Job = {
  media:{id:"show:42",kind:"show",title:"Show",year:2025,plexUrl:"private"},
  selection:{id:"show:42",season:1,picks:[[1,2],[1,3],[2,1]],quality:"HD"},
  status:"searching", id:"internal", createdAt:new Date().toISOString(), message:"private"
};
test("Discord is optional and rejects unrelated webhook hosts",()=>{
  assert.equal(discordAlerts("",origin),undefined);
  assert.throws(()=>discordAlerts(url.replace("discord.com","discord.com.example.org"),origin),/Invalid DISCORD/);
});
test("one scoped notification, no mentions or private fields",async()=>{
  let calls=0;
  const alert=discordAlerts(url,origin,async (target,init)=>{
    calls++;
    assert.equal(target,url+"?wait=true");
    assert.equal(init?.redirect,"error");
    const raw=String(init?.body);
    assert.doesNotMatch(raw,/private|internal|fake-token/);
    const data=JSON.parse(raw);
    assert.deepEqual(data.allowed_mentions.parse,[]);
    assert.equal(data.embeds[0].fields[2].value,"3 episodes · S1 E2, 3 · S2 E1");
    return new Response("{}");
  });
  await alert!(job,"@everyone");
  assert.equal(calls,1);
});
test("webhook errors do not include Discord response content",async()=>{
  const alert=discordAlerts(url,origin,async()=>new Response("secret",{status:429}));
  await assert.rejects(alert!(job,"Alex"),{message:"Discord rejected the notification."});
});
