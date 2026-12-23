const assert=require('node:assert/strict'),fs=require('fs'),vm=require('vm'),path=require('path');
const read=f=>fs.readFileSync(path.join(__dirname,'../modules/location',f),'utf8');
const badge={dataset:{}},ctx={$:()=>badge};
const ui=read('public/app.js'),server=read('server.js');
vm.runInNewContext(server.slice(server.indexOf('function normalizeMasterProduct'),server.indexOf('\n}',server.indexOf('function normalizeLegacyProduct'))+2)+ui.slice(ui.indexOf('function displayListingStatus'),ui.indexOf('function showProduct')),ctx);
assert(read('public/index.html').includes('id="listingStatus"'));
for(const normalize of [ctx.normalizeLegacyProduct,ctx.normalizeMasterProduct]){
 for(const [value,label] of [['active','ACTIVE'],['Inactive','INACTIVE'],['not_listed','NOT LISTED'],[null,'UNKNOWN']]){
  ctx.displayListingStatus(normalize({quantity_available:0,marketplace_name:'ebay',marketplace_status:value}));
  assert.equal(badge.textContent,'eBay listing status: '+label);
  assert.equal(badge.dataset.state,label);
 }
}
console.log('Listing status passed');
ctx.escapeHtml=String;
vm.runInNewContext(ui.slice(ui.indexOf('function matchInfo'),ui.indexOf('async function renderTitleResults')),ctx);
const batch={source:'batch',manifest_name:'December',status:'active',quantity_available:5};
const unlinked=ctx.matchInfo(batch,null,false);
assert(unlinked.includes('December')&&unlinked.includes('reserve unknown')&&!unlinked.includes('ACTIVE'));
const linked=ctx.matchInfo({...batch,product_id:'p'},{status:'inactive',stock:0,reserve:0},false);
assert(linked.includes('INACTIVE')&&linked.includes('Reserve: <b>0'));
const card=ctx.matchInfo({source:'product',id:'p'},{status:'active',stock:3,reserve:2,reserveShelf:'A1'},false);
assert(card.includes('PRODUCT')&&card.includes('2 RESERVED')&&card.includes('A1'));
console.log('Match cards passed');
assert(ctx.matchInfo({}, {shelves:['C0514','S723']},false).includes('Location: C0514 · S723'));
assert(ctx.matchInfo({}, {shelves:[]},false).includes('No shelf assigned'));
assert(ctx.matchInfo({}, null,false).includes('Location: Unavailable'));
assert(ctx.matchInfo({locations:[{location:'A1'}]}, null,false).includes('Last known location: A1'));
assert(ctx.matchInfo({...batch,locations:[{location:'B2'}]}, null,false).includes('Batch location: B2'));
