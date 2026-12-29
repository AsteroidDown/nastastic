import assert from "node:assert/strict";
import test from "node:test";
import { connectRemote, remoteOrigins } from "../src/web/remote.js";

const direct = "https://8-8-8-8.example.plex.direct:32400";
const fallback = "https://1-1-1-1.example.plex.direct";
const viaRelay = "https://relay-us.plex.tv";
const connection = { uri: direct, local: false, protocol: "https", port: 32400, address: "8.8.8.8" };

test("Plex direct HTTPS endpoints precede relay endpoints, without duplicates", () => {
  const v6 = "https://2606-4700-4700--1111.example.plex.direct";
  assert.deepEqual(remoteOrigins([
    { uri: fallback + ":443", local: false, relay: true },
    { uri: viaRelay, local: false, relay: true },
    connection, { ...connection, uri: direct + "/" },
    { uri: v6, local: false }, connection
  ]), [direct, v6, fallback, viaRelay]);
});

test("Plex discovery ignores local, malformed, unrelated and insecure origins", () => {
  assert.deepEqual(remoteOrigins(undefined), []);
  const unsafe = [
    "https://plex.direct", "https://my.example.com", "https://8-8-8-8.plex.direct",
    "https://8-8-8-8.x.plex.direct.invalid", "https://app.plex.tv", "https://relay-us.plex.tv.invalid",
    "https://user:secret@8-8-8-8.example.plex.direct", direct + "/private", direct + "/../",
    direct + "?token=secret", direct + "#private", direct + "0", fallback + ":0",
    direct.replace("https:", "http:"),
    ...["0-0-0-0", "127-0-0-1", "10-1-2-3", "172-31-0-1", "192-168-0-1", "169-254-169-254",
      "100-64-0-1", "255-255-255-255", "999-99-9-9", "fe80--1", "2--1", "--1", "fc00--1234", "--ffff-7f00-1"]
      .map(host => "https://" + host + ".example.plex.direct")
  ];
  assert.deepEqual(remoteOrigins([
    null, {}, { ...connection, local: true }, { ...connection, protocol: "http" },
    { ...connection, port: 443 }, { ...connection, address: "192.168.0.1" },
    ...unsafe.map(uri => ({local: false, uri}))
  ]), []);
});

test("remote identity check falls back only to an exact claimed machine without passing credentials", async t => {
  const attempts: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    assert.equal(url.pathname, "/identity");
    assert.equal(url.search, "");
    assert.equal(init.redirect, "error");
    assert.ok(init.signal);
    const headers = new Headers(init.headers);
    assert.equal(headers.get("X-Plex-Client-Identifier"), "browser-id");
    assert.equal(headers.get("X-Plex-Token"), null);
    attempts.push(url.origin);
    return Response.json({ MediaContainer: {
      claimed: url.origin !== fallback,
      machineIdentifier: url.origin === direct ? "someone-else" : "my-machine"
    } });
  });
  const selected = await connectRemote("my-machine", ["https://unrelated.test", direct, fallback, viaRelay], "browser-id");
  assert.equal(selected, viaRelay);
  assert.deepEqual(attempts, [direct, fallback, viaRelay]);
});

test("network and HTTP errors lead to a sanitized remote connection failure", async t => {
  const probe = t.mock.method(globalThis, "fetch", async (url: URL) => {
    if (url.origin === direct) throw new Error("sensitive internal error " + url.origin);
    return new Response("secret", {status: 503});
  });
  await assert.rejects(connectRemote("machine", [direct, fallback], "client"), /^Error: No secure remote connection could verify this Plex server\.$/);
  assert.equal(probe.mock.callCount(), 2);
});
