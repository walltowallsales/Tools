const assert=require('node:assert/strict'), vm=require('node:vm');
const src=require('fs').readFileSync('modules/returns/public/app.js','utf8');
const badge={dataset:{},setAttribute(){}},ctx={$:()=>badge};
vm.runInNewContext(src.slice(src.indexOf('function displayCount'),src.indexOf('async function refreshCount'))+src.slice(src.indexOf('function defaultShelf'),src.indexOf('function setupProcessing')),ctx);
ctx.displayCount(5);assert.equal(badge.textContent,'5');assert.equal(badge.dataset.empty,'false');
ctx.displayCount(0);assert.equal(badge.dataset.empty,'true');
assert(!/reserveDiagnostic|Returns to Process:|Check Reserve Data/.test(src));
const inv=[{location:'C0514',quantity_available:1,id:'new'},{location:'S723',quantity_available:0,id:'old'}];
assert.equal(ctx.defaultShelf(inv,'S723'),'C0514');
assert.equal(ctx.defaultShelf([...inv,{location:'B2',quantity_available:1}],'S723'),'');
assert.equal(ctx.defaultShelf([],'S723'),'S723');
const create=require('../modules/returns/verified-return');
(async()=>{
 let db=[{id:'r',sku:'ABC',product_id:'p',location:'S723',returned_qty:2,history:[],status:'verification_pending',processing_operation:{mode:'normal',product_id:'p',location:'S723',quantity_added:2,inventory_attempted:true,expected_quantity:2}}];
 let writes=0;
 const product={id:'p',sku:'ABC',reserve_quantity:0};
 const run=create({readDb:()=>structuredClone(db),writeDb:data=>db=structuredClone(data),now:()=>1,sleep:async()=>{},archiveRecord:r=>r.status='archived',getProductAndInventory:async()=>({product,inv}),freshProduct:async()=>product,sc:async(url,opt)=>{
 if(opt){writes++;assert(url.endsWith('/new'));inv[0].quantity_available=JSON.parse(opt.body).inventory_location.quantity_available}
 return {inventory_locations:inv};
 }});
 const input={location:'c0514',previous_location:'S723',count:3,verify_only:true};
 await assert.rejects(run('r','normal',input),/exact total/);
 assert.equal(db[0].status,'verification_pending');
 inv[0].quantity_available=3;
 const result=await run('r','normal',input);
 assert.equal(result.location,'C0514');assert.equal(db[0].location,'S723');assert.equal(db[0].status,'archived');
 await run('r','normal',input);assert.equal(writes,0);
 db=[{id:'b',sku:'ABC',location:'S723',returned_qty:2,history:[],status:'awaiting_processing'}];
 inv[0].quantity_available=1;
 const regular=await run('b','normal',{location:'C0514',qty:2});
 assert.equal(regular.location,'C0514');assert.equal(regular.quantity_available,3);assert.equal(writes,1);
 console.log('Warehouse badge, shelf selection, correction without writes, and normal verification passed.');
})().catch(e=>{console.error(e);process.exitCode=1});
