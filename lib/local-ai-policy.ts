import { createHash } from "node:crypto";

export const VERSION = "local-ni-by-v1";
export const BRIDGE_VERSION = "zvg-luna.v84.typed-field-bridge.no-valuation";
export const BRIDGE_SCHEMA = "zvg-de.site-analysis-result.v4.2";
export const STATE_ALIASES = ["niedersachsen", "lower saxony", "ni", "de-ni", "bayern", "bavaria", "freistaat bayern", "by", "de-by"];
export const REGIONS = ["ni", "by"] as const;
export type Region = typeof REGIONS[number];
export const MODELS = ["qwen3:8b", "qwen2.5vl:7b"] as const;
export const CATEGORIES = ["building", "condition", "heating", "occupancy", "plot", "legal", "repair", "visual"] as const;
export type Category = typeof CATEGORIES[number];
type Artifact = {id:string; url:string; sha256:string|null; updatedAt?:Date|string;};
export type DocumentSource = Artifact & {filename:string; documentType:string};
export type PhotoSource = Artifact & {isMain:boolean; sortOrder:number};
export type Source = {
  id:string; canonicalId:string|null; state:string; status:string; publicationStatus:string;
  analysisVersion?:string|null; analysisSchemaVersion?:string|null; analyzedAt?:Date|null; marketResearchedAt?:Date|null; analyzedMarketValueBaseEur?:number|null;
  investmentScore?:number|null; bidMaximumEur?:number|null;
  constructionRisksJson?:unknown; legalRisksJson?:unknown;
  documents:DocumentSource[]; images:PhotoSource[];
};
export type Finding = {category:Category; sourceId:string; page:number|null; kind:"text"|"ocr"|"image"; quote:string|null; de:string; ru:string; en:string};
export type Report = {version:string; textModel:string; visionModel:string; documents:{id:string; sha256:string; pages:number}[]; photos:{id:string; sha256:string}[]; findings:Finding[]; truncated:boolean};
export const regionOf = (state:string):Region|null => {
  const s = state.trim().toLowerCase();
  if (STATE_ALIASES.slice(0,4).includes(s)) return "ni";
  if (STATE_ALIASES.slice(4).includes(s)) return "by";
  return null;
};
function substantive(x:unknown) { return Array.isArray(x) ? x.length>0 : !!x && typeof x==="object" && Object.keys(x).length>0; }
export function documents(s:Source) {
  return s.documents.filter(d=>d.url&&(["GUTACHTEN","BEKANNTMACHUNG","EXPOSE"].includes(d.documentType)||(d.documentType==="OTHER"&&(/\.pdf$/i.test(d.filename)||/\.pdf(?:[?#]|$)/i.test(d.url))))).sort((a,b)=>a.id.localeCompare(b.id));
}
export function photos(s:Source) {
  // Review at most six existing gallery photos, prioritizing the current hero; never change media.
  return s.images.filter(p=>p.url).sort((a,b)=>Number(b.isMain)-Number(a.isMain)||a.sortOrder-b.sortOrder||a.id.localeCompare(b.id)).slice(0,6);
}
export function priorAnalysis(s:Source):"bridge"|"none"|"protected" {
  if(s.marketResearchedAt||s.analyzedMarketValueBaseEur!=null||s.investmentScore!=null||s.bidMaximumEur!=null) return "protected";
  // Exactly the observed NI/BY no-valuation field-bridge marker, not a wildcard.
  // Existing risk fields are not proof of a full analysis and remain untouched.
  if(s.analysisVersion===BRIDGE_VERSION&&s.analysisSchemaVersion===BRIDGE_SCHEMA) return "bridge";
  if(s.analysisVersion!=null||s.analysisSchemaVersion!=null||s.analyzedAt||
    (substantive(s.constructionRisksJson)&&substantive(s.legalRisksJson))) return "protected";
  return "none";
}
export function eligible(s:Source) {
  return !!(regionOf(s.state)&&s.canonicalId&&s.status==="ACTIVE"&&s.publicationStatus==="PUBLISHED"&&
    priorAnalysis(s)!=="protected"&&documents(s).length);
}
function signature(a:Artifact) { return [a.id,a.url,a.sha256||null,a.sha256?null:a.updatedAt?new Date(a.updatedAt).toISOString():null]; }
export function fingerprint(s:Source) {
  return createHash("sha256").update(JSON.stringify([VERSION,s.id,s.canonicalId,regionOf(s.state),documents(s).map(d=>[...signature(d),d.documentType,d.filename]),photos(s).map(signature)])).digest("hex");
}
export function canClaim(job:{fingerprint:string; status:string; leaseUntil:Date|null; attempts:number; nextAttemptAt:Date|null; errorCode?:string|null}|null, hash:string, now:Date, publish:boolean) {
  if (!job) return true;
  if (job.status==="PROCESSING"&&job.leaseUntil&&job.leaseUntil>now) return false;
  if (job.fingerprint!==hash) return true;
  if (job.status==="PUBLISHED") return false;
  if (job.status==="REVIEW_READY") return publish&&job.errorCode==="shadow";
  return job.attempts<3 && (!job.nextAttemptAt||job.nextAttemptAt<=now);
}
function record(v:unknown):Record<string,unknown> {
  if (!v||typeof v!=="object"||Array.isArray(v)) throw Error("expected_object");
  return v as Record<string,unknown>;
}
function exactKeys(v:Record<string,unknown>,keys:string[]) {
  if (Object.keys(v).sort().join("|")!==keys.sort().join("|")) throw Error("unexpected_fields");
}
function str(v:unknown,max:number,min=1):string {
  if(typeof v!=="string"||v.trim().length<min||v.length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(v)) throw Error("invalid_text");
  return v.trim();
}
function digest(x:unknown) { if(typeof x!=="string"||! /^[a-f0-9]{64}$/.test(x))throw Error("invalid_sha");return x; }
function positive(v:unknown,max:number):number {if(typeof v!=="number"||!Number.isInteger(v)||v<1||v>max)throw Error("invalid_count");return v;}
function checkArtifacts(v:unknown,expected:Artifact[],withPages:boolean) {
  if(!Array.isArray(v)||v.length!==expected.length)throw Error("incomplete_artifacts");
  const map=new Map(expected.map(x=>[x.id,x]));
  return v.map(item=>{
    const a=record(item);
    exactKeys(a,withPages?["id","sha256","pages"]:["id","sha256"]);
    const id=str(a.id,191), source=map.get(id),sha256=digest(a.sha256);
    if(!source||(source.sha256&&source.sha256.toLowerCase()!==sha256))throw Error("artifact_mismatch");
    map.delete(id);
    return {id,sha256,...(withPages?{pages:positive(a.pages,500)}:{})};
  });
}
export function validateReport(input:unknown,s:Source):Report {
  const r=record(input);
  exactKeys(r,["version","textModel","visionModel","documents","photos","findings","truncated"]);
  if(r.version!==VERSION||r.textModel!==MODELS[0]||r.visionModel!==MODELS[1]||typeof r.truncated!=="boolean")throw Error("invalid_report_version");
  const ds=checkArtifacts(r.documents,documents(s),true) as Report["documents"];
  const ps=checkArtifacts(r.photos,photos(s),false) as Report["photos"];
  if(!Array.isArray(r.findings)||r.findings.length>100)throw Error("invalid_findings");
  const findings=r.findings.map(item=>{
    const f=record(item);
    exactKeys(f,["category","sourceId","page","kind","quote","de","ru","en"]);
    const category=f.category as Category,kind=f.kind as Finding["kind"],sourceId=str(f.sourceId,191);
    if(!CATEGORIES.includes(category))throw Error("invalid_category");
    let page:number|null=null,quote:string|null=null;
    if(kind==="image"){
      if(category!=="visual"||f.page!==null||f.quote!==null||!ps.some(p=>p.id===sourceId))throw Error("invalid_image_evidence");
    }else{
      const d=ds.find(x=>x.id===sourceId);
      if(!d||!["text","ocr"].includes(kind)||category==="visual")throw Error("invalid_document_evidence");
      page=positive(f.page,d.pages);quote=str(f.quote,600,8);
    }
    return {category,sourceId,page,kind,quote,de:str(f.de,700),ru:str(f.ru,700),en:str(f.en,700)};
  });
  return {version:VERSION,textModel:MODELS[0],visionModel:MODELS[1],documents:ds,photos:ps,findings,truncated:r.truncated};
}
