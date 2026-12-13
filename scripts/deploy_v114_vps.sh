#!/usr/bin/env bash
# Deploy map-link change and correct exactly the visually checked Herzogswalde record.
set -Eeuo pipefail
umask 077
target="${1:?Pass exact reviewed commit}"
[[ "$target" =~ ^[a-f0-9]{40}$ ]]
repo=/srv/zvg-de/repo
cd "$repo"
[[ "$(id -u)" = 0 ]]
exec 6>/run/lock/zvg-v114-deploy.lock
flock -n 6 || { echo '[BUSY] V114 deployment already running'; exit 3; }
stamp=$(date -u +%Y%m%dT%H%M%SZ)
bak=/srv/zvg-de-data/backups/v114_geo_$stamp
mkdir -p "$bak"
card=http://127.0.0.1:3108/properties/cmx8w0uqq0094pc3rev7ae0ib
# Reuse tested V112 deploy with health, auth, media checks and rollback.
if [[ "$(git rev-parse HEAD)" = "$target" ]] && curl -fsS --max-time 25 "$card" -o "$bak/precheck.html" && grep -q 'Hauptstra%C3%9Fe%2030' "$bak/precheck.html" && ! grep -q 'query=51.052%2C13.5366' "$bak/precheck.html"; then
  echo '[V114_SITE_ALREADY_UPDATED]'
else
  git show "$target:scripts/deploy_v112_vps.sh" | bash -s -- "$target"
fi
# Serialise with the existing site import and monitor publishing locks.
exec 8>/srv/zvg-de-data/sitefirst_v4_release.lock
flock -w 180 8
exec 9>/srv/zvg-de-data/releases/regions_monitor_v111/publish.lock
flock -w 60 9
[[ "$(docker inspect -f '{{.State.Health.Status}}' zvgde-web)" = healthy ]]
cat > "$bak/repair.cjs" <<'NODE'
const { PrismaClient }=require('@prisma/client');
const crypto=require('node:crypto');
const p=new PrismaClient();
const id='cmx8w0uqq0094pc3rev7ae0ib';
const select={id:true,canonicalId:true,city:true,postalCode:true,state:true,address:true,court:true,aktenzeichen:true,primarySourceUrl:true,latitude:true,longitude:true,enrichmentJson:true,publicationStatus:true};
const wanted={latitude:51.0125465,longitude:13.4923164};
const hash=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
const close=(a,b)=>typeof a==='number'&&Math.abs(a-b)<0.0000001;
function verify(row){
 if(!row||row.id!==id||row.address!=='Hauptstraße 30, 01723 Herzogswalde'||row.city!=='Herzogswalde'||row.postalCode!=='01723'||row.state!=='Sachsen'||row.court!=='Amtsgericht Dresden'||String(row.aktenzeichen).replace(/\s+/g,'')!=='0520K0133/2024'||row.publicationStatus!=='PUBLISHED')throw Error('Target case identity does not match');
 const u=new URL(row.primarySourceUrl);
 if(!['zvg-portal.de','www.zvg-portal.de'].includes(u.hostname)||u.searchParams.get('button')!=='showZvg'||u.searchParams.get('zvg_id')!=='41167'||u.searchParams.get('land_abk')!=='sn')throw Error('Official source identity mismatch');
 if(close(row.latitude,wanted.latitude)&&close(row.longitude,wanted.longitude))return 'correct';
 if(!close(row.latitude,51.052)||!close(row.longitude,13.5366)||row.enrichmentJson?._zvgGeo?.approximate!==true)throw Error('Existing coordinates no longer match the inspected approximate record; refusing overwrite');
 return 'repair';
}
(async()=>{
 if(decodeURIComponent(new URL(process.env.DATABASE_URL).pathname.slice(1))!=='zvg_site')throw Error('Wrong database');
 if(process.env.V114_MODE==='backup'){
  const row=await p.property.findUnique({where:{id},select});verify(row);
  console.log(JSON.stringify({row,sha256:hash(row)}));return;
 }
 if(process.env.V114_MODE!=='apply'||!process.env.V114_BEFORE_SHA)throw Error('Explicit backup missing');
 const result=await p.$transaction(async tx=>{
  const row=await tx.property.findUnique({where:{id},select});
  const action=verify(row);if(hash(row)!==process.env.V114_BEFORE_SHA)throw Error('Record changed since backup');
  if(action==='correct')return {alreadyCorrect:true,...wanted};
  const e={...(row.enrichmentJson||{})};
  e._zvgGeoPriorV114={latitude:row.latitude,longitude:row.longitude,geo:e._zvgGeo??null};
  e._zvgGeo={...wanted,precision:'address_exact',approximate:false,provider:'manual-address-review',source:'Google Maps address pin; manually matched Street View facade to official property photos',evidence:{address:row.address,caseSource:row.primarySourceUrl,verifiedAt:new Date().toISOString(),mapsAddressUrl:'https://maps.google.de/maps?f=q&hl=de&output=html&q=Hauptstrasse++30%2C+01723+Herzogswalde',placeUrl:'https://www.google.de/maps/place/Hauptstra%C3%9Fe+30,+01723+Wilsdruff-Herzogswalde/@51.0125465,13.4897415,17z/data=!3m1!4b1!4m6!3m5!1s0x4709d96eca8b0f45:0x2ac3283a110bbcd0!8m2!3d51.0125465!4d13.4923164!16s%2Fg%2F11rp2lwm5x',streetView:'September 2023; number 30, B173, matching distinctive turret and facade of official photo',mirror:'https://www.dev.zvgsuche.de/termine/Sachsen/Dresden/0520-K-0133-2024/07-dezember-2026-13-00-hauptstrasse-30-01723-herzogswalde'}};
  const saved=await tx.property.update({where:{id},data:{...wanted,enrichmentJson:e},select:{id:true,latitude:true,longitude:true}});
  return saved;
 });
 console.log(JSON.stringify(result));
})().catch(err=>{console.error('[GEO_V114_TARGET_ERROR]',err.message);process.exitCode=1;}).finally(()=>p.$disconnect());
NODE
docker exec -i -w /app -e V114_MODE=backup zvgde-web node - <"$bak/repair.cjs" >"$bak/before.json"
test -s "$bak/before.json"
sha=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["sha256"])' "$bak/before.json")
[[ "$sha" =~ ^[a-f0-9]{64}$ ]]
echo '[TARGET_BACKUP_OK]'
docker exec -i -w /app -e V114_MODE=apply -e V114_BEFORE_SHA="$sha" zvgde-web node - <"$bak/repair.cjs" | tee "$bak/after.json"
curl -fsS --max-time 30 "$card" -o "$bak/card.html"
# New Google button must never contain the old bad point. Internal map should render corrected point.
! grep -q 'query=51.052%2C13.5366' "$bak/card.html"
grep -q '51.0125' "$bak/card.html"
grep -q '13.4923' "$bak/card.html"
echo '[V114_SITE_AND_TARGET_OK]'
echo "[BACKUP] $bak"
