import assert from "node:assert/strict";
import test from "node:test";
import { createPlexAuth } from "../src/web/plex-auth.js";

const auth = createPlexAuth("media-server");
const client = "random-client";
const callback = "https://requests.test/auth/finish?state=123&test=1";
const pin = { id: 32, code: "sample-strong-pin", clientIdentifier: client };
const account = { id: 123, username: "sample-user", email: "private@example.test" };
const server = { clientIdentifier: "media-server", provides: "server", accessToken: "server-token", owned: false };

test("Plex login creates a strong PIN and forwards to Plex with the bound callback", async t => {
  const before = Date.now();
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(init.redirect, "error");
    assert.ok(init.signal);
    const headers = new Headers(init.headers);
    assert.equal(headers.get("X-Plex-Client-Identifier"), client);
    assert.equal(headers.get("X-Plex-Product"), "NAStastic");
    assert.equal(headers.has("X-Plex-Token"), false);
    if (init.method === "POST") {
      assert.equal(url, "https://plex.tv/api/v2/pins?strong=true");
      return Response.json({ ...pin, expiresIn: 60 });
    }
    assert.equal(url, "https://plex.tv/api/v2/pins/32?code=sample-strong-pin");
    return Response.json({ ...pin, authToken: "account-token" });
  });
  const result = await auth.start(client, callback);
  assert.ok(result.expiresAt >= before + 60_000 && result.expiresAt <= Date.now() + 60_000);
  const url = new URL(result.url);
  assert.equal(url.origin + url.pathname, "https://app.plex.tv/auth");
  assert.equal(url.search, "");
  assert.deepEqual(Object.fromEntries(new URLSearchParams(url.hash.slice(2))), {
    clientID: client, code: pin.code, forwardUrl: callback, "context[device][product]": "NAStastic"
  });
  assert.equal(await auth.exchange(client, result.id, result.code), "account-token");
});

test("weak, expired, unclaimed and mismatched Plex PINs do not authenticate", async t => {
  const payloads = [
    { ...pin, code: "abcd" }, { ...pin, expiresAt: "2020-01-01T00:00:00Z" },
    { ...pin, authToken: null }, { ...pin, code: "other-pin", authToken: "account-token" },
    { ...pin, clientIdentifier: "other-client", authToken: "account-token" }
  ];
  t.mock.method(globalThis, "fetch", async () => payloads.length ? Response.json(payloads.shift()) : new Response("", { status: 404 }));
  await assert.rejects(auth.start(client, callback), /strong/);
  await assert.rejects(auth.start(client, callback), /expired/);
  for (let i = 0; i < 4; i++) assert.equal(await auth.exchange(client, pin.id, pin.code), undefined);
});

test("owners and shared users receive only their configured server token", async t => {
  let owned = false;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    assert.equal(init.redirect, "error");
    assert.equal(headers.get("X-Plex-Token"), "account-token");
    assert.equal(headers.get("X-Plex-Client-Identifier"), client);
    assert.doesNotMatch(url, /account-token/);
    if (url === "https://plex.tv/api/v2/user") return Response.json(account);
    assert.match(url, /^https:\/\/clients\.plex\.tv\/api\/v2\/resources\?/);
    return Response.json([
      { ...server, clientIdentifier: "different-server", accessToken: "unrelated-token" },
      { ...server, owned, provides: "player,server" }
    ]);
  });
  for (owned of [false, true]) {
    assert.deepEqual(await auth.verify(client, "account-token"), {
      id: "123", name: "sample-user", owned, serverToken: "server-token"
    });
  }
});

test("a valid Plex account alone, a lookalike server and an unusable resource cannot grant access", async t => {
  assert.throws(() => createPlexAuth(" "), /identifier/);
  let devices: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => Response.json(url.endsWith("/user") ? account : devices));
  assert.equal(await auth.verify(client, "account-token"), undefined);
  devices = [
    { ...server, clientIdentifier: "other", name: server.clientIdentifier, owned: true },
    { ...server, provides: "player,not-server" },
    { ...server, accessToken: " " },
    { ...server, accessToken: null }
  ];
  assert.equal(await auth.verify(client, "account-token"), undefined);
});

test("revocation denies access, while provider failures throw without leaking credentials", async t => {
  let status = 401;
  t.mock.method(globalThis, "fetch", async () => {
    if (status === 0) throw new Error("network error with private-value");
    return new Response("private-value", { status });
  });
  assert.equal(await auth.verify(client, "account-token"), undefined);
  for (status of [200, 500, 0]) {
    await assert.rejects(auth.verify(client, "account-token"), /^Error: Plex authentication is temporarily unavailable\.$/);
  }
});
