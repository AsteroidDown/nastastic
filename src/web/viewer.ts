import type { PlexAuth, PlexUser } from "./plex-auth.js";
import { PlexAccessDenied, type PlexLibrary } from "./plex-library.js";
import { combineResults } from "./search.js";
import type { EpisodeDates, Media } from "./types.js";

export type PlexSettings = { auth: PlexAuth; library: PlexLibrary; origin: string };

export function webOrigin(value: string) {
  const url = new URL(value);
  if (url.pathname !== "/" || url.search || url.hash || url.username || url.password ||
      (url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)))) {
    throw new Error("WEB_ORIGIN must be an HTTPS origin or local HTTP loopback address.");
  }
  return url.origin;
}

function snapshot(items: Media[]) {
  const artwork = new Set<string>();
  for (const item of items) {
    if (item.poster) artwork.add(item.poster);
    if (item.backdrop) artwork.add(item.backdrop);
  }
  return {
    items, artwork, dates: undefined as Promise<EpisodeDates> | undefined,
    byId: new Map(items.map(item => [item.id, item])),
    expires: Date.now() + 60_000
  };
}

// No access tokens, library items or artwork permissions are shared across sessions.
export class Viewer {
  private checked = Date.now();
  private verification?: Promise<void>;
  private cached?: ReturnType<typeof snapshot>;
  private refreshing?: Promise<ReturnType<typeof snapshot>>;

  constructor(
    private readonly plex: PlexSettings,
    private readonly clientId: string,
    private readonly token: string,
    private user: PlexUser
  ) {}

  get name() { return this.user.name; }
  get id() { return this.user.id; }

  async verify(force: boolean) {
    if (this.verification) return this.verification;
    if (!force && Date.now() - this.checked < 30_000) return;
    this.verification = this.revalidate().finally(() => { this.verification = undefined; });
    return this.verification;
  }

  private async revalidate() {
    const next = await this.plex.auth.verify(this.clientId, this.token);
    if (!next || next.id !== this.id) throw new PlexAccessDenied();
    if (next.serverToken !== this.user.serverToken) this.cached = undefined;
    this.user = next;
    this.checked = Date.now();
  }

  async library() {
    if (this.cached && this.cached.expires > Date.now()) return this.cached;
    if (this.refreshing) return this.refreshing;
    this.refreshing = this.plex.library.list(this.clientId, this.user.serverToken)
      .then(items => this.cached = snapshot(items))
      .finally(() => { this.refreshing = undefined; });
    return this.refreshing;
  }

  async episodeDates() {
    const library = await this.library();
    if (!this.plex.library.episodeDates) throw new Error("Episode dates unavailable");
    return library.dates ??= this.plex.library.episodeDates(this.clientId, this.user.serverToken)
      .catch(error => { library.dates = undefined; throw error; });
  }

  async episodes(id: string) {
    const key = (await this.library()).byId.get(id)?.plexKey;
    if (!key) return [];
    if (!this.plex.library.episodes) throw new Error("Episode inventory unavailable");
    return this.plex.library.episodes(this.clientId, this.user.serverToken, key);
  }

  async artwork(path: string) {
    if (!(await this.library()).artwork.has(path)) return;
    return this.plex.library.artwork(this.clientId, this.user.serverToken, path);
  }

  async search(query: string, external: Promise<Media[]>) {
    const [library, response] = await Promise.all([
      this.library(), external.then(items => ({ items }), error => ({ items: [] as Media[], error }))
    ]);
    const { ready, other } = combineResults(library.items, query, response.items);
    if ("error" in response && !ready.length) throw response.error;
    return [...ready, ...other];
  }
}
