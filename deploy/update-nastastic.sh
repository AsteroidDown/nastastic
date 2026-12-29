#!/bin/sh
# TrueNAS 25.10. Run from a root-owned directory outside all SMB shares.
set -eu
image=ghcr.io/asteroiddown/nastastic:stable
exec 9>/run/lock/nastastic-image.lock
flock -n 9 || exit 0
running=$(docker ps -q --filter label=com.docker.compose.project=ix-nastastic --filter label=com.docker.compose.service=nastastic)
[ -n "$running" ] || { echo "NAStastic is stopped or unavailable. Skipping."; exit 0; }
# Never override an intentional rollback or a local build.
[ "$(docker inspect -f '{{.Config.Image}}' "$running")" = "$image" ] || exit 0
current=$(docker inspect -f '{{.Image}}' "$running")
docker pull -q "$image" >/dev/null
next=$(docker image inspect -f '{{.Id}}' "$image")
[ "$current" != "$next" ] || exit 0
echo "Updating NAStastic from $current to $next"
midclt call -job app.redeploy nastastic >/dev/null
