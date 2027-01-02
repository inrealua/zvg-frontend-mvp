// Read-only: useful before introducing the local AI plugin into the live VPS.
const { PrismaClient }=require('@prisma/client');
const p=new PrismaClient();
const map={niedersachsen:'ni','lower saxony':'ni',ni:'ni','de-ni':'ni',bayern:'by',bavaria:'by','freistaat bayern':'by',by:'by','de-by':'by'};
(async()=>{
 if(decodeURIComponent(new URL(process.env.DATABASE_URL).pathname.slice(1))!=='zvg_site')throw Error('wrong database');
 const groups=await p.property.groupBy({by:['state','publicationStatus','status'],_count:{_all:true}});
 console.log(JSON.stringify({catalog:groups.filter(x=>map[x.state.trim().toLowerCase()]).map(x=>({state:x.state,status:x.status,publicationStatus:x.publicationStatus,count:x._count._all}))},null,2));
 const states=groups.filter(x=>map[x.state.trim().toLowerCase()]).map(x=>x.state);
 const counts={};
 for(const state of new Set(states)){
  const rows=await p.property.findMany({where:{state,status:'ACTIVE',publicationStatus:'PUBLISHED'},select:{canonicalId:true,analysisVersion:true,analysisSchemaVersion:true,analyzedAt:true,marketResearchedAt:true,analyzedMarketValueBaseEur:true,investmentScore:true,bidMaximumEur:true,constructionRisksJson:true,legalRisksJson:true,documents:{select:{documentType:true,filename:true,url:true,sha256:true}},images:{select:{url:true}}}});
  const r={active:rows.length,eligible:0,withoutDocuments:0,withoutCanonicalId:0,withExistingAnalysis:0,bridge:0,noPriorAnalysis:0,protected:0,eligibleBridge:0,eligibleNoPrior:0,documentTypes:{},documentHosts:{},imageHosts:{},documentsWithoutHash:0};
  const host=u=>{try{return new URL(u,'https://zvg-de.com').hostname}catch{return 'invalid'}};
  const substantive=x=>Array.isArray(x)?x.length>0:!!x&&typeof x==='object'&&Object.keys(x).length>0;
  for(const x of rows){
   const ds=x.documents.filter(d=>d.url&&(['GUTACHTEN','BEKANNTMACHUNG','EXPOSE'].includes(d.documentType)||(d.documentType==='OTHER'&&(/\.pdf$/i.test(d.filename)||/\.pdf(?:[?#]|$)/i.test(d.url)))));
   for(const d of x.documents)r.documentTypes[d.documentType]=(r.documentTypes[d.documentType]||0)+1;
   if(!ds.length)r.withoutDocuments++;
   if(!x.canonicalId)r.withoutCanonicalId++;
   const valuation=x.marketResearchedAt!=null||x.analyzedMarketValueBaseEur!=null||x.investmentScore!=null||x.bidMaximumEur!=null;
   const bridge=!valuation&&x.analysisVersion==='zvg-luna.v84.typed-field-bridge.no-valuation'&&x.analysisSchemaVersion==='zvg-de.site-analysis-result.v4.2';
   const protectedPrior=valuation||(!bridge&&(x.analysisVersion!=null||x.analysisSchemaVersion!=null||x.analyzedAt!=null||(substantive(x.constructionRisksJson)&&substantive(x.legalRisksJson))));
   if(bridge)r.bridge++;
   else if(protectedPrior){r.protected++;r.withExistingAnalysis++;}
   else r.noPriorAnalysis++;
   if(ds.length&&x.canonicalId&&!protectedPrior){r.eligible++;if(bridge)r.eligibleBridge++;else r.eligibleNoPrior++;}
   for(const d of ds){const h=host(d.url);r.documentHosts[h]=(r.documentHosts[h]||0)+1;if(!d.sha256)r.documentsWithoutHash++;}
   for(const i of x.images){const h=host(i.url);r.imageHosts[h]=(r.imageHosts[h]||0)+1;}
  }
  counts[state]=r;
 }
 console.log(JSON.stringify({counts},null,2));
})().catch(e=>{console.error('[LOCAL_AI_PREFLIGHT_FAILED]',e.message);process.exitCode=1;}).finally(()=>p.$disconnect());
