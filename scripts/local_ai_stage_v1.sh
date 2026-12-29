#!/usr/bin/env bash
# First live-machine build only. No deployment, database writes, or changes to the production working tree.
set -Eeuo pipefail
umask 077
target="${1:?Pass exact reviewed commit SHA}"
[[ "$target" =~ ^[a-f0-9]{40}$ ]]
repo=/srv/zvg-de/repo
compose=/srv/zvg-de/compose.yaml
base=212e54642f5e6a623e3d16aa881bf1d29d7bf6ff
cd /srv/zvg-de
[[ "$(id -u)" = 0 ]]
exec 7>/run/lock/zvg-v112-deploy.lock
flock -n 7 || { echo '[BUSY] Site deploy lock is held'; exit 3; }
[[ "$(git -C "$repo" rev-parse HEAD)" = "$base" ]] || { echo '[STOP] Live repo HEAD changed; review first'; exit 4; }
git -C "$repo" cat-file -e "$target^{commit}"
git -C "$repo" merge-base --is-ancestor "$base" "$target"
# Only the intended local-ai feature series, not an arbitrary current branch.
git -C "$repo" show "$target:lib/local-ai-policy.ts" | grep -q 'zvg-luna.v84.typed-field-bridge.no-valuation'
old=$(docker inspect -f '{{.Id}}' zvgde-web)
oldimg=$(docker inspect -f '{{.Image}}' "$old")
project=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$old")
[[ "$(docker inspect -f '{{.State.Health.Status}}' "$old")" = healthy ]]
[[ -n "$project" ]]
dc=(docker compose -p "$project" -f "$compose")
# Read only the non-secret build metadata. Never print compose environment values.
"${dc[@]}" config --format json | python3 -c '
import json,sys,os
w=json.load(sys.stdin)["services"]["web"]
b=w.get("build") or {}
if not isinstance(b,dict) or os.path.realpath(b.get("context",""))!=os.path.realpath(sys.argv[1]):
    raise SystemExit("[STOP] unexpected compose build context")
if b.get("tags"): raise SystemExit("[STOP] existing build tags need review")
d=b.get("dockerfile","Dockerfile")
if os.path.isabs(d) or ".." in d.split(os.sep): raise SystemExit("[STOP] unusual Dockerfile path")
print("[LIVE_BUILD_CONTEXT]",b["context"],d)
print("[WEB_ENV_KEYS]",",".join(sorted((w.get("environment") or {}).keys())))
' "$repo"
stamp=$(date -u +%Y%m%dT%H%M%SZ)-$$
root=/srv/zvg-de-data/backups/local_ai_stage_$stamp
mkdir -p "$root"
stage="$root/repo"
image="zvgde-web:local-ai-stage-$stamp"
echo "[STAGE_ROOT] $root"
# Keep the existing working tree intact and verify an exact copy of its local tracked and untracked changes.
git -C "$repo" diff --binary HEAD >"$root/local.patch"
git -C "$repo" status --porcelain=v1 -z --untracked-files=all >"$root/status.z"
git -C "$repo" ls-files --others --exclude-standard -z >"$root/untracked.z"
git -C "$repo" diff --cached --binary >"$root/staged.patch"
git -C "$repo" diff --binary >"$root/unstaged.patch"
python3 - "$repo" "$root" <<'PY'
import os,sys,pathlib,hashlib,json
repo=pathlib.Path(sys.argv[1]);root=pathlib.Path(sys.argv[2])
files=[os.fsdecode(p) for p in (root/"untracked.z").read_bytes().split(b"\0") if p]
out={}
for f in files:
    if f not in {".dockerignore","Dockerfile.zvg"} and not f.startswith("app/api/admin/users/manage/"):
        raise SystemExit("[STOP] unexpected local untracked file: "+f)
    p=repo/f
    if not p.is_file() or p.is_symlink() or not p.resolve().is_relative_to(repo.resolve()):
        raise SystemExit("[STOP] unsafe local file: "+f)
    out[f]=hashlib.sha256(p.read_bytes()).hexdigest()
(root/"untracked-hashes.json").write_text(json.dumps(out))
print("[UNTRACKED_FILES_VERIFIED]",len(out))
PY
# Avoid squeezing a live server's disk. Build may still compete for CPU/RAM.
df -h "$root"
dockerroot=$(docker info --format '{{.DockerRootDir}}')
for path in "$root" "$dockerroot"; do
  free=$(df -Pk "$path" | tail -1 | awk '{print $4}')
  [[ "$free" =~ ^[0-9]+$ && "$free" -ge 8388608 ]] || { echo "[STOP] Less than 8 GiB available: $path"; exit 5; }
done
git -C "$repo" worktree add --detach "$stage" "$target"
if [[ -s "$root/local.patch" ]]; then
  git -C "$stage" apply --check "$root/local.patch"
  git -C "$stage" apply "$root/local.patch"
