const assert=require('node:assert/strict'),fs=require('fs'),vm=require('vm'),path=require('path');
const dir=path.join(__dirname,'../modules/location');
const ui=fs.readFileSync(dir+'/public/app.js','utf8');
const can=vm.runInNewContext(ui.slice(ui.indexOf('function canRestock'),ui.indexOf('let addingStock'))+';canRestock');
const item={mode:'legacy',quantity_available:0,locations:[]};
assert(can(item));assert(!can({...item,workflow:'batch'}));assert(!can({...item,quantity_available:1}));
const sku='2403-40509-x1single';
let rows=[],writes=[],available=0;
const ctx={process:{env:{SUITE_INTERNAL_KEY:'test'}},app:{post:(p,fn)=>ctx.handler=fn},logChange:async()=>{},scFetch:async(url,opt)=>{
 if(url.endsWith('.json'))return {product:{sku,id:'p',quantity_available:available}};
 if(opt){writes.push(opt.method);rows=[JSON.parse(opt.body).inventory_location];}
 return {inventory_locations:rows};
}};
const src=fs.readFileSync(dir+'/server.js','utf8');
vm.runInNewContext(src.slice(src.indexOf('const restocking='),src.indexOf("app.post('/api/update-location-quantity")),ctx);
async function submit(extra={}){
 const res={code:200,status(n){this.code=n;return this},json(data){this.data=data}};
 await ctx.handler({headers:{'x-suite-internal':'test'},body:{sku,productId:'p',location:'A1',quantity:1,mode:'legacy',...extra}},res);
 return res.code;
}
(async()=>{
 for(const quantity of [0,-1,1.2])assert.equal(await submit({quantity}),400);
 assert.equal(await submit({location:' '}),400);
 assert.equal(await submit(),200);assert.equal(rows[0].quantity_available,1);
 assert.equal(await submit(),409);
 rows=[{id:'l',location:'A1',quantity_available:0}];
 assert.equal(await submit({quantity:3}),200);assert.equal(rows[0].quantity_available,3);
 rows=[];available=1;assert.equal(await submit(),409);
 assert.deepEqual(writes,['POST','PUT']);
 rows=[{id:'l',location:'P321',quantity_available:32}];available=32;
 const add={location:'P321',before:32,available:32,quantity:2};
 assert.equal(await submit({...add,before:31}),409);
 assert.equal(await submit(add),200);
 assert.equal(rows[0].quantity_available,34);
 assert.equal(await submit(add),409);
 console.log('Restock passed');
})().catch(e=>{console.error(e);process.exitCode=1});
