# Website updates and private request alerts

## Publish from GitHub Desktop

Add the existing website folder to GitHub Desktop. Check the changes before the first commit. Exclude secrets, private configuration, saved requests and editor settings. Commit to main, then publish as the private repository AsteroidDown/nastastic. Leave the bot repository alone. Require two-factor authentication and protect main against unreviewed pushes.

GitHub Actions tests pull requests. A push to main also builds a Linux amd64 image, tests its demo session endpoint and publishes stable and commit-specific tags to GitHub Container Registry. Verify the workflow and package visibility before changing TrueNAS. No NAS credentials belong in GitHub.

## Connect TrueNAS 25.10 once

1. Verify the NAS uses amd64 with `uname -m` (x86_64). Create a classic GitHub token limited to read:packages for an account with package read access. On the NAS use `sudo docker login ghcr.io -u AsteroidDown` and paste the token at the private password prompt. Keep the credentials private. Verify `sudo docker pull ghcr.io/asteroiddown/nastastic:stable` succeeds.
2. Back up the current TrueNAS Custom App YAML. In Apps → nastastic → Edit replace only the website service's build block with the following at the same indentation as restart.

   ```yaml
   image: ghcr.io/asteroiddown/nastastic:stable
   pull_policy: never
   ```

   Keep the existing environment file, data volume, Caddy and cloudflared unchanged. The image must already be present. Save, check the app logs and test Plex login. Verify the signed-out /api/browse and /api/requests endpoints return 401. Container restarts clear in-memory sessions and submitted job history. They can interrupt active searches. Local saved requests on the mounted volume persist.
3. For optional scheduled updates, review update-nastastic.sh, then copy it to a root-owned directory on a persistent dataset outside SMB shares. Ensure only root can modify the file or its parent directories. Run it once as root and confirm the Docker Compose project and service labels match your install. Schedule it with TrueNAS Cron Jobs as root during a quiet window. Example command if installed under /mnt/reds/admin-only is `/bin/sh /mnt/reds/admin-only/update-nastastic.sh`. It downloads the stable image and calls the TrueNAS redeploy job only when the running image differs. Do not run scripts as root from the SMB source share.
4. To roll back, disable the scheduled job, pull the image tagged with a previous successful full commit SHA, replace stable in the YAML with that SHA, and save. Re-enable updates only after restoring stable.

## Discord

Create a private text channel called requests. Deny View Channel for @everyone and allow only the intended administrators. Server administrators can still see private channels. Set personal channel notifications to All Messages. Create a webhook under Edit Channel → Integrations → Webhooks. Treat its URL as a password.

Add DISCORD_REQUEST_WEBHOOK_URL to the NAS private website.env using a private editor. Use the full https://discord.com/api/webhooks/... URL. Recreate the website service so it loads the new setting. Leave the variable unset to disable notifications. The server makes one best-effort delivery attempt per newly accepted live request, including the Plex display name, title, selected episodes and website link. No draft, simulated request or duplicate of a running job generates an alert. A webhook failure does not cancel the media search. Confirm the behavior with your next intended live request.
