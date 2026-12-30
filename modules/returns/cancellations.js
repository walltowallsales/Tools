const fs=require('fs'),path=require('path'),crypto=require('crypto');
const reasons=[
 ['Buyer changed mind — Before picking','Verify inventory was restored in SellerChamp.'],
 ['Buyer changed mind — Already picked','Return the item to the shelf.','Verify inventory in SellerChamp.'],
 ['Buyer changed mind — Label printed','Verify the shipping label was voided.','Verify the order was cancelled in ShipStation.','Return the item to the shelf.','Verify inventory in SellerChamp.'],
 ['Incorrect shipping address — Repurchase expected','Verify the original order was cancelled.','Verify the item was relisted for repurchase.','Hold the item for the buyer to repurchase with the correct address.'],
 ['Out of stock — Inventory error','Verify SellerChamp inventory is zero.','Confirm the item is unavailable for sale to prevent accidental relisting.']
];
module.exports=function(app,sc,dir){
 const file=path.join(dir,'cancellations.json');
 let db=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{rows:[],checked:null};
 function save(next){
  fs.writeFileSync(file+'.tmp',JSON.stringify(next));
  fs.renameSync(file+'.tmp',file);
  db=next;
 }
 const route='/api/cancellations';
 const get=url=>sc(url,{signal:AbortSignal.timeout(20000)});
 app.get(route,(req,res)=>res.json({...db,reasons}));
 let fetching=false;
 app.post(route+'/fetch',async(req,res)=>{
  if(fetching)return res.status(409).json({error:'Already checking SellerChamp. Refresh shortly.'});
  fetching=true;
  try{
   const start=new Date(),day=start.getUTCDate();
   start.setUTCMonth(start.getUTCMonth()-6,1);
   const end=new Date(start);
   end.setUTCMonth(end.getUTCMonth()+1,0);
   start.setUTCDate(Math.min(day,end.getUTCDate()));
   const since=start.getTime(),fresh=new Map();
   for(const status of ['cancelled','canceled']){
    const seen=new Set();
    for(let page=1;;page++){
     const query=new URLSearchParams({order_status:status,updated_at_start:new Date(since).toISOString(),page,page_size:100});
     const data=await get('/api/orders?'+query);
     if(!Array.isArray(data.orders))throw Error();
     for(const o of data.orders){
      if(!/^cancelled$|^canceled$/i.test(String(o.order_status||o.status||'').trim()))throw Error();
      const date=o.cancelled_at||o.canceled_at;
      if(Date.parse(date||o.updated_at)<since)continue;
      if(!o.id&&!o.order_number)throw Error();
      const id=crypto.createHash('sha256').update(JSON.stringify([String(o.marketplace_account_id||''),String(o.order_number||o.id)])).digest('hex');
      fresh.set(id,{id,number:o.order_number||o.id,date,updated:o.updated_at,
       items:(o.items||[]).map(i=>({sku:i.sku,title:i.title,qty:i.quantity,original:i.warehouse_location,product:i.product_id}))});
     }
     if(!(data.pagination?.more??(data.orders.length===100)))break;
     const mark=JSON.stringify(data.orders.map(o=>o.id||o.order_number));
     if(!data.orders.length||seen.has(mark)||page>=100)throw Error();
     seen.add(mark);
    }
   }
   for(const r of db.rows)fresh.delete(r.id);
   const rows=Array.from(fresh.values(),r=>({...r,reason:null,done:[],version:0,archived:null}));
   save({sixMonths:true,checked:new Date().toISOString(),rows:rows.concat(db.rows)});
   res.json({added:rows.length});
  }catch{res.status(502).json({error:'Could not complete the SellerChamp scan. No cancellations imported. Try again.'});}
  finally{fetching=false;}
 });
 async function inventory(row){
  const result=[];
  for(const i of row.items){
   const info={shelf:'Unavailable',qty:null,verified:false};
   result.push(info);
   if(!i.product||!i.sku)continue;
   const url='/api/products/'+encodeURIComponent(i.product);
   try{
    const data=await get(url),p=data.product||data;
    if(String(p.id)!==String(i.product)||p.sku!==i.sku)continue;
    info.verified=true;
    if(/^\d+$/.test(String(p.quantity_available)))info.qty=Number(p.quantity_available);
    const rows=(await get(url+'/inventory_locations')).inventory_locations;
    if(!Array.isArray(rows))continue;
    info.shelf=rows.map(x=>(x.location||'Unnamed')+' ('+(x.quantity_available??'?')+')').join(', ')||'No shelf assigned';
    info.target=rows.length===1?rows[0].location:null;
    if(Number.isSafeInteger(info.qty)&&rows.every(x=>typeof x.location==='string'&&x.location.trim()&&/^\d+$/.test(String(x.quantity_available))&&Number.isSafeInteger(Number(x.quantity_available))))
     info.locations=rows.map(x=>({id:x.id,priority:x.priority||1,name:x.location.trim(),qty:Number(x.quantity_available)}));
    info.empty=info.qty===0&&rows.every(x=>x.quantity_available===0||x.quantity_available==='0');
   }catch{}
  }
  return result;
 }
 app.get(route+'/:id/shelves',async(req,res)=>{
  const row=db.rows.find(r=>r.id===req.params.id);
  if(!row)return res.sendStatus(404);
  res.json({inventory:await inventory(row),restocks:row.restocks||{}});
 });
 const busy=new Set();
 const correcting=new Set();
 app.post(route+'/:id/zero',async(req,res)=>{
  const row=db.rows.find(r=>r.id===req.params.id);
  const {index,version,name,id,before}=req.body||{};
  const item=Number.isInteger(index)&&row?.items[index];
  if(!item?.product||!id||!name||row.version!==version||row.reason!==4||row.archived||busy.has(row.id)||correcting.has(item.product))
   return res.status(409).json({error:'Reopen this pending inventory error before correcting stock.'});
  busy.add(row.id);correcting.add(item.product);
  try{
   const [info]=await inventory({items:[item]});
   const matches=info.locations?.filter(x=>x.name===name);
   const target=matches?.[0];
   if(matches?.length!==1||target.id!==id||target.qty!==before||before<=0)
    return res.status(409).json({error:'Shelf changed or unavailable. Check the latest count.'});
   const endpoint='/api/products/'+encodeURIComponent(item.product)+'/inventory_locations/'+encodeURIComponent(id);
   await sc(endpoint,{method:'PUT',signal:AbortSignal.timeout(20000),body:JSON.stringify({inventory_location:{
    location:name,quantity_available:0,priority:target.priority,delete_if_empty:false
   }})});
   const [after]=await inventory({items:[item]});
   if(!after.locations?.some(x=>x.id===id&&x.name===name&&x.qty===0))throw Error();
   const updated={...row,version:version+1,done:row.done.map(()=>false),corrections:[...(row.corrections||[]),{index,name,before,at:new Date().toISOString()}]};
   save({...db,rows:db.rows.map(r=>r===row?updated:r)});
   res.json(updated);
  }catch{res.status(502).json({error:'Correction unconfirmed. Recheck SellerChamp before trying again.'});}
  finally{busy.delete(row.id);correcting.delete(item.product);}
 });

 app.post(route+'/:id/restock',async(req,res)=>{
  const row=db.rows.find(r=>r.id===req.params.id);
  const {index,version,location,quantity}=req.body||{};
  const item=Number.isInteger(index)&&row?.items[index];
  const shelf=typeof location==='string'?location.trim():'';
  if(!item||!item.product||!item.sku||version!==row.version||busy.has(row.id)||row.reason===4||row.restocks?.[index])
   return res.status(409).json({error:'Stock action unavailable. Refresh and check this order.'});
  if(!shelf||!Number.isSafeInteger(quantity)||quantity<1||!(quantity<=Number(item.qty)))
   return res.status(400).json({error:'Enter a shelf and a quantity within the cancelled amount.'});
  busy.add(row.id);
  function record(state){
   const entry={state,shelf,quantity,at:new Date().toISOString()};
   const updated={...row,restocks:{...row.restocks,[index]:entry},version:row.version+1};
   save({...db,rows:db.rows.map(r=>r.id===row.id?updated:r)});
   return updated;
  }
  try{
   const [live]=await inventory({items:[item]});
   const {before,available}=req.body;
   const matches=live.locations?.filter(x=>x.name.toUpperCase()===shelf.toUpperCase());
   if(!matches||matches.length>1||available!==live.qty||before!==(matches[0]?.qty??0))
    return res.status(409).json({error:'Inventory changed or unavailable. Review the refreshed counts before adding.'});
   record('unconfirmed');
   const response=await fetch('http://127.0.0.1:3101/api/restock',{
    method:'POST',headers:{'Content-Type':'application/json','x-suite-internal':process.env.SUITE_INTERNAL_KEY||''},signal:AbortSignal.timeout(45000),
    body:JSON.stringify({mode:'legacy',before,available,productId:String(item.product),sku:item.sku,location:shelf,quantity})
   });
   const result=await response.json();
   if(response.status===409||response.status===400){
    save({...db,rows:db.rows.map(r=>r.id===row.id?row:r)});
    return res.status(409).json({error:result.error||'Recheck inventory.'});
   }
   if(!response.ok||!result.success||result.quantity!==quantity)throw Error();
   res.json(record('verified'));
  }catch{res.status(502).json({error:'Update unconfirmed. Refresh and verify SellerChamp before any further adjustment.'});}
  finally{busy.delete(row.id);}
 });
 app.post(route+'/:id', async(req,res)=>{
  const row=db.rows.find(r=>r.id===req.params.id);
  const {reason,done,version,archive}=req.body||{};
  if(!row||busy.has(row.id)||row.archived||version!==row.version)return res.status(409).json({error:'Record changed. Reopen Cancellations.'});
  if(!Number.isInteger(reason)||!reasons[reason]||!Array.isArray(done)||done.length!==reasons[reason].length-1||done.some(v=>typeof v!=='boolean')||
    (archive&&(!done.every(Boolean)||row.reason!==reason||!row.done.every(Boolean))))return res.status(400).json({error:'Complete the checklist first.'});
  if(archive&&(reason<=2||reason===4)){
   const live=await inventory(row);
   if(reason===4&&live.some(x=>x.qty!==0||!x.empty))return res.status(409).json({error:'Verify zero available and zero on every shelf before resolving this inventory error.'});
   if(reason!==4&&live.some(x=>x.qty===0))return res.status(409).json({error:'SellerChamp reports zero available. Review stock on this order, then recheck before resolving.'});
   if(!live.length||live.some(x=>x.qty===null))return res.status(409).json({error:'Cannot verify inventory. Check the product link and retry.'});
   if(busy.has(row.id)||!db.rows.includes(row))return res.status(409).json({error:'Order changed. Refresh and retry.'});
  }
  const updated={...row,reason,done,version:version+1,archived:archive?new Date().toISOString():null};
  try{save({...db,rows:db.rows.map(r=>r===row?updated:r)});}catch{return res.status(500).json({error:"Could not save checklist."});}
  res.json(updated);
 });
};
