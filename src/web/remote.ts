import { BlockList, isIP } from "node:net";

// Plex encodes the destination address in the hostname. Treat the advertised
// "local" flag as a hint only: a private address must never be a remote probe.
const reserved = new BlockList();
for (const cidr of [
  "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16",
  "172.16.0.0/12", "192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24", "192.168.0.0/16",
  "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/3"
]) {
  const [network, prefix] = cidr.split("/");
  reserved.addSubnet(network, Number(prefix));
}
reserved.addSubnet("2001:db8::", 32, "ipv6");
reserved.addSubnet("2002::", 16, "ipv6");

function publicAddress(address: string): boolean {
  if (isIP(address) === 4) return !reserved.check(address);
  return isIP(address) === 6 && /^[23][a-f0-9]{3}:/i.test(address) && !reserved.check(address, "ipv6");
}

function remoteOrigin(uri: unknown) {
  if (typeof uri !== "string" || !/^https:\/\/[a-z0-9.-]+(?::[1-9]\d{0,4})?\/?$/i.test(uri) || !URL.canParse(uri)) return;
  const { hostname, origin } = new URL(uri);
  const match = /^([a-f0-9-]{1,63})\.([a-z0-9]{1,63})\.plex\.direct$/.exec(hostname);
  if (match && (publicAddress(match[1].replaceAll("-", ".")) || publicAddress(match[1].replaceAll("-", ":")))) {
    return origin;
  }
  if (/^relay(?:-[a-z0-9-]{1,57})?\.[a-z0-9]{1,63}\.plex\.direct$/.test(hostname) ||
      /^relay-[a-z0-9-]{1,57}\.plex\.tv$/.test(hostname)) return origin;
}

export function remoteOrigins(connections: unknown): string[] {
  if (!Array.isArray(connections)) return [];
  const direct: string[] = [];
  const relay: string[] = [];
  for (const item of connections) {
    if (!item || typeof item !== "object" || item.local !== false) continue;
    if (item.protocol !== undefined && item.protocol !== "https") continue;
    const origin = remoteOrigin(item.uri);
    if (!origin) continue;
    const url = new URL(origin);
    if (item.port !== undefined && item.port !== Number(url.port || 443)) continue;
    if (typeof item.address === "string" && isIP(item.address) && !publicAddress(item.address)) continue;
    const viaRelay = item.relay === true || url.hostname.startsWith("relay");
    (viaRelay ? relay : direct).push(origin);
  }
  return [...new Set([...direct, ...relay])];
}

export async function connectRemote(machine: string, origins: string[], clientId: string): Promise<string> {
  // Only identify the selected server. Never send an account token or follow
  // redirects, and never return the raw network error (it can include the IP).
  for (const candidate of origins.slice(0, 6)) {
    const origin = remoteOrigin(candidate);
    if (!origin) continue;
    try {
      const response = await fetch(new URL("/identity", origin), {
        redirect: "error",
        signal: AbortSignal.timeout(5_000),
        headers: {
          Accept: "application/json",
          "X-Plex-Product": "NAStastic",
          "X-Plex-Client-Identifier": clientId
        }
      });
      if (!response.ok) {
        await response.body?.cancel();
        continue;
      }
      const identity = (await response.json()).MediaContainer;
      if (identity?.machineIdentifier === machine && identity.claimed !== false) return origin;
    } catch {
      // Try the next advertised connection, including Plex Relay if available.
    }
  }
  throw new Error("No secure remote connection could verify this Plex server.");
}
