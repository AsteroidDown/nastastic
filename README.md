# NAStastic

A standalone Plex library browser and request site. React and Locus UI provide the interface. Node serves the app, checks Plex access and submits requests to Radarr and Sonarr. This repository has its own media clients and season planner. It needs neither the Discord bot nor a Discord token.

## Preview

Use Node 24 (or Node 22.12+) and run the following from the repository root.

```sh
npm ci
npm run dev
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000). With no configuration the local demo shows sample titles, loads public artwork from TMDB, and simulates requests in a browser-specific session. It does not access Plex or the download services. Demo mode has no sign-in and should stay local.

Run `npm test` for the automated tests. For a production build use `npm run build` followed by `npm start`.

## Discover your server remotely

For first-time setup on your Mac, with no existing `.env`, run `npm run setup:plex` after `npm ci`. Open [the local setup page](http://127.0.0.1:3000) and sign in with the server owner's Plex account. This command binds only to IPv4 loopback. With one owned server the app connects automatically. With multiple servers, choose one.

NAStastic checks the server identity over an advertised secure Plex connection and loads your shared libraries before creating a private `.env` with the selected machine identifier and local browsing settings. It never writes account tokens, server tokens or credentials to this file. No download services run during setup. Use `npm start` on subsequent runs.

For an existing configuration, keep your server ID and set `PLEX_URL=auto` to discover a remote connection at sign-in. Only secure Plex Direct or supported relay addresses are tried. Custom domains and LAN addresses can be configured explicitly instead. If the remote address changes mid-session, sign out and back in.

## Connect your server manually

1. Copy `.env.example` to `.env` and set `WEB_MODE=plex` for sign-in, browsing, playback, title search and saved drafts. Keep this file private.
2. Set `PLEX_URL` to the base URL of Plex Media Server as reachable from the website process, such as `http://127.0.0.1:32400` on the same host. Use HTTPS across untrusted networks. Do not include an access token. Open the server's `/identity` endpoint and copy the exact `machineIdentifier` to `PLEX_MACHINE_IDENTIFIER`. This is the server ID, not the server name.
3. Set `WEB_ORIGIN` to the exact address people enter in their browser, including any nonstandard port. Use `http://127.0.0.1:3000` for local testing or an HTTPS origin such as `https://requests.example.org` behind a reverse proxy. Serve at the domain root. The site sends Plex users back to this origin after sign-in.
4. For requests, switch to `WEB_MODE=live` and configure the Radarr and Sonarr URLs, API keys, root folders and quality profiles. The values can match your bot settings. In Docker, use addresses reachable from the container, where loopback points to the container itself.
5. Restart the website. Sign in with an account that has access, then test an account without access in a private window. Confirming a request in live mode can add monitored titles and start real downloads.

For Docker Compose, configure `.env` first, then run `docker compose up -d --build`. The included service publishes its port only on host loopback. The reverse proxy must reach that port. For a native deployment `WEB_HOST` and `WEB_PORT` control the listener.

## Access and library behavior

