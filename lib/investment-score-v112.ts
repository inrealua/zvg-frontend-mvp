// Reproducible, price-dependent ZVG-DE rating. No AI scores, no court-value fallback.
export const SCORE_VERSION = "V112.2";
export type Range = { low: number; base: number; high: number };
export type Risk = { severity: string; status: string };
export type Source = {
  asIs: Range | null; quick: Range | null; afterStandard: Range | null; rent: Range | null;
  legal: Risk[]; technical: Risk[]; marketConfidence: string; historicalBid: number | null;
  reasonableBid: number | null; maximumBid: number | null;
  costs: { acquisitionRate: number | null; renovation: number | null; standardRenovation: number | null;
    eviction: number | null; reserve: number | null; annualOwnerCosts: number | null;
    vacancy: number | null; resale: number | null };
};
export type Scenario = { bid: number | null; acquisitionRate: number | null; renovation: number | null;
  eviction: number | null; reserve: number | null; annualOwnerCosts: number | null;
  vacancy: number | null; resale: number | null; strategy: "rent" | "resale"; exit: "asIs" | "standard" };
export type Part = { key: "economics" | "return" | "legal" | "technical" | "liquidity"; max: number; points: number | null };
const MAX = 2_000_000_000;
const clamp = (x: number) => Math.min(1, Math.max(0,x));
export function nonnegative(x: unknown, max = MAX): number | null {
  return typeof x === "number" && Number.isFinite(x) && x >= 0 && x <= max ? x : null;
}
export function positive(x: unknown): number | null { const n=nonnegative(x); return n!==null&&n>0?n:null; }
function object(v: unknown): Record<string, unknown> { return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string,unknown> : {}; }
function range(v: unknown): Range | null {
  const x=object(v), low=positive(x.low), base=positive(x.base), high=positive(x.high);
  return low!==null&&base!==null&&high!==null&&low<=base&&base<=high?{low,base,high}:null;
}
function checkedRange(value: unknown, basisValue: unknown): Range | null {
  const r=range(value), b=range(object(basisValue).calculatedRange);
  return r&&b&&r.low===b.low&&r.base===b.base&&r.high===b.high?r:null;
}
function risks(v: unknown): Risk[] {
  return Array.isArray(v)?v.map(r=>({severity:String(object(r).severity??"").toLowerCase(),status:String(object(r).status??"").toUpperCase()})):[];
}
export function sourceFromProperty(p: {
  marketJson?: unknown; investmentJson?: unknown; legalRisksJson?: unknown; constructionRisksJson?: unknown;
  bidReasonableEur?: number|null; bidMaximumEur?: number|null; renovationStandardBaseEur?: number|null;
}): Source {
  const m=object(p.marketJson), i=object(p.investmentJson), c=object(i.costs), basis=object(m.valuationBasis), ar=object(m.afterRenovation);
  // Only independently computed V101 ranges with matching stored basis. Never use Verkehrswert.
  const verified=m.provider==="LUNA_WEB_SEARCH"&&m.methodVersion==="V101";
  const get=(k:string,v:unknown)=>verified?checkedRange(v,basis[k]):null;
  const asIs=get("asIsMarketValue",m.asIsMarketValue), quick=get("quickSale6mValue",m.quickSale6mValue);
  const supported=i.provider==="LUNA_WEB_SEARCH"&&i.bidStatus==="SUPPORTED"&&i.decision!=="UNKNOWN";
  const purchase=positive(c.purchase), acquisition=nonnegative(c.acquisition), maximum=supported?positive(p.bidMaximumEur):null;
  const reasonable=supported?positive(p.bidReasonableEur):null;
  return {asIs,quick:asIs&&quick&&quick.base<=asIs.base?quick:null,afterStandard:get("afterStandard",ar.afterStandard),
    rent:get("monthlyColdRent",object(m.rent).monthlyColdRent),legal:risks(p.legalRisksJson),technical:risks(p.constructionRisksJson),
    marketConfidence:verified?String(m.confidence??"LOW").toUpperCase():"UNKNOWN",
    historicalBid:purchase,reasonableBid:reasonable!==null&&maximum!==null&&reasonable<=maximum?reasonable:null,maximumBid:maximum,
    costs:{acquisitionRate:purchase!==null&&acquisition!==null?nonnegative(Math.round(acquisition/purchase*100*1e6)/1e6,100):null,
      renovation:nonnegative(c.renovation),standardRenovation:nonnegative(p.renovationStandardBaseEur),
      eviction:nonnegative(c.eviction),reserve:nonnegative(c.reserve),annualOwnerCosts:nonnegative(c.annualOwnerCosts),
      vacancy:nonnegative(c.vacancyPercent,100),resale:nonnegative(c.resaleCosts)}};
}
export function initialScenario(s:Source):Scenario {
  const exit=s.afterStandard&&s.costs.standardRenovation!==null&&s.costs.standardRenovation>0?"standard":"asIs";
  const planned: Scenario = {bid:s.reasonableBid??s.historicalBid,acquisitionRate:s.costs.acquisitionRate,renovation:exit==="standard"?s.costs.standardRenovation:s.costs.renovation,eviction:s.costs.eviction,reserve:s.costs.reserve,annualOwnerCosts:s.costs.annualOwnerCosts,vacancy:s.costs.vacancy,resale:s.costs.resale,strategy:s.rent?"rent":"resale",exit};
  // If rent data exist but the rental economics are incomplete, a fully
  // supported resale calculation is still useful. Never choose by higher
  // points, never substitute missing amounts or invent a starting bid.
  if(planned.strategy==="rent"&&calculate(s,planned).score===null){
    const alternative: Scenario={...planned,strategy:"resale"};
    if(calculate(s,alternative).score!==null)return alternative;
  }
  return planned;
}
const severityFactor: Record<string,number>={low:1,medium:0.6,high:0.2,critical:0};
function riskFactor(rows: Risk[]):number|null {
  // Empty risk lists or missing classification do not mean "safe".
  if(!rows.length||rows.some(r=>!Object.prototype.hasOwnProperty.call(severityFactor,r.severity)||!["FACT","INFERENCE","VERIFY","UNKNOWN"].includes(r.status)))return null;
  // A risk flagged for verification is a potential exposure, not a confirmed defect.
  return Math.min(...rows.map(r=>severityFactor[r.severity]));
}
function sumParts(parts:Part[],scale=1):number|null {
  return parts.some(p=>p.points===null)?null:Math.round(parts.reduce((v,p)=>v+(p.points??0),0)*scale);
}
export function calculate(s: Source, input: Scenario, manual=false) {
  const bid=positive(input.bid), rate=nonnegative(input.acquisitionRate,100);
  const renovation=nonnegative(input.renovation), eviction=nonnegative(input.eviction), reserve=nonnegative(input.reserve);
  const owner=nonnegative(input.annualOwnerCosts), vacancy=nonnegative(input.vacancy,100), resale=nonnegative(input.resale);
  const acquisition=bid!==null&&rate!==null?bid*rate/100:null;
  const total=bid!==null&&acquisition!==null&&renovation!==null&&eviction!==null&&reserve!==null?bid+acquisition+renovation+eviction+reserve:null;
  const exit=input.exit==="standard"?s.afterStandard:s.quick;
  const annualRent=input.strategy==="rent"&&s.rent?s.rent.base*12:null;
  const gross=total!==null&&annualRent!==null?annualRent/total*100:null;
  const net=total!==null&&annualRent!==null&&owner!==null&&vacancy!==null?(annualRent*(1-vacancy/100)-owner)/total*100:null;
  const profit=total!==null&&exit&&resale!==null?exit.base-total-resale:null;
  const downside=total!==null&&exit&&resale!==null?exit.low-total-resale:null;
  const downsideMargin=downside!==null&&total!==null?downside/total*100:null;
  const roi=profit!==null&&total!==null?profit/total*100:null;
  const legal=riskFactor(s.legal), technical=riskFactor(s.technical);
  const liq=s.asIs&&s.quick?clamp((s.quick.base/s.asIs.base-0.60)/0.35):null;
  // 0..35 from downside return 0..35%; 0..25 from net rent yield 0..12%
  // or non-annualized base resale ROI 0..40%. No redistribution of missing weights.
  const points=(key:Part["key"],max:number,factor:number|null):Part=>({key,max,points:factor===null?null:Math.round(max*clamp(factor)*10)/10});
  const parts=[points("economics",35,downsideMargin===null?null:downsideMargin/35),
    points("return",25,input.strategy==="rent"?(net===null?null:net/12):(roi===null?null:roi/40)),
    points("legal",15,legal),points("technical",15,technical),points("liquidity",10,liq)];
  const propertyScore=sumParts(parts.slice(2),100/40);
  let score=sumParts(parts);
  const critical=[...s.legal,...s.technical].some(x=>x.severity==="critical");
  const aboveMaximum=s.maximumBid!==null&&bid!==null&&bid>s.maximumBid;
  // Never publish high attractiveness when a known critical risk, loss in downside,
  // or breach of the previously supported maximum is present.
  const caps={critical,downsideLoss:downside!==null&&downside<0,aboveMaximum};
  if(score!==null&&Object.values(caps).some(Boolean))score=Math.min(score,39);
  const checks=[s.asIs!==null,s.quick!==null,exit!==null,legal!==null,technical!==null,
    bid!==null,rate!==null,renovation!==null,eviction!==null,reserve!==null,resale!==null,
    ...(input.strategy==="rent"?[s.rent!==null,owner!==null,vacancy!==null]:[])];
  const coverage=Math.round(100*checks.filter(Boolean).length/checks.length);
  const unresolved=[...s.legal,...s.technical].some(r=>r.status==="UNKNOWN"||r.status==="VERIFY");
  const confidence=coverage<100||manual||unresolved||s.marketConfidence!=="MEDIUM"? "LOW":"MEDIUM";
  // This is a conservative model, not a new bid authorization or recommendation.
  return {score,propertyScore,parts,coverage,confidence,caps,unresolved,acquisition,total,annualRent,gross,net,profit,downside,downsideMargin,roi};
}