fi
python3 - "$repo" "$root" "$stage" <<'PY'
import sys,pathlib,hashlib,json,shutil
repo,root,stage=map(pathlib.Path,sys.argv[1:])
files=json.loads((root/"untracked-hashes.json").read_text())
for f,h in files.items():
    source=repo/f;dest=stage/f
    if not source.is_file() or source.is_symlink() or hashlib.sha256(source.read_bytes()).hexdigest()!=h or dest.exists():
        raise SystemExit("[STOP] local file changed or collision: "+f)
    dest.parent.mkdir(parents=True,exist_ok=True)
    shutil.copy2(source,dest)
    if hashlib.sha256(dest.read_bytes()).hexdigest()!=h:
        raise SystemExit("[STOP] copy mismatch: "+f)
print("[LOCAL_FILES_COPIED]",len(files))
PY
grep -Eq 'publicationStatus[[:space:]]+PublicationStatus[[:space:]]+@default\(REVIEW\)' "$stage/prisma/schema.prisma"
grep -q 'model ZvgLocalAiJob' "$stage/prisma/schema.prisma"
echo '[LOCAL_SCHEMA_REVIEW_DEFAULT_PRESERVED]'
echo '=== UPDATED LIVE READ-ONLY ELIGIBILITY ==='
docker exec -i -w /app zvgde-web node - <"$stage/scripts/local_ai_preflight.cjs" | tee "$root/preflight.json"
# The only compose override changes the build context and the target tag. The real container and config remain untouched.
python3 - "$stage" "$image" "$root/build-override.json" <<'PY'
import json,sys
stage,image,out=sys.argv[1:]
with open(out,"w") as f:json.dump({"services":{"web":{"build":{"context":stage},"image":image}}},f)
PY
builddc=(docker compose -p "$project" -f "$compose" -f "$root/build-override.json")
"${builddc[@]}" config --format json | python3 -c '
import json,sys,os
w=json.load(sys.stdin)["services"]["web"]
b=w["build"]
assert isinstance(b,dict) and os.path.realpath(b["context"])==os.path.realpath(sys.argv[1]) and w["image"]==sys.argv[2] and not b.get("tags")
print("[STAGED_BUILD_CONTEXT_VERIFIED]",w["image"])
' "$stage" "$image"
echo '=== BUILD STAGING IMAGE (live container is not restarted) ==='
"${builddc[@]}" build web
newimg=$(docker image inspect -f '{{.Id}}' "$image")
[[ "$newimg" != "$oldimg" ]]
echo '=== BUILT IMAGE CHECKS (no network, no production DB) ==='
docker run --rm --network none --user 0:0 --mount "type=bind,src=$stage,dst=/review,readonly" --entrypoint node "$image" --experimental-strip-types --test /review/tests/local-ai-policy.test.mjs
docker run --rm --network none --entrypoint sh -w /app "$image" -ec 'test -s .next/server/app-paths-manifest.json && grep -qF "/api/local-ai/route" .next/server/app-paths-manifest.json && node -e '\''const m=require("@prisma/client").Prisma.dmmf.datamodel.models;if(!m.some(x=>x.name==="ZvgLocalAiJob")||m.find(x=>x.name==="Property").fields.find(f=>f.name==="publicationStatus").default!=="REVIEW")process.exit(2)'\'''
# Compare production repo and container with the original snapshot; do not overwrite if another process changed them.
git -C "$repo" diff --binary HEAD | cmp - "$root/local.patch"
git -C "$repo" diff --cached --binary | cmp - "$root/staged.patch"
git -C "$repo" diff --binary | cmp - "$root/unstaged.patch"
git -C "$repo" status --porcelain=v1 -z --untracked-files=all | cmp - "$root/status.z"
python3 - "$repo" "$root" <<'PY'
import sys,pathlib,hashlib,json
repo,root=map(pathlib.Path,sys.argv[1:])
for f,h in json.loads((root/"untracked-hashes.json").read_text()).items():
    assert hashlib.sha256((repo/f).read_bytes()).hexdigest()==h
PY
[[ "$(git -C "$repo" rev-parse HEAD)" = "$base" ]]
[[ "$(docker inspect -f '{{.Id}}' zvgde-web)" = "$old" ]]
[[ "$(docker inspect -f '{{.State.Health.Status}}' zvgde-web)" = healthy ]]
curl -fsS --max-time 25 http://127.0.0.1:3108/de -o /dev/null
python3 - "$root" "$stage" "$target" "$image" "$newimg" "$old" "$oldimg" "$project" <<'PY'
import sys,json,pathlib
root,stage,target,image,newimg,old,oldimg,project=sys.argv[1:]
(pathlib.Path(root)/"stage-receipt.json").write_text(json.dumps(dict(stage=stage,target=target,image=image,imageId=newimg,liveContainer=old,liveImageId=oldimg,composeProject=project),indent=2))
PY
echo "[LOCAL_AI_STAGE_BUILD_OK] $target"
echo "[STAGE_RECEIPT] $root/stage-receipt.json"
echo "[STAGE_IMAGE] $image"
echo "[PRODUCTION_UNCHANGED] $old"
