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
   const since=Date.now()-30*86400000, fresh=new Map();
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
   save({checked:new Date().toISOString(),rows:rows.concat(db.rows)});
   res.json({added:rows.length});
  }catch{res.status(502).json({error:'Could not complete the SellerChamp scan. No cancellations imported. Try again.'});}
  finally{fetching=false;}
 });
 app.get(route+'/:id/shelves',async(req,res)=>{
  const row=db.rows.find(r=>r.id===req.params.id);
  if(!row)return res.sendStatus(404);
  const shelves=[];
  for(const i of row.items){
   try{
    if(!i.product)throw Error();
    const data=await get('/api/products/'+encodeURIComponent(i.product)+'/inventory_locations');
    shelves.push(data.inventory_locations.map(x=>x.location).filter(Boolean).join(', ')||'No shelf assigned');
   }catch{shelves.push('Unavailable');}
  }
  res.json({shelves});
 });
 app.post(route+'/:id', (req,res)=>{
  const row=db.rows.find(r=>r.id===req.params.id);
  const {reason,done,version,archive}=req.body||{};
  if(!row||row.archived||version!==row.version)return res.status(409).json({error:'Record changed. Reopen Cancellations.'});
  if(!Number.isInteger(reason)||!reasons[reason]||!Array.isArray(done)||done.length!==reasons[reason].length-1||done.some(v=>typeof v!=='boolean')||
    (archive&&(!done.every(Boolean)||row.reason!==reason||!row.done.every(Boolean))))return res.status(400).json({error:'Complete the checklist first.'});
  const updated={...row,reason,done,version:version+1,archived:archive?new Date().toISOString():null};
  save({...db,rows:db.rows.map(r=>r===row?updated:r)});
  res.json(updated);
 });
};
