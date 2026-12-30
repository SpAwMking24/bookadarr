#!/bin/bash
# Run once per minute as a TrueNAS root cron task. No network listener.
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
exec 9>/run/bookadarr-update.lock
flock -n 9 || exit 0
app=ix-bookadarr-bookadarr-1
repo=ghcr.io/spawmking24/bookadarr
request=/tmp/bookadarr-update-request
failed=/run/bookadarr-update-failed
current=$(docker inspect -f '{{.Image}}' "$app")
[[ $(docker inspect -f '{{.Config.Image}}' "$app") == "$repo:main" ]] || exit 1
version() {
  docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.version"}}' "$1"
}
[[ $(version "$current") =~ ^[0-9]+\.[0-9]+\.[0-9]+-dev\.([1-9][0-9]{0,9})\+[a-f0-9]{12}$ ]] || exit 1
installed=${BASH_REMATCH[1]}
watchtower=$(docker image inspect -f '{{.Id}}' nickfedor/watchtower)
# Create missing markers on a fresh container without following symbolic links.
mark() {
  docker exec -u 0 "$app" python -I -c '
import os, stat, sys
fd = os.open(sys.argv[1], os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
s = os.fstat(fd)
if not stat.S_ISREG(s.st_mode) or s.st_uid != 0 or s.st_nlink != 1:
    raise SystemExit(1)
os.utime(fd, None)
' "$1"
}
mark /run/bookadarr-updater
docker exec "$app" test -f "$request" || exit 0
# Carry the same small event history across container replacement. Logging
# is best effort and must never interrupt the update or expose Docker output.
events=()
progress() {
  events+=("$(date +%s) $1")
  docker exec -u 0 "$app" python -I -c '
import os, sys, tempfile
with tempfile.NamedTemporaryFile(dir="/run", delete=False) as f:
    f.write(("\n".join(sys.argv[1:])+"\n").encode("ascii"))
    os.fchmod(f.fileno(), 0o644)
os.replace(f.name, "/run/bookadarr-update-events")
' "${events[@]}" || true
}
finish() {
  progress failed
  if [[ $(docker inspect -f '{{.Image}}' "$app") == "$current" ]]; then
    docker exec -u 0 "$app" rm -f -- "$request"
    mark "$failed"
  fi
}
trap finish EXIT
# Never accept commands, image names, URLs, or container names from the app.
target=$(docker exec "$app" python -I -c '
import os, stat, time
fd = os.open("/tmp/bookadarr-update-request", os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
s = os.fstat(fd)
if not stat.S_ISREG(s.st_mode) or not 0 < s.st_size <= 11 or not 0 <= time.time()-s.st_mtime <= 180:
    raise SystemExit(1)
print(os.read(fd, 11).decode("ascii").strip())
')
[[ $target =~ ^[1-9][0-9]{0,9}$ ]] && (( target > installed )) || exit 1
progress pulling
docker pull "$repo:build-$target"
progress verifying
candidate=$(docker image inspect -f '{{.Id}}' "$repo:build-$target")
[[ $(version "$candidate") =~ ^[0-9]+\.[0-9]+\.[0-9]+-dev\.([0-9]+)\+([a-f0-9]{12})$ ]] || exit 1
number=${BASH_REMATCH[1]}
revision=${BASH_REMATCH[2]}
[[ "$number" == "$target" ]] || exit 1
sha=$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$candidate")
[[ $sha =~ ^[a-f0-9]{40}$ && "$revision" == "${sha:0:12}" ]] || exit 1
[[ $(docker inspect -f '{{.Image}}' "$app") == "$current" ]] || exit 1
docker tag "$current" "$repo:rollback-$installed"
progress rollback_ready
docker tag "$candidate" "$repo:main"
progress restarting
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock "$watchtower" --run-once --no-pull "$app"
[[ $(docker inspect -f '{{.Image}}' "$app") == "$candidate" ]] || exit 1
trap - EXIT
progress checking
for i in {1..60}; do
  if [[ $(docker inspect -f '{{.State.Health.Status}}' "$app") == healthy ]]; then
    progress healthy
    echo "Bookadarr build $target healthy"
    exit 0
  fi
  sleep 5
done
progress timeout
echo "Bookadarr did not become healthy; check the server log." >&2
exit 1
