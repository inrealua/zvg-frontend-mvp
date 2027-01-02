const {test}=require('node:test');
const assert=require('node:assert/strict');
const {buildCases}=require('../scripts/local_ai_export_pilot.cjs');
const state='Niedersachsen';
function row(id,bridge,extras={}){
 return {id,canonicalId:id,state,status:'ACTIVE',publicationStatus:'PUBLISHED',analysisVersion:bridge?'zvg-luna.v84.typed-field-bridge.no-valuation':null,analysisSchemaVersion:bridge?'zvg-de.site-analysis-result.v4.2':null,title:'Test',city:'Test',propertyType:'House',documents:[{id:'d',url:'/docs/test.pdf',documentType:'GUTACHTEN',filename:'test.pdf',sha256:'a'.repeat(64)}],images:[],...extras};
}
test('select exactly three bridge and two raw, excluding paid analysis, foreign state and untrusted documents',()=>{
 const rows=[...Array.from({length:5},(_,i)=>row('b'+i,true)),...Array.from({length:5},(_,i)=>row('n'+i,false)),row('paid',true,{investmentScore:10}),row('foreign',false,{state:'Sachsen'}),row('other',false,{analysisVersion:'paid-v1'}),row('remote',false,{documents:[{id:'d',filename:'x.pdf',documentType:'GUTACHTEN',url:'https://example.com/x.pdf',sha256:'a'.repeat(64)}]})];
 const out=buildCases(rows,state,'ni');
 assert.equal(out.length,5);
 assert.equal(out.filter(x=>x.cohort==='bridge').length,3);
 assert.equal(out.filter(x=>x.cohort==='none').length,2);
 assert.ok(out.every(x=>/^[bn]\d$/.test(x.propertyId)&&x.documents[0].url.startsWith('https://zvg-de.com/')));
 assert.equal(new Set(out.map(x=>x.propertyId)).size,5);
});
