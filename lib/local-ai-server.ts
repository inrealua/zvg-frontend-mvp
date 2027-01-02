import { Prisma } from "@prisma/client";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { STATE_ALIASES, VERSION, eligible, regionOf, fingerprint, documents, photos, canClaim, validateReport, type Source } from "@/lib/local-ai-policy";

const enabled=()=>process.env.ZVG_LOCAL_AI_ENABLED==="1";
const publish=()=>process.env.ZVG_LOCAL_AI_PUBLISH==="1";
const LEASE_MS=10*60*1000;
const where:Prisma.PropertyWhereInput={
  state:{in:[...STATE_ALIASES,"Niedersachsen","Bayern","Lower Saxony","Bavaria","Freistaat Bayern","NI","BY","DE-NI","DE-BY"]},status:"ACTIVE",publicationStatus:"PUBLISHED",
  canonicalId:{not:null},marketResearchedAt:null,analyzedMarketValueBaseEur:null,investmentScore:null,bidMaximumEur:null,
  documents:{some:{documentType:{in:["GUTACHTEN","BEKANNTMACHUNG","EXPOSE","OTHER"]}}},
};
const include={documents:true,images:true} as const;
type Tx=Prisma.TransactionClient;
const leaseUntil=()=>new Date(Date.now()+LEASE_MS);
export class LocalAiError extends Error {constructor(public code:string,public status=409){super(code);}}
export function authorized(req:Request) {
  const expected=process.env.ZVG_LOCAL_AI_TOKEN||"";
  const supplied=req.headers.get("authorization")?.replace(/^Bearer /,"")||"";
  return enabled()&&expected.length>=32&&Buffer.byteLength(expected)===Buffer.byteLength(supplied)&&timingSafeEqual(Buffer.from(expected),Buffer.from(supplied));
}
async function lockProperty(tx:Tx,id:string){
  await tx.$queryRaw`SELECT id FROM Property WHERE id=${id} FOR UPDATE`;
  return tx.property.findUnique({where:{id},include});
}
export async function claim(){
  await prisma.zvgLocalAiJob.updateMany({where:{status:"PROCESSING",leaseUntil:{lte:new Date()},attempts:{gte:3}},data:{status:"FAILED",leaseToken:null,leaseUntil:null,errorCode:"lease_expired"}});
  // Paginate the published catalog. Existing completed/locked jobs are skipped,
  // and a second check under a row lock prevents duplicate claims.
  let cursor:string|undefined;
  for(;;){
    const rows=await prisma.property.findMany({where,include,orderBy:[{auctionDate:"asc"},{id:"asc"}],take:100,...(cursor?{cursor:{id:cursor},skip:1}:{})});
    if(!rows.length) return null;
    const jobs=await prisma.zvgLocalAiJob.findMany({where:{propertyId:{in:rows.map(r=>r.id)}},select:{propertyId:true,fingerprint:true,status:true,leaseUntil:true,attempts:true,nextAttemptAt:true,errorCode:true}});
    const map=new Map(jobs.map(j=>[j.propertyId,j]));
    for(const row of rows){
      if(!eligible(row)||!canClaim(map.get(row.id)||null,fingerprint(row),new Date(),publish())) continue;
      const task=await prisma.$transaction(async tx=>{
        const current=await lockProperty(tx,row.id);
        if(!current||!eligible(current))return null;
        const hash=fingerprint(current),old=await tx.zvgLocalAiJob.findUnique({where:{propertyId:row.id}});
        if(!canClaim(old,hash,new Date(),publish()))return null;
        const token=randomBytes(32).toString("hex");
        const attempts=old?.fingerprint===hash&&old.status!=="REVIEW_READY"?old.attempts+1:1;
        const data={canonicalId:current.canonicalId!,region:regionOf(current.state)!,fingerprint:hash,status:"PROCESSING",attempts,leaseToken:token,leaseUntil:leaseUntil(),nextAttemptAt:null,resultJson:Prisma.DbNull,errorCode:null};
        await tx.zvgLocalAiJob.upsert({where:{propertyId:row.id},create:{propertyId:row.id,...data},update:data});
        return {version:VERSION,propertyId:current.id,canonicalId:current.canonicalId,region:data.region,fingerprint:hash,leaseToken:token,leaseSeconds:LEASE_MS/1000,documents:documents(current).map(d=>({id:d.id,url:d.url,sha256:d.sha256,filename:d.filename})),photos:photos(current).map(p=>({id:p.id,url:p.url,sha256:p.sha256}))};
      });
      if(task)return task;
    }
    cursor=rows.at(-1)!.id;
    if(rows.length<100)return null;
  }
}
function identity(body:Record<string,unknown>){
  const propertyId=body.propertyId,token=body.leaseToken,hash=body.fingerprint;
  if(typeof propertyId!=="string"||!propertyId||propertyId.length>191||typeof token!=="string"||! /^[a-f0-9]{64}$/.test(token)||typeof hash!=="string"||! /^[a-f0-9]{64}$/.test(hash))throw new LocalAiError("invalid_identity",400);
  return {propertyId,token,hash};
}
export async function workerAction(action:string,body:Record<string,unknown>){
  if(action==="claim")return {task:await claim()};
  if(!["heartbeat","complete","fail"].includes(action))throw new LocalAiError("invalid_action",400);
  const {propertyId,token,hash}=identity(body);
  return prisma.$transaction(async tx=>{
    const current=await lockProperty(tx,propertyId);
    const job=await tx.zvgLocalAiJob.findUnique({where:{propertyId}});
    // A repeat of the exact accepted result after an HTTP timeout is harmless.
    if(action==="complete"&&job?.leaseToken===token&&job.fingerprint===hash&&["PUBLISHED","REVIEW_READY"].includes(job.status))return {status:job.status,alreadyAccepted:true};
    if(!job||job.status!=="PROCESSING"||job.leaseToken!==token||job.fingerprint!==hash||!job.leaseUntil||job.leaseUntil<=new Date())throw new LocalAiError("lease_lost");
    if(!current||!eligible(current)||fingerprint(current)!==hash){
      await tx.zvgLocalAiJob.update({where:{propertyId},data:{status:"STALE",leaseUntil:null,leaseToken:null,errorCode:"source_changed"}});
      return {status:"STALE"};
    }
    if(action==="heartbeat"){
      await tx.zvgLocalAiJob.update({where:{propertyId},data:{leaseUntil:leaseUntil()}});
      return {status:"PROCESSING"};
    }
    if(action==="fail"){
      const code=typeof body.code==="string"&&/^[a-z0-9_]{1,60}$/.test(body.code)?body.code:"worker_error";
      await tx.zvgLocalAiJob.update({where:{propertyId},data:{status:"FAILED",leaseUntil:null,leaseToken:null,nextAttemptAt:new Date(Date.now()+Math.min(3600,300*job.attempts)*1000),errorCode:code}});
      return {status:"FAILED"};
    }
    let report;
    try{report=validateReport(body.report,current);}catch{throw new LocalAiError("invalid_report",422);}
    // No edits to Property, translations, or media. Explicit flag required to expose the supplemental analysis.
    // OCR/vision findings are labeled as such. Empty/truncated reports never publish.
    const status=publish()&&report.findings.length&&!report.truncated?"PUBLISHED":"REVIEW_READY";
    await tx.zvgLocalAiJob.update({where:{propertyId},data:{status,resultJson:report as unknown as Prisma.InputJsonValue,leaseUntil:null,nextAttemptAt:null,errorCode:status==="REVIEW_READY"?(!publish()&&!report.truncated&&report.findings.length?"shadow":"needs_review"):null}});
    return {status};
  });
}
export async function publishedReport(source:Source){
  if(!enabled()||!publish()||!eligible(source))return null;
  try{
    const j=await prisma.zvgLocalAiJob.findUnique({where:{propertyId:source.id}});
    if(!j||j.status!=="PUBLISHED"||j.fingerprint!==fingerprint(source)||regionOf(source.state)!==j.region)return null;
    return validateReport(j.resultJson,source);
  }catch{return null;}
}
export async function localAiStats(){
  if(!enabled())return {mode:"disabled",rows:[]};
  try{
    const rows=await prisma.zvgLocalAiJob.groupBy({by:["region","status"],_count:{_all:true}});
    return {mode:publish()?"publish":"shadow",rows:rows.map(r=>({region:r.region,status:r.status,count:r._count._all}))};
  }catch{return {mode:"unavailable",rows:[]};}
}
