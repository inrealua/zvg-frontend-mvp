// Read-only: export five NI and five BY published active cases, with real source URLs and checksums.
// Uses no new table, no cloud API, no task claims and no existing data writes.
const crypto=require('node:crypto');
const BRIDGE='zvg-luna.v84.typed-field-bridge.no-valuation',SCHEMA='zvg-de.site-analysis-result.v4.2';
const SITE='https://zvg-de.com';
const substantive=x=>Array.isArray(x)?x.length>0:!!x&&typeof x==='object'&&Object.keys(x).length>0;
function prior(x){
 if(x.marketResearchedAt||x.analyzedMarketValueBaseEur!=null||x.investmentScore!=null||x.bidMaximumEur!=null)return 'protected';
 if(x.analysisVersion===BRIDGE&&x.analysisSchemaVersion===SCHEMA)return 'bridge';
 if(x.analysisVersion!=null||x.analysisSchemaVersion!=null||x.analyzedAt||(substantive(x.constructionRisksJson)&&substantive(x.legalRisksJson)))return 'protected';
 return 'none';
}
function url(u){
 try{
  const x=new URL(u,SITE);
  return x.protocol==='https:'&&['zvg-de.com','www.zvg-de.com'].includes(x.hostname)&&!x.username&&!x.password&&!x.port?x.href:null;
 }catch{return null;}
}
function docs(x){
 return x.documents.filter(d=>d.url&&(['GUTACHTEN','BEKANNTMACHUNG','EXPOSE'].includes(d.documentType)||(d.documentType==='OTHER'&&(/\.pdf$/i.test(d.filename)||/\.pdf(?:[?#]|$)/i.test(d.url))))).sort((a,b)=>a.id.localeCompare(b.id));
}
function photos(x){
 return x.images.filter(d=>d.url).sort((a,b)=>Number(b.isMain)-Number(a.isMain)||a.sortOrder-b.sortOrder||a.id.localeCompare(b.id)).slice(0,6);
}
function pick(rows,n){
 // Prefer a Gutachten when available; choose diverse source counts within each cohort.
 const withGutachten=rows.filter(x=>docs(x).some(d=>d.documentType==='GUTACHTEN'));
 const pool=(withGutachten.length>=n?withGutachten:rows).slice().sort((a,b)=>docs(a).length-docs(b).length||photos(a).length-photos(b).length||String(a.auctionDate||'').localeCompare(String(b.auctionDate||''))||a.id.localeCompare(b.id));
 if(pool.length<n)throw Error('Insufficient eligible cases for cohort');
 return Array.from({length:n},(_,i)=>pool[Math.round((pool.length-1)*(i+1)/(n+1))]);
}
function buildCases(rows,state,region){
 const eligible=rows.filter(x=>x.state===state&&x.status==='ACTIVE'&&x.publicationStatus==='PUBLISHED'&&x.canonicalId&&prior(x)!=='protected'&&docs(x).length&&docs(x).every(d=>url(d.url)&&/^[a-f0-9]{64}$/i.test(d.sha256||''))&&photos(x).every(d=>url(d.url)));
 const selected=[...pick(eligible.filter(x=>prior(x)==='bridge'),3),...pick(eligible.filter(x=>prior(x)==='none'),2)];
 return selected.map(x=>{
  const ds=docs(x).map(d=>({id:d.id,url:url(d.url),sha256:d.sha256,filename:d.filename,documentType:d.documentType}));
  const ps=photos(x).map(p=>({id:p.id,url:url(p.url),sha256:p.sha256||null}));
  const fingerprint=crypto.createHash('sha256').update(JSON.stringify([x.id,x.canonicalId,region,ds,ps])).digest('hex');
  return {version:'local-ni-by-v1',propertyId:x.id,canonicalId:x.canonicalId,region,state,cohort:prior(x),fingerprint,propertyUrl:SITE+'/properties/'+encodeURIComponent(x.id),title:x.title,city:x.city,propertyType:x.propertyType,existing:{livingArea:x.livingArea,usableArea:x.usableArea,plotArea:x.plotArea,yearBuilt:x.yearBuilt,heating:x.heating,occupancyStatus:x.occupancyStatus,analysisVersion:x.analysisVersion},documents:ds,photos:ps};
 });
}
async function main(){
 const {PrismaClient}=require('@prisma/client');
 const p=new PrismaClient();
 try{
  if(decodeURIComponent(new URL(process.env.DATABASE_URL).pathname.slice(1))!=='zvg_site')throw Error('wrong database');
  const tasks=[];
  for(const [state,region] of [['Niedersachsen','ni'],['Bayern','by']]){
   const rows=await p.property.findMany({where:{state,status:'ACTIVE',publicationStatus:'PUBLISHED'},select:{id:true,canonicalId:true,state:true,status:true,publicationStatus:true,title:true,city:true,propertyType:true,auctionDate:true,livingArea:true,usableArea:true,plotArea:true,yearBuilt:true,heating:true,occupancyStatus:true,analysisVersion:true,analysisSchemaVersion:true,analyzedAt:true,marketResearchedAt:true,analyzedMarketValueBaseEur:true,investmentScore:true,bidMaximumEur:true,constructionRisksJson:true,legalRisksJson:true,documents:{select:{id:true,url:true,filename:true,documentType:true,sha256:true}},images:{select:{id:true,url:true,sha256:true,isMain:true,sortOrder:true}}}});
   tasks.push(...buildCases(rows,state,region));
  }
  if(tasks.length!==10||new Set(tasks.map(x=>x.propertyId)).size!==10)throw Error('unexpected sample');
  console.log(JSON.stringify({schema:'zvg-local-ai-pilot-10.v1',createdAt:new Date().toISOString(),selection:'5 per region; 3 bridge + 2 no previous analysis; varying document counts; Gutachten preferred',tasks},null,2));
  console.error('[PILOT_MANIFEST_READY] 10 objects; no writes');
 }finally{await p.$disconnect();}
}
module.exports={buildCases,prior};
if(require.main===module||process.argv[1]==='-')main().catch(e=>{console.error('[PILOT_EXPORT_FAILED]',e.message);process.exitCode=1;});
