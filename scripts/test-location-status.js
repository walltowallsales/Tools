const assert=require('node:assert/strict'),fs=require('fs'),vm=require('vm'),path=require('path');
const read=f=>fs.readFileSync(path.join(__dirname,'../modules/location',f),'utf8');
const badge={dataset:{}},ctx={$:()=>badge};
const ui=read('public/app.js'),server=read('server.js');
vm.runInNewContext(server.slice(server.indexOf('function normalizeMasterProduct'),server.indexOf('\n}',server.indexOf('function normalizeLegacyProduct'))+2)+ui.slice(ui.indexOf('function displayListingStatus'),ui.indexOf('function showProduct')),ctx);
assert(read('public/index.html').includes('id="listingStatus"'));
for(const normalize of [ctx.normalizeLegacyProduct,ctx.normalizeMasterProduct]){
 for(const [value,label] of [['active','ACTIVE'],['Inactive','INACTIVE'],['not_listed','NOT LISTED'],[null,'UNKNOWN']]){
  ctx.displayListingStatus(normalize({quantity_available:0,marketplace_status:value}));
  assert.equal(badge.textContent,'eBay listing status: '+label);
  assert.equal(badge.dataset.state,label);
 }
}
console.log('Listing status passed');
