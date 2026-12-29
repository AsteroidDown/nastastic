import "dotenv/config";
import { createStorage } from "./storage.js";
import { discordAlerts } from "./discord.js";
import { existsSync } from "node:fs";
import { createDemoCatalog } from "./demo.js";
import { localSetup, remoteTarget } from "./discovery.js";
import { createLiveCatalog } from "./live.js";
import { createPlexAuth } from "./plex-auth.js";
import { createPlexLibrary } from "./plex-library.js";
import { createWebServer } from "./server.js";

const setup = process.argv.includes("--discover");
const mode = setup ? "setup" : process.env.WEB_MODE || "demo";
const host = setup ? "127.0.0.1" : process.env.WEB_HOST || "127.0.0.1";
const port = Number(process.env.WEB_PORT || "3000");
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid WEB_PORT.");

function start() {
  if (setup) {
    if (existsSync(".env") || process.env.PLEX_MACHINE_IDENTIFIER) {
      throw new Error("Existing configuration detected. Set PLEX_URL=auto to use remote discovery.");
    }
    return createWebServer({ mode: "plex", ...localSetup(port) });
  }
  if (mode === "demo") return createWebServer({ mode, catalog: createDemoCatalog() });
  if (mode !== "plex" && mode !== "live") throw new Error("WEB_MODE must be demo, plex or live.");
  const machine = process.env.PLEX_MACHINE_IDENTIFIER?.trim();
  const url = process.env.PLEX_URL;
  const origin = process.env.WEB_ORIGIN;
  if (!machine || !url || !origin) {
    throw new Error("Plex access requires PLEX_MACHINE_IDENTIFIER, PLEX_URL and WEB_ORIGIN.");
  }
  const plex = url === "auto" ? remoteTarget(origin, machine)
    : { origin, auth: createPlexAuth(machine), library: createPlexLibrary(url, machine) };
  const storage = createStorage(".data", machine);
  return mode === "plex"
    ? createWebServer({ mode, storage, ...plex })
    : createWebServer({ mode, storage, ...plex, catalog: createLiveCatalog(), discordDir: process.env.REQUEST_ALERT_DIR, notify: discordAlerts(process.env.REQUEST_ALERT_DIR) });
}

start().listen(port, host, () => {
  console.log(`NAStastic (${mode}) listening at http://${host}:${port}`);
});
