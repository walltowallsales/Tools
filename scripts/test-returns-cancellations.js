const assert=require('node:assert/strict'),fs=require('fs'),express=require('express');
const dir=fs.mkdtempSync(require('os').tmpdir()+'/cancel-');
const app=express();app.use(express.json());
let fail=false;
require('../modules/returns/cancellations')(app,async(url,opt)=>{
 assert(!opt.method);
 if(url.endsWith('/inventory_locations'))return {inventory_locations:[{location:'C0514'}]};
 if(fail)throw Error();
 const q=new URL(url,'https://example.org').searchParams;
 assert(q.get('updated_at_start'));
 return {orders:Array.from({length:5},(_,i)=>({order_number:'order'+i,order_status:q.get('order_status'),items:[{product_id:'a',warehouse_location:'S723'}]}))};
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
 assert.deepEqual((await call(url+'/shelves')).shelves,['C0514']);
 await call(url,{reason,done,version:0,archive:true},400);
 await call(url,{reason,done,version:0});
 assert.equal((await call('/fetch',{})).added,0);
 assert.equal((await call()).rows[reason].reason,reason);
 await call(url,{reason,done:done.fill(true),version:1});
 await call(url,{reason,done,version:2,archive:true});
 }
 await call('/fetch',{});assert((await call()).rows.every(r=>r.archived));
 fail=true;const before=await call();await call('/fetch',{},502);assert.deepEqual(await call(),before);
 console.log('Cancellation tests passed');
 }finally{server.close();fs.rmSync(dir,{recursive:true})}
});
