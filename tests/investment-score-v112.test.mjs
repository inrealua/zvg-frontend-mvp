import test from "node:test";
import assert from "node:assert/strict";
import { calculate,sourceFromProperty } from "../lib/investment-score-v112.ts";
const range=(low,base,high)=>({low,base,high});
const r=range(80000,93000,110000), q=range(65000,75000,85000), rent=range(508,635,761), after=range(100000,120000,140000);
const source={asIs:r,quick:q,afterStandard:after,rent,legal:[{severity:"low",status:"FACT"}],technical:[{severity:"medium",status:"INFERENCE"}],marketConfidence:"MEDIUM",historicalBid:null,reasonableBid:30000,maximumBid:80000,costs:{}};
const input={bid:30000,acquisitionRate:7,renovation:15000,eviction:5000,reserve:10000,annualOwnerCosts:1200,vacancy:10,resale:4500,strategy:"rent",exit:"asIs"};
test("same facts + price => reproducible, cheaper bid improves score and yield; property score independent of price",()=>{
  const a=calculate(source,input), b=calculate(source,{...input,bid:70000});
  assert.equal(a.total,62100);assert.equal(a.annualRent,7620);assert.ok(Math.abs(a.net-5658/62100*100)<1e-8);
  assert.equal(a.propertyScore,b.propertyScore);assert.ok(a.score>=b.score);assert.ok(calculate(source,{...input,bid:15000}).score>b.score);assert.ok(a.net>b.net);assert.deepEqual(a,calculate(source,input));
  assert.equal(a.downside,-1600);assert.ok(a.score<=39);assert.ok(b.score<=39);assert.ok(a.score>=0);
});
test("no missing costs treated as zero; score withheld without risk category; 0 is valid",()=>{
 assert.equal(calculate(source,{...input,eviction:null}).total,null);
 assert.equal(calculate(source,{...input,eviction:null}).score,null);
 assert.equal(calculate({...source,technical:[]},input).propertyScore,null);
 assert.equal(calculate({...source,technical:[]},input).score,null);
 assert.equal(calculate(source,{...input,eviction:0}).total,57100);
 assert.equal(calculate(source,{...input,bid:0}).score,null);
 assert.equal(calculate(source,{...input,vacancy:101}).net,null);
});
test("exit scenarios separated; resale ignores missing rent and vacancy; no annualizing",()=>{
 const a=calculate({...source,rent:null},{...input,strategy:"resale",exit:"standard",annualOwnerCosts:null,vacancy:null});
 assert.equal(a.profit,53400);assert.equal(a.gross,null);assert.notEqual(a.score,null);
 assert.equal(calculate({...source,afterStandard:null},{...input,strategy:"resale",exit:"standard"}).score,null);
});
test("critical risk / loss / above stored maximum cap; manual and open risk confidence low",()=>{
 const clean={...input,bid:10000,renovation:0,eviction:0,reserve:0,resale:0};
 assert.ok(calculate(source,clean).score>39);
 assert.ok(calculate({...source,maximumBid:5000},clean).score<=39);
 assert.ok(calculate({...source,legal:[{severity:"critical",status:"VERIFY"}]},clean).score<=39);
 assert.equal(calculate(source,clean,true).confidence,"LOW");
 assert.equal(calculate({...source,legal:[{severity:"low",status:"VERIFY"}]},clean).confidence,"LOW");
});
test("only proof-matched V101 ranges, never judicial value; previous reasonable bid supported",()=>{
 const m={provider:"LUNA_WEB_SEARCH",methodVersion:"V101",confidence:"LOW",asIsMarketValue:r,quickSale6mValue:q,rent:{monthlyColdRent:rent},afterRenovation:{afterStandard:after},valuationBasis:{asIsMarketValue:{calculatedRange:r},quickSale6mValue:{calculatedRange:q},monthlyColdRent:{calculatedRange:rent},afterStandard:{calculatedRange:after}}};
 const s=sourceFromProperty({marketJson:m,investmentJson:{provider:"LUNA_WEB_SEARCH",bidStatus:"SUPPORTED",decision:"CONSIDER",costs:{purchase:50000,acquisition:3500}},bidReasonableEur:40000,bidMaximumEur:50000});
 assert.equal(s.asIs.base,93000);assert.equal(s.rent.base,635);assert.equal(s.costs.acquisitionRate,7);assert.equal(s.reasonableBid,40000);
 assert.equal(sourceFromProperty({marketJson:{...m,valuationBasis:{}}}).asIs,null);
 assert.equal(sourceFromProperty({marketJson:{...m,methodVersion:"V97"},officialVerkehrswertEur:136000}).asIs,null);
 assert.equal(sourceFromProperty({marketJson:m,investmentJson:{bidStatus:"INSUFFICIENT_EVIDENCE",costs:{purchase:50000}},bidReasonableEur:40000,bidMaximumEur:50000}).reasonableBid,null);
});
test("V119 initial strategy falls back only to a fully supported resale",async()=>{
 const {initialScenario}=await import("../lib/investment-score-v112.ts");
 const costs={acquisitionRate:7,renovation:12000,standardRenovation:null,eviction:0,reserve:1000,annualOwnerCosts:null,vacancy:null,resale:3000};
 const s={...source,costs};
 assert.equal(initialScenario(s).strategy,"resale");assert.notEqual(calculate(s,initialScenario(s)).score,null);
 assert.equal(initialScenario({...s,costs:{...costs,annualOwnerCosts:1000,vacancy:10}}).strategy,"rent");
 assert.equal(initialScenario({...s,costs:{...costs,resale:null}}).strategy,"rent");
 assert.equal(calculate({...s,costs:{...costs,resale:null}},initialScenario({...s,costs:{...costs,resale:null}})).score,null);
 assert.equal(initialScenario({...s,reasonableBid:null,historicalBid:null}).bid,null);
});