- Both Plex-only and live modes use [Plex sign-in](https://forums.plex.tv/t/authenticating-with-plex/609370/) exclusively. NAStastic checks that the account has a server resource matching the configured ID. It verifies the server's identity and uses that user's server token to read shared libraries. Neither a shared password nor an owner token is needed. The server token stays in memory. The account token is encrypted on disk with a random key held in the browser’s HttpOnly cookie.
- Server access is checked at sign-in, on session reload, before submitting requests and at most 30 seconds apart during active reads. Sessions last up to 30 days per browser. Sign out from the account menu to invalidate the session. After a restart the server verifies access with Plex before restoring your session.
- The library refreshes roughly every minute while browsing. It lists the movies and shows Plex makes visible to that account. Episode and season counts refer to what Plex reports, and do not establish season completeness. **Watch on Plex** opens the title in Plex Web.
- Each account sees its own requests from the latest 100 website jobs. Status describes the initial search, not ongoing download progress. The server runs up to three simultaneous searches and avoids concurrent requests for the same title. The Discord bot has a separate queue, so avoid requesting the same title through both at once.
- For a season, the planner skips existing and queued episodes and compares approved complete episode sets with eligible season packs. Rejected packs need manual review in Sonarr. Existing series retain their quality profile. The website restricts requests to aired episodes missing from the viewer’s Plex library.

## Search and requests

Start typing to see **On Plex** matches from your current library immediately. **More titles** fills in as TV and movie results arrive. Filter by type or use `tvdb:340234` to look up a specific show. The site merges matches by media type and provider ID, keeping the Plex playback link. Plex titles without those IDs stay playable and may appear separately from a catalog match.

- In `WEB_MODE=plex`, after a short pause the website sends the search text to Sonarr’s public Skyhook index for [TheTVDB](https://thetvdb.com/) series and Radarr’s public index for [TMDB](https://www.themoviedb.org/) movies. An exact TVDB lookup only contacts Skyhook. These requests contain no Plex token or library listing. No separate metadata API keys are required. The public services can change or become unavailable. Successful lookups are cached in memory for ten minutes.
- Open a title for a dedicated detail page. TV pages compare Sonarr’s public TheTVDB episode guide with the signed-in user’s Plex episode inventory. **On Plex** opens that episode in Plex. Select a season checkbox for all missing aired episodes or expand seasons and pick individual episodes. Check the counts in the bottom sheet and choose **Confirm request**. Specials are excluded. Episodes without confirmed air dates cannot be requested.
- In Plex mode **Confirm request** saves the selection locally under **Requests**. Each account can keep up to 100 private drafts under **Requests**. Older full-series drafts must be reviewed by season. In live mode Sonarr checks the selected episodes against its own files, air times and queue before searching. These scoped searches leave existing series monitoring unchanged.
- Drafts persist in the website’s `.data/` directory or the Compose `drafts` volume. Preserve this storage when moving the site. It contains title metadata and selections. Drafts exclude Plex tokens and playback URLs.
- In `WEB_MODE=live`, the website uses your configured Sonarr and Radarr for discovery and request validation. Open a draft in **Requests**, review the selection and confirm to send it. Switching modes never submits drafts automatically.

[Website updates and Discord notifications](deploy/updates.md)

## Live request history

In live mode, Requests and movie details refresh about every three seconds. For direct progress, speed and ETA, configure the [qBittorrent Web UI API](https://github.com/qbittorrent/qBittorrent/wiki/WebUI-API-%28qBittorrent-5.0%29) in the website's private environment file.

- Set `QBITTORRENT_URL` to the Web UI base URL reachable by the website container. Include any reverse proxy prefix and omit `/api/v2`.
- Set `QBITTORRENT_USERNAME` and `QBITTORRENT_PASSWORD` to the Web UI credentials. Leave both empty only if this connection already has trusted access. Keep the Web UI private and use HTTPS when available.
- Recreate the website container after changing the environment. No additional browser configuration is needed.

The server uses Radarr and Sonarr queue entries to identify matching torrent hashes. New downloads can take one queue refresh to appear. Once matched, the server reads qBittorrent directly until import. When qBittorrent is unconfigured, unreachable or missing a match, the page falls back to queue data without speed. Check the website logs for connection or login errors. Radarr and Sonarr still report import issues, and Plex confirms availability.

Progress reflects the bytes in remaining downloads for the selected movie or episodes. Season packs count once. The ETA uses the longest remaining estimate and is unavailable if any pending download lacks an estimate. Episode counts show what is already available on Plex. Short stages such as importing may pass between refreshes. Import errors show a summary without private paths or release names.

Keep the writable `.data` volume private and mounted across upgrades. It holds encrypted login records and request history grouped by Plex server. Signed-in members can see submitted website requests including the requester's Plex display name, selection, dates and status. Drafts remain private. New Discord requests appear in All requests with the Discord display name and source. My requests uses Plex account IDs only. No older Discord messages are imported. Use the same private, writable REQUEST_ALERT_DIR mount on both apps. The website reads bot events during authenticated shared history refreshes and removes them after saving. This never triggers a second search or a private Discord alert.

Requests opens on active items across all members, falling back to the full list if none are active. My requests applies the same default to your account. Completion is recorded when a viewer's Plex inventory first confirms the movie or every requested episode during a history refresh. The completion time is the observation time. A restart during a search marks it interrupted without automatically submitting it again.
