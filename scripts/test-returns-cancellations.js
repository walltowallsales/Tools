const assert=require('node:assert/strict'),fs=require('fs'),express=require('express');
const dir=fs.mkdtempSync(require('os').tmpdir()+'/cancel-');
const app=express();app.use(express.json());
let fail=false,qty=1;
require('../modules/returns/cancellations')(app,async(url,opt)=>{
 if(opt.method==='PUT'){assert.equal(url,'/api/products/a/inventory_locations/s1');assert.equal(JSON.parse(opt.body).inventory_location.quantity_available,0);qty=0;return {}}
 assert(!opt.method);
 if(url==='/api/products/a')return {product:{id:'a',sku:'230238948',quantity_available:qty}};
 if(url.endsWith('/inventory_locations'))return {inventory_locations:[{id:'s1',location:'C0514',quantity_available:qty}]};
 if(fail)throw Error();
 const q=new URL(url,'https://example.org').searchParams;
 assert(q.get('updated_at_start'));
 const days=(Date.now()-Date.parse(q.get('updated_at_start')))/86400000;assert(days>=180&&days<186);
 return {orders:Array.from({length:5},(_,i)=>({order_number:'order'+i,order_status:q.get('order_status'),items:[{quantity:1,product_id:'a',sku:'230238948',warehouse_location:'S723'}]}))};
},dir);
const server=app.listen(0,'127.0.0.1',async()=>{
 try{
 const call=async(path='',body,status=200)=>{
 const r=await fetch('http://127.0.0.1:'+server.address().port+'/api/cancellations'+path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
 assert.equal(r.status,status);return r.json()};
 assert.equal((await call('/fetch',{})).added,5);
 const {rows,reasons}=await call();assert.equal(reasons.length,5);
 for(const [reason,row] of rows.entries()){
 const url='/'+row.id,done=reasons[reason].slice(1).map(()=>false);
 assert.deepEqual((await call(url+'/shelves')).inventory[0].shelf,'C0514 (1)');
 await call(url,{reason,done,version:0,archive:true},400);
 await call(url,{reason,done,version:0});
 assert.equal((await call('/fetch',{})).added,0);
 assert.equal((await call()).rows[reason].reason,reason);
 await call(url,{reason,done:done.fill(true),version:1});
 if(reason<=2){
  qty=0;
  assert((await call(url+'/shelves')).inventory[0].empty);
  await call(url,{reason,done,version:2,archive:true},409);
  qty=1;
 }
 if(reason===4){
  await call(url,{reason,done,version:2,archive:true},409);
  const fix={index:0,id:'s1',name:'C0514',before:1,version:2};
  await call(url+'/zero',{...fix,before:2},409);
  await call(url+'/zero',fix);
  await call(url+'/zero',fix,409);
  await call(url,{reason,done,version:3});
  await call(url,{reason,done,version:4,archive:true});
  qty=1;continue;
 }
 await call(url,{reason,done,version:2,archive:true});
 }
 await call('/fetch',{});assert((await call()).rows.every(r=>r.archived));
 const original=global.fetch;
 let writes=0;
 global.fetch=async(url,opt)=>{
  if(url!=='http://127.0.0.1:3101/api/restock')return original(url,opt);
  writes++;
  const request=JSON.parse(opt.body);
  assert.equal(request.productId,'a');
  assert.equal(request.before,qty);
  return Response.json({success:true,quantity:1});
 };
 const archived=(await call()).rows;
 const url='/'+archived[0].id+'/restock';
 const input={before:0,available:0,index:0,version:archived[0].version,location:'C0814',quantity:1};
 await call(url,input,409);
 qty=0;
 await call(url,{...input,quantity:2},400);
 await call('/'+archived[4].id+'/restock',input,409);
 const saved=await call(url,input);
 assert(saved.archived&&saved.restocks[0].state==='verified');
 await call(url,input,409);
 await call(url,{...input,version:saved.version},409);
 assert.equal(writes,1);
 qty=32;
 const second='/'+archived[1].id+'/restock';
 await call(second,input,409);
 await call(second,{...input,location:'C0514',before:32,available:32});
 assert.equal(writes,2);
 global.fetch=original;
 fail=true;const before=await call();await call('/fetch',{},502);assert.deepEqual(await call(),before);
 console.log('Cancellation tests passed');
 }finally{server.close();fs.rmSync(dir,{recursive:true})}
});
