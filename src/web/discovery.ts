import { writeFile } from "node:fs/promises";
import { createPlexAuth, ownedServers, plexPins, type PlexUser } from "./plex-auth.js";
import { createPlexLibrary, PlexAccessDenied, type PlexLibrary } from "./plex-library.js";
import { connectRemote } from "./remote.js";
import { Viewer, type PlexSettings } from "./viewer.js";

export type Target = Omit<PlexSettings, "library"> & {
  library: PlexLibrary | ((user: PlexUser, clientId: string) => Promise<PlexLibrary>);
};
export type Setup = {
  origin: string;
  auth: typeof plexPins;
  owned: typeof ownedServers;
  target: (id: string) => Target;
  save: (id: string) => Promise<void>;
};

export class ConnectionIssue extends Error {}

export function remoteTarget(origin: string, machine: string): Target {
  return {
    origin, auth: createPlexAuth(machine),
    async library(user, clientId) {
      if (!user.origins?.length) {
        throw new ConnectionIssue("Plex did not advertise a secure remote connection. Check Remote Access on your Plex server.");
      }
      const url = await connectRemote(machine, user.origins, clientId).catch(() => {
        throw new ConnectionIssue("Plex found the server but could not reach it securely. Check Remote Access and try again.");
      });
      return createPlexLibrary(url, machine);
    }
  };
}

export async function openViewer(target: Target, clientId: string, token: string, ownerOnly = false) {
  const user = await target.auth.verify(clientId, token);
  if (!user || (ownerOnly && !user.owned)) throw new PlexAccessDenied();
  const library = typeof target.library === "function" ? await target.library(user, clientId) : target.library;
  const viewer = new Viewer({ ...target, library }, clientId, token, user);
  await viewer.library();
  return viewer;
}

// Only the explicit local setup command may create a configuration. Never persist credentials.
export function localSetup(port: number, file = ".env"): Setup {
  const origin = `http://127.0.0.1:${port}`;
  return {
    origin, auth: plexPins, owned: ownedServers,
    target: id => remoteTarget(origin, id),
    async save(id) {
      if (!/^[\w-]{1,128}$/.test(id)) throw new Error("Invalid server ID.");
      const settings = [
        "WEB_MODE=plex", "WEB_HOST=127.0.0.1", `WEB_PORT=${port}`, `WEB_ORIGIN=${origin}`,
        "PLEX_URL=auto", `PLEX_MACHINE_IDENTIFIER=${id}`, ""
      ];
      await writeFile(file, settings.join("\n"), { mode: 0o600, flag: "wx" }).catch(() => {
        throw new ConnectionIssue("Could not create the local .env file. Check for an existing configuration.");
      });
    }
  };
}
