'use strict';
const assert=require('assert/strict'),express=require('express'),fs=require('fs'),os=require('os'),path=require('path'),{spawn}=require('child_process');
(async()=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'returns-endpoints-'));let qty=3,reserve=7,writes=0;fs.writeFileSync(path.join(dir,'returns.json'),JSON.stringify(['a','b','c','d','e'].map(id=>({id,product_id:'p',sku:'TEST',title:'Pump',created_at:new Date().toISOString(),location:'A1',returned_qty:2,history:[],photos:[],status:'awaiting_processing'}))));const mock=express();mock.use(express.json());mock.get('/api/products/p',(q,r)=>r.json({product:{id:'p',sku:'TEST',quantity_available:qty}}));mock.get('/api/products/p.json',(q,r)=>r.json({product:{id:'p',sku:'TEST',quantity_available:qty,reserve_quantity:reserve,marketplace_status:'active'}}));mock.get('/api/products/p/inventory_locations',(q,r)=>r.json({inventory_locations:[{id:'loc',location:'A1',quantity_available:qty}]}));mock.put('/api/products/p/inventory_locations/loc',(q,r)=>{writes++;qty=q.body.inventory_location.quantity_available;r.json({ok:true})});mock.put('/api/products/p',(q,r)=>{writes++;reserve=q.body.product.reserve_quantity;r.json({ok:true})});const upstream=mock.listen(0,'127.0.0.1');await new Promise(r=>upstream.once('listening',r));const dummy=express().listen(0);await new Promise(r=>dummy.once('listening',r));const port=dummy.address().port;await new Promise(r=>dummy.close(r));const child=spawn(process.execPath,['server.js'],{cwd:path.join(__dirname,'../modules/returns'),env:{...process.env,DATA_DIR:dir,PORT:String(port),APP_PIN:'',SELLERCHAMP_API_TOKEN:'test',SELLERCHAMP_BASE_URL:'http://127.0.0.1:'+upstream.address().port},stdio:['ignore','pipe','pipe']});let logs='';child.stderr.on('data',x=>logs+=x);
const api=async(p,body)=>{const r=await fetch('http://127.0.0.1:'+port+p,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});return {status:r.status,data:await r.json().catch(async()=>{throw Error('Non-JSON response for '+p+' status '+r.status+'; '+logs)})}};
try{let ready=false;for(let i=0;i<70;i++){try{await api('/api/config');ready=true;break}catch{await new Promise(r=>setTimeout(r,30))}}assert(ready,logs);assert.equal((await api("/api/returns/count/open")).data.count,5);for(const [id,route] of [['a','add-inventory'],['b','add-reserve']]){let out=await api(`/api/returns/${id}/${route}`,{qty:2,location:'A1'});assert.equal(out.status,200,JSON.stringify(out));assert(out.data.verified&&out.data.archived);const n=writes;out=await api(`/api/returns/${id}/${route}`,{qty:2,location:'A1'});assert.equal(writes,n);}
assert.equal(qty,7);assert.equal(reserve,9);const previous=writes;
assert.equal((await api('/api/returns/c/archive-only',{})).status,200);
assert.equal((await api('/api/returns/c/add-inventory',{qty:3})).status,409);
reserve=null;qty=56;
assert.equal((await api('/api/returns/d/add-reserve',{qty:3})).status,409);
assert.equal(writes,previous);
const first=await api('/api/returns/d/add-reserve',{qty:3,confirm_empty:true});
assert.equal(first.status,200,JSON.stringify(first));
assert.equal(qty,59);assert.equal(reserve,3);
await api('/api/returns/d/add-reserve',{qty:3,confirm_empty:true});
assert.equal(writes,previous+2);
reserve=0;
assert.equal((await api('/api/returns/e/add-reserve',{qty:3})).status,200);
assert.equal(reserve,3);assert.equal(qty,62);
assert.equal((await api("/api/returns/count/open")).data.count,0);const all=await api('/api/returns?all=1');assert(all.data.returns.every(x=>x.status==='archived'));const beforeArchive=writes;
const pending=[{id:'f',processing_operation:{mode:'reserve',location:'A1',product_id:'p',quantity_added:1,expected_quantity:62,expected_reserve:4,inventory_attempted:true,reserve_attempted:false,before_reserve:3}},{id:'g',reserve_result:{location:'A1'}},{id:'h',inventory_result:{location:'A1'}}];
fs.writeFileSync(path.join(dir,'returns.json'),JSON.stringify([...all.data.returns,...pending.map(row=>({...row,status:'verification_pending',product_id:'p',sku:'TEST',location:'A1',history:[],photos:[],created_at:new Date().toISOString()}))]));
assert.equal((await api('/api/returns/count/open')).data.count,3);
assert.equal((await api('/api/returns/f/archive-only',{})).status,409);
const check=await api('/api/returns/f/add-reserve',{recheck_only:true});
assert.equal(check.status,409,JSON.stringify(check));
for(const row of pending){
 const route='/api/returns/'+row.id+'/archive-only';
 for(let i=0;i<2;i++)assert.equal((await api(route,{already_handled:true})).status,200);
 const saved=JSON.parse(fs.readFileSync(path.join(dir,'returns.json'))).find(x=>x.id===row.id);
 assert.equal(saved.status,'archived');
 assert.equal(saved.history.filter(x=>x.action==='manual_archive').length,1);
 for(const key of Object.keys(row))assert.deepEqual(saved[key],row[key]);
}
assert.equal(writes,beforeArchive);
assert.equal((await api('/api/returns/count/open')).data.count,0);
console.log('Returns HTTP endpoints passed: server starts, normal/reserve verify and archive, replay no-ops, persisted records.');}finally{child.kill();upstream.close();fs.rmSync(dir,{recursive:true,force:true})}})().catch(e=>{console.error(e);process.exitCode=1});
