import {test} from 'node:test';
import assert from 'node:assert/strict';
import {regionOf,eligible,fingerprint,canClaim,validateReport,VERSION,BRIDGE_VERSION,BRIDGE_SCHEMA} from '../lib/local-ai-policy.ts';
const hash='a'.repeat(64), photoHash='b'.repeat(64);
const property={id:'p1',canonicalId:'zac_123',state:'Bayern',status:'ACTIVE',publicationStatus:'PUBLISHED',documents:[{id:'d1',filename:'Gutachten.pdf',documentType:'GUTACHTEN',url:'/zvg-docs/test.pdf',sha256:hash}],images:[{id:'i1',url:'/zvg-media/test.jpg',sha256:photoHash,isMain:true,sortOrder:0}]};
const report={version:VERSION,textModel:'qwen3:8b',visionModel:'qwen2.5vl:7b',documents:[{id:'d1',sha256:hash,pages:3}],photos:[{id:'i1',sha256:photoHash}],findings:[{category:'heating',sourceId:'d1',kind:'text',page:2,quote:'Gaszentralheizung vorhanden',de:'Gasheizung',ru:'Газовое отопление',en:'Gas heating'}],truncated:false};
test('only Niedersachsen and Bayern, not paid regions',()=>{
 for(const s of ['Niedersachsen','NI','Bayern','DE-BY','Lower Saxony','Bavaria'])assert.ok(regionOf(s));
 for(const state of ['Sachsen','Thüringen','Sachsen-Anhalt','sn','th','st','Berlin',''])assert.equal(eligible({...property,state}),false);
 assert.equal(eligible(property),true);
 assert.equal(eligible({...property,status:'CANCELLED'}),false);
 assert.equal(eligible({...property,publicationStatus:'REVIEW'}),false);
 assert.equal(eligible({...property,investmentScore:3}),false);
 assert.equal(eligible({...property,documents:[]}),false);
 assert.equal(eligible({...property,constructionRisksJson:['x'],legalRisksJson:['y']}),false);
});
test('source change invalidates prior result',()=>{
 assert.notEqual(fingerprint(property),fingerprint({...property,documents:[{...property.documents[0],sha256:photoHash}]}));
 assert.notEqual(fingerprint(property),fingerprint({...property,state:'Niedersachsen'}));
});
test('lease, retries, shadow to publish, stale',()=>{
 const now=new Date(),base={fingerprint:hash,status:'PROCESSING',leaseUntil:new Date(+now+1000),attempts:1,nextAttemptAt:null};
 assert.equal(canClaim(base,hash,now,true),false);
 assert.equal(canClaim({...base,leaseUntil:new Date(+now-1000)},hash,now,false),true);
 assert.equal(canClaim({...base,status:'FAILED',attempts:3},hash,now,true),false);
 assert.equal(canClaim({...base,status:'FAILED',attempts:3},photoHash,now,true),true);
 assert.equal(canClaim({...base,status:'REVIEW_READY',errorCode:'shadow'},hash,now,false),false);
 assert.equal(canClaim({...base,status:'REVIEW_READY',errorCode:'shadow'},hash,now,true),true);
 assert.equal(canClaim({...base,status:'REVIEW_READY',errorCode:'needs_review'},hash,now,true),false);
});
test('report contract rejects wrong page, unrelated document, mismatched SHA and pricing fields',()=>{
 assert.equal(validateReport(report,property).findings[0].page,2);
 for(const bad of [
   {...report,marketValue:100},
   {...report,documents:[]},
   {...report,documents:[{id:'d1',sha256:photoHash,pages:3}]},
   {...report,findings:[{...report.findings[0],page:4}]},
   {...report,findings:[{...report.findings[0],sourceId:'d2'}]},
   {...report,findings:[{...report.findings[0],kind:'image',category:'legal',page:null,quote:null,sourceId:'i1'}]},
 ]) assert.throws(()=>validateReport(bad,property));
});

test('NI/BY bridge is explicitly allowed; other analyses stay protected',()=>{
 const bridge={...property,analysisVersion:BRIDGE_VERSION,analysisSchemaVersion:BRIDGE_SCHEMA,analyzedAt:new Date(),constructionRisksJson:['existing'],legalRisksJson:['existing']};
 assert.equal(eligible(bridge),true);
 assert.equal(eligible({...bridge,state:'Niedersachsen'}),true);
 assert.equal(eligible({...bridge,state:'Sachsen'}),false);
 assert.equal(eligible({...bridge,analysisVersion:'zvg-luna.unknown'}),false);
 assert.equal(eligible({...bridge,analysisSchemaVersion:'unknown'}),false);
 assert.equal(eligible({...bridge,marketResearchedAt:new Date()}),false);
 assert.equal(eligible({...bridge,investmentScore:0}),false);
 assert.equal(eligible({...property,analysisVersion:'unknown'}),false);
 assert.equal(eligible({...property,analyzedAt:new Date()}),false);
});
test('OTHER only becomes eligible if its metadata indicates PDF',()=>{
 const other={...property.documents[0],documentType:'OTHER'};
 assert.equal(eligible({...property,documents:[other]}),true);
 assert.equal(eligible({...property,documents:[{...other,filename:'notice.html',url:'/notice.html'}]}),false);
 assert.equal(eligible({...property,documents:[{...other,documentType:'FOTO'}]}),false);
});
