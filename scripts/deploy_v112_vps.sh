#!/usr/bin/env bash
# ZVG-DE Contabo production site only. No DB migration, no Windows worker update.
set -Eeuo pipefail
umask 077
target="${1:?Pass exact reviewed commit SHA}"
[[ "$target" =~ ^[0-9a-f]{40}$ ]]
repo=/srv/zvg-de/repo
cd /srv/zvg-de
[[ "$(id -u)" = 0 ]]
exec 7>/run/lock/zvg-v112-deploy.lock
flock -n 7 || { echo '[BUSY] Another deployment is running'; exit 3; }
stamp=$(date -u +%Y%m%dT%H%M%SZ)
bak=/srv/zvg-de-data/backups/v112_site_$stamp
mkdir -p "$bak/public"
old=$(docker inspect -f '{{.Id}}' zvgde-web)
oldimg=$(docker inspect -f '{{.Image}}' "$old")
image=$(docker inspect -f '{{.Config.Image}}' "$old")
project=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$old")
[[ "$(docker inspect -f '{{.State.Running}}' "$old")" = true ]]
[[ "$(docker inspect -f '{{.State.Health.Status}}' "$old")" = healthy ]]
[[ "$(docker inspect -f '{{len .Mounts}}' "$old")" = 0 ]]
[[ -n "$project" && -n "$image" && "$image" != *@* ]]
dc=(docker compose -p "$project" -f /srv/zvg-de/compose.yaml)
"${dc[@]}" config --services | grep -qx web
rb="zvgde-web:rollback-v112-$stamp"
phase=precheck
switch=0
health(){
  local i state
  for i in $(seq 1 36); do
    state=$(docker inspect -f '{{.State.Health.Status}}' zvgde-web 2>/dev/null || true)
    if [[ "$state" = healthy ]] && curl -fsS --max-time 10 http://127.0.0.1:3108/de -o /dev/null; then return 0; fi
    sleep 5
  done
  return 1
}
check_admin_redirect(){
  local headers="$1" code
  code=$(curl -sS --max-time 15 -D "$headers" -o /dev/null -w '%{http_code}' http://127.0.0.1:3108/admin/regions-monitor) || return 1
  echo "[ADMIN_REDIRECT] HTTP $code"
  grep -i '^location:' "$headers" || true
  # The VPS auth proxy uses /login; the application also supports /admin/login.
  # Require an actual redirect to a trusted login URL, never a 200 or an external host.
  if ! [[ "$code" =~ ^30[2378]$ ]] || ! grep -Eiq '^location:[[:space:]]+(https://zvg-de\.com|http://127\.0\.0\.1:3108)?/(admin/)?login(\?[^[:cntrl:]]*)?[[:space:]]*$' "$headers"; then
    echo '[ADMIN_AUTH_CHECK_FAILED]' >&2
    return 1
  fi
}
restore_media(){
  docker cp -a "$bak/public/." zvgde-web:/app/public/ || return 1
  docker cp "$bak/public.sha256" zvgde-web:/tmp/v112-public.sha256 || return 1
  docker start zvgde-web >/dev/null || return 1
  docker exec -u 0 zvgde-web sh -ec 'cd /app/public; sha256sum -c /tmp/v112-public.sha256' >"$bak/media-check.log" || return 1
  echo "[MEDIA_VERIFIED] $(wc -l < "$bak/media-check.log") files"
}
failure(){
  rc=$?
  trap - ERR
  echo "[DEPLOY_FAILED] phase=$phase rc=$rc backup=$bak"
  if [[ "$switch" != 1 ]]; then echo '[OLD_CONTAINER_UNCHANGED]'; exit "$rc"; fi
  echo '[ROLLBACK_STARTED]'
  if (docker image tag "$rb" "$image" && "${dc[@]}" up --no-start --no-deps --no-build --force-recreate web && restore_media && health); then
    echo '[ROLLBACK_OK]'
  else
    echo "[ROLLBACK_NEEDS_ATTENTION] $rb $bak"
  fi
  exit "$rc"
}
trap failure ERR
echo '=== VERIFY CURRENT ADMIN REDIRECT ==='
check_admin_redirect "$bak/old-anon-monitor.headers"
echo '=== VERIFY OLD IMAGE ==='
docker inspect "$old" >"$bak/old-container.json"
docker image tag "$oldimg" "$rb"
# Prove the tagged rollback image can actually create a container before any cutover.
docker run --rm --network none --entrypoint node "$rb" --version
echo "[ROLLBACK_IMAGE_OK] $rb"
echo '=== UPDATE REPO WITHOUT DISCARDING LOCAL PATCHES ==='
git -C "$repo" cat-file -e "$target^{commit}"
git -C "$repo" diff --binary >"$bak/local-unstaged.patch"
git -C "$repo" diff --cached --binary >"$bak/local-staged.patch"
git -C "$repo" status --short >"$bak/local-status.txt"
git -C "$repo" merge --ff-only "$target"
[[ "$(git -C "$repo" rev-parse HEAD)" = "$target" ]]
phase=build
echo '=== BUILD (OLD WEBSITE CONTINUES RUNNING) ==='
"${dc[@]}" build web
newimg=$(docker image inspect -f '{{.Id}}' "$image")
[[ "$newimg" != "$oldimg" ]]
docker run --rm --network none -w /app --entrypoint node "$image" --experimental-strip-types --test tests/investment-score-v112.test.mjs
docker run --rm --network none -w /app --entrypoint sh "$image" -ec 'test -s .next/server/app-paths-manifest.json && grep -q "admin/regions-monitor" .next/server/app-paths-manifest.json'
echo '[BUILD_AND_TESTS_OK]'
phase=backup
echo '=== LOCK IMPORTERS AND BACK UP MEDIA ==='
exec 8>/srv/zvg-de-data/sitefirst_v4_release.lock
flock -w 180 8
exec 9>/srv/zvg-de-data/releases/regions_monitor_v111/publish.lock
flock -w 60 9
[[ "$(docker inspect -f '{{.Id}}' zvgde-web)" = "$old" ]]
docker cp -a "$old:/app/public/." "$bak/public/"
(cd "$bak/public"; find . -type f -print0 | sort -z | xargs -0 -r sha256sum) >"$bak/public.sha256"
test -s "$bak/public.sha256"
for dir in zvg-docs zvg-media zvg-official-media; do test -d "$bak/public/$dir"; done
echo "[MEDIA_BACKUP_OK] $(wc -l < "$bak/public.sha256") files"
phase=switch
switch=1
echo '=== RECREATE WEB ONLY ==='
"${dc[@]}" up --no-start --no-deps --no-build --force-recreate web
[[ "$(docker inspect -f '{{.Image}}' zvgde-web)" = "$newimg" ]]
restore_media
phase=verify-health
health
echo '[HEALTH_OK]'
phase=verify-public
for lang in de en ru; do
  code=$(curl -sS --max-time 30 -o /dev/null -w '%{http_code}' "http://127.0.0.1:3108/$lang")
  echo "[PUBLIC_ROUTE] /$lang HTTP $code"
  [[ "$code" = 200 ]]
done
phase=verify-admin
check_admin_redirect "$bak/anon-monitor.headers"
echo '[ADMIN_AUTH_OK]'
phase=verify-card
found=0
for id in cmxce0xjl0007vu0ylwunoai0 cmxaglnxn0029pc0zh92ue0jj; do
  if curl -fsS --max-time 30 "http://127.0.0.1:3108/properties/$id" -o "$bak/card.html" && grep -qF 'V112.2' "$bak/card.html"; then
    echo "[CARD_V112_OK] $id"; found=1; break
  fi
done
# Specific objects may be archived/unpublished; no false claim of card verification.
if [[ "$found" = 0 ]]; then echo '[CARD_NEEDS_MANUAL_CHECK]'; fi
switch=0
trap - ERR
echo "[V112_SITE_DEPLOYED] $target"
echo "[BACKUP] $bak"
echo "[ROLLBACK_IMAGE] $rb"
