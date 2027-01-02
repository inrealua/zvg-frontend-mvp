#!/usr/bin/env bash
# Package the real 10-object pilot for the separate Windows Ollama PC. No deployment.
set -Eeuo pipefail
umask 077
target="${1:?Pass exact reviewed commit}"
[[ "$target" =~ ^[a-f0-9]{40}$ ]]
repo=/srv/zvg-de/repo
git -C "$repo" cat-file -e "$target^{commit}"
[[ "$(docker inspect -f '{{.State.Health.Status}}' zvgde-web)" = healthy ]]
root=$(mktemp -d /srv/zvg-de-data/backups/local_ai_pilot10_XXXXXXXX)
bundle="$root/bundle"
mkdir "$bundle"
for f in worker.py pilot.py Run-Pilot.ps1 requirements.txt PILOT-README.md; do
 git -C "$repo" show "$target:scripts/local-ai-worker/$f" >"$bundle/$f"
 test -s "$bundle/$f"
done
git -C "$repo" show "$target:scripts/local_ai_export_pilot.cjs" >"$root/export.cjs"
docker exec -i -w /app zvgde-web node - <"$root/export.cjs" >"$bundle/pilot-manifest.json"
archive="$root/ZVG-DE_Local_AI_Pilot10.zip"
python3 - "$bundle" "$archive" <<'PY'
import sys,pathlib,json,zipfile,collections
src=pathlib.Path(sys.argv[1]);out=pathlib.Path(sys.argv[2])
m=json.loads((src/"pilot-manifest.json").read_text())
assert m["schema"]=="zvg-local-ai-pilot-10.v1"
tasks=m["tasks"]
assert len(tasks)==10 and len({t["propertyId"] for t in tasks})==10
assert collections.Counter(t["region"] for t in tasks)=={"ni":5,"by":5}
for region in ("ni","by"):
 assert collections.Counter(t["cohort"] for t in tasks if t["region"]==region)=={"bridge":3,"none":2}
with zipfile.ZipFile(out,"x",compression=zipfile.ZIP_DEFLATED) as z:
 for p in sorted(src.iterdir()):z.write(p,p.name)
with zipfile.ZipFile(out) as z:
 assert z.testzip() is None
print("[PILOT_SAMPLE]",json.dumps({"objects":len(tasks),"documents":sum(len(t["documents"]) for t in tasks),"photos":sum(len(t["photos"]) for t in tasks)}))
print("[PILOT_ARCHIVE]",out)
PY
echo '[PRODUCTION_NOT_CHANGED]'
