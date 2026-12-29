# NAStastic on TrueNAS 25.10

This optional Compose template builds the website from a local checkout and runs a Cloudflare Tunnel alongside it. The app publishes no host ports. Keep the TrueNAS management interface, Sonarr and Radarr private.

1. Create directories under a private dataset such as `/mnt/POOL/nastastic`. Put the website source and Dockerfile in `source`, excluding `.env`, `.data`, `.git`, `dist` and `node_modules`. Give the app user (UID 1000 in the current Dockerfile) read/write access to `data`. Copy saved requests there from the old `.data` if desired.
2. Keep secrets outside the build context and shared folders. In `private/website.env` use the website settings including the Plex machine identifier and reachable service URLs. Start with WEB_MODE=plex. Switch to WEB_MODE=live after checking library access and both services. The Compose environment overrides the local web host, port and origin. Restrict the private files to the deployment administrator and the Compose service.
3. Create a remotely managed Cloudflare Tunnel for a domain you control. Save only `TUNNEL_TOKEN=your-token` in `private/tunnel.env`. Keep this token private. Configure a published application for the requests hostname targeting `http://nastastic:3000`. Disable caching for this hostname, including artwork and API responses.
4. In `truenas.yaml` replace every /mnt/POOL with the actual pool path and set WEB_ORIGIN to the exact HTTPS origin of the published hostname, without a path. In Apps choose Install via YAML and paste the adjusted Compose file. Review the build and tunnel logs. Rebuild after updating source.
5. From outside the LAN verify the sign-in page and check that /api/browse returns 401 before login. Test an allowed Plex account and a Plex account without server access. In live mode, authorized users can start real downloads. Saved requests require explicit confirmation. Keep the data mount private. It holds encrypted logins and persistent submitted request history.

[TrueNAS custom apps](https://www.truenas.com/docs/scale/25.10/scaleuireference/apps/installcustomappscreens/) · [Cloudflare Tunnel](https://developers.cloudflare.com/tunnel/get-started/)
