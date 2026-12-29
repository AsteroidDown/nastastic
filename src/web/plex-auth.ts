import { remoteOrigins } from "./remote.js";

export type PlexUser = {
  id: string;
  name: string;
  owned: boolean;
  serverToken: string;
  origins?: string[];
};

export type PlexAuth = {
  start(clientId: string, forwardUrl: string): Promise<{ id: number; code: string; url: string; expiresAt: number }>;
  exchange(clientId: string, id: number, code: string): Promise<string | undefined>;
  verify(clientId: string, token: string): Promise<PlexUser | undefined>;
};

const product = "NAStastic";
const api = "https://plex.tv/api/v2";
const resources = "https://clients.plex.tv/api/v2/resources?includeHttps=1&includeRelay=1&includeIPv6=1";

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function credential(value: unknown): value is string {
  return typeof value === "string" && /^[!-~]+$/.test(value);
}

// Keep the Plex account token in request headers. Never follow a redirect carrying it.
async function plex(url: string, clientId: string, token?: string, method = "GET"): Promise<unknown> {
  try {
    const response = await fetch(url, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
      headers: {
        Accept: "application/json",
        "X-Plex-Product": product,
        "X-Plex-Client-Identifier": clientId,
        ...(token && { "X-Plex-Token": token })
      }
    });
    if (response.status === 401 || response.status === 403) return undefined;
    if (!token && [400, 404, 410, 422].includes(response.status)) return undefined;
    if (!response.ok) throw new Error();
    return await response.json();
  } catch {
    // Fetch errors and malformed response bodies can include sensitive request data.
    throw new Error("Plex authentication is temporarily unavailable.");
  }
}

export const plexPins: Pick<PlexAuth, "start" | "exchange"> = {
  async start(clientId, forwardUrl) {
    const pin = await plex(`${api}/pins?strong=true`, clientId, undefined, "POST");
    if (!record(pin) || typeof pin.id !== "number" || !Number.isSafeInteger(pin.id) || pin.id <= 0 ||
        !credential(pin.code) || pin.code.length <= 4) {
      throw new Error("Plex did not issue a strong sign-in PIN.");
    }
    const params = new URLSearchParams({
      clientID: clientId, code: pin.code, forwardUrl, "context[device][product]": product
    });
    const now = Date.now();
    const expiresAt = Math.min(
      now + 5 * 60_000,
      typeof pin.expiresIn === "number" ? now + pin.expiresIn * 1000 : Infinity,
      typeof pin.expiresAt === "string" ? Date.parse(pin.expiresAt) : Infinity
    );
    if (!(expiresAt > now)) throw new Error("Plex issued an expired sign-in PIN.");
    return { id: pin.id, code: pin.code, url: "https://app.plex.tv/auth#?" + params, expiresAt };
  },

  async exchange(clientId, id, code) {
    if (!Number.isSafeInteger(id) || id <= 0 || !credential(code)) return;
    const pin = await plex(`${api}/pins/${id}?${new URLSearchParams({ code })}`, clientId);
    if (!record(pin) || !credential(pin.authToken)) return;
    if (pin.id !== undefined && pin.id !== id) return;
    if (pin.code !== undefined && pin.code !== code) return;
    if (pin.clientIdentifier !== undefined && pin.clientIdentifier !== clientId) return;
    return pin.authToken;
  }
};

async function servers(clientId: string, token: string) {
  const devices = await plex(resources, clientId, token);
  if (!Array.isArray(devices)) return [];
  return devices.flatMap(device => {
    if (!record(device) || !credential(device.accessToken) ||
        typeof device.clientIdentifier !== "string" || !/^[\w-]{1,128}$/.test(device.clientIdentifier)) return [];
    const provides = typeof device.provides === "string" ? device.provides.split(",") : device.provides;
    if (!Array.isArray(provides) || !provides.includes("server")) return [];
    return [{
      id: device.clientIdentifier,
      name: typeof device.name === "string" ? device.name : "Plex Media Server",
      owned: device.owned === true,
      serverToken: device.accessToken,
      origins: remoteOrigins(device.connections)
    }];
  });
}

export async function ownedServers(clientId: string, token: string) {
  return (await servers(clientId, token)).filter(device => device.owned).map(({ id, name }) => ({ id, name }));
}

export function createPlexAuth(machineIdentifier: string): PlexAuth {
  if (!credential(machineIdentifier)) throw new Error("A Plex server identifier is required.");
  return {
    ...plexPins,
    async verify(clientId, token) {
      if (!credential(token)) return;
      const user = await plex(`${api}/user`, clientId, token);
      if (!record(user) || typeof user.id !== "number" || !Number.isSafeInteger(user.id) || user.id <= 0) return;
      const server = (await servers(clientId, token)).find(device => device.id === machineIdentifier);
      if (!server) return;
      const name = [user.friendlyName, user.username, user.title].find(
        (value): value is string => typeof value === "string" && Boolean(value.trim())
      );
      return {
        id: String(user.id), name: name?.trim() || "Plex user",
        owned: server.owned, serverToken: server.serverToken,
        ...(server.origins.length && { origins: server.origins })
      };
    }
  };
}
