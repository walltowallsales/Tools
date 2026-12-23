const express = require('express');
const multer = require('multer');
const PDFDocument = require('pdfkit');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;
const SC_BASE = (process.env.SELLERCHAMP_BASE_URL || 'https://app.sellerchamp.com').replace(/\/$/,'');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const DB_FILE = path.join(DATA_DIR, 'returns.json');
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
if (!fs.existsSync(DB_FILE)) fs.writeFileSync(DB_FILE, '[]');

app.use(express.json({ limit: '4mb' }));
app.use(express.urlencoded({ extended: true }));
app.use('/api', (req,res,next)=>{res.setHeader('Cache-Control','no-store');next();});
app.use(express.static(path.join(__dirname, 'public')));

const readDb = () => { try { return JSON.parse(fs.readFileSync(DB_FILE, 'utf8') || '[]'); } catch { return []; } };
const writeDb = rows => { const tmp = DB_FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(rows, null, 2)); fs.renameSync(tmp, DB_FILE); };
const now = () => new Date().toISOString();
const sleep = ms => new Promise(resolve=>setTimeout(resolve,ms));
const digits = s => String(s || '').replace(/\D/g, '');
const formatOrder = s => { const d = digits(s); return d.length === 12 ? `${d.slice(0,2)}-${d.slice(2,7)}-${d.slice(7,12)}` : String(s || '').trim(); };
const AUTH_COOKIE = 'sc_returns_auth';
const AUTH_MAX_AGE = 30 * 24 * 60 * 60; // 30 days on this browser/device
function parseCookies(req){
  const out={}; String(req.headers.cookie||'').split(';').forEach(part=>{ const i=part.indexOf('='); if(i>0) out[decodeURIComponent(part.slice(0,i).trim())]=decodeURIComponent(part.slice(i+1).trim()); }); return out;
}
function authSecret(){ return process.env.APP_PIN || ''; }
function makeAuthToken(){
  const exp=Math.floor(Date.now()/1000)+AUTH_MAX_AGE;
  const payload=String(exp);
  const sig=crypto.createHmac('sha256',authSecret()).update(payload).digest('hex');
  return `${payload}.${sig}`;
}
function authValid(req){
  if(!process.env.APP_PIN) return true;
  const tok=parseCookies(req)[AUTH_COOKIE]||'';
  const [exp,sig]=tok.split('.');
  if(!exp||!sig||Number(exp)<Math.floor(Date.now()/1000)) return false;
  const expected=crypto.createHmac('sha256',authSecret()).update(exp).digest('hex');
  try{return crypto.timingSafeEqual(Buffer.from(sig),Buffer.from(expected));}catch{return false;}
}
function requirePin(req,res,next){ if(authValid(req)) return next(); return res.status(401).json({error:'PIN required.',pin_required:true}); }
function photoSignature(returnId,index,filename){
  const secret=process.env.SELLERCHAMP_API_TOKEN || authSecret() || 'returns-photo';
  return crypto.createHmac('sha256',secret).update(`${returnId}|${index}|${filename}`).digest('hex');
}
function token(){ const t = process.env.SELLERCHAMP_API_TOKEN; if(!t) throw new Error('SELLERCHAMP_API_TOKEN is not configured.'); return t; }
async function sc(endpoint, options={}){
  const res = await fetch(SC_BASE + endpoint, { ...options, headers: { Token: token(), 'Content-Type':'application/json', ...(options.headers||{}) } });
  const text = await res.text(); let body = {}; try { body = text ? JSON.parse(text) : {}; } catch { body = { raw:text }; }
  if(!res.ok) throw new Error(body?.error || body?.message || `SellerChamp returned ${res.status}`);
  return body;
}
const first = (o,...keys) => { for(const k of keys) if(o && o[k] !== undefined && o[k] !== null && o[k] !== '') return o[k]; return null; };
const ebayUrl = p => { const id = first(p,'marketplace_id','ebay_item_id'); return id ? `https://www.ebay.com/itm/${encodeURIComponent(id)}` : (p?.marketplace_url || ''); };
const conditionName = v => {
  const raw=String(v??'').trim();
  const names={
    '1000':'New','1500':'New other (see details)','1750':'New with defects',
    '2000':'Certified refurbished','2010':'Excellent - Refurbished','2020':'Very Good - Refurbished',
    '2030':'Good - Refurbished','2500':'Seller refurbished','3000':'Used',
    '4000':'Very Good','5000':'Good','6000':'Acceptable','7000':'For parts or not working'
  };
  return names[raw] || raw || 'Unknown';
};
const sellerChampUrl = p => {
  if(!p?.sku) return 'https://app2.sellerchamp.com/products';
  const q=encodeURIComponent(p.sku);
  return `https://app2.sellerchamp.com/products?utf8=%E2%9C%93&listings_filter=all&product%5Bmarketplace_manually_removed%5D=false&product%5Bquery%5D=${q}&product%5Bquery_comparison%5D=&product%5Bquery_field%5D=&product%5Bstatus%5D=&product%5Bitem_condition%5D=all&per_page=50`;
};

app.get('/api/config', (req,res)=>res.json({pinRequired:!!process.env.APP_PIN, authenticated:authValid(req), duplicateReady:!!(process.env.SC_SHIP_FROM_ADDRESS_ID && process.env.SC_EBAY_TEMPLATE_ID && process.env.RETURN_APP_BASE_URL)}));
app.post('/api/pin', (req,res)=>{
  const ok=!process.env.APP_PIN || String(req.body.pin||'') === process.env.APP_PIN;
  if(ok && process.env.APP_PIN){
    res.setHeader('Set-Cookie',`${AUTH_COOKIE}=${encodeURIComponent(makeAuthToken())}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${AUTH_MAX_AGE}; Secure`);
  }
  res.json({ok});
});
app.get('/listing-photo/:returnId/:index', (req,res)=>{
  const r=readDb().find(x=>x.id===req.params.returnId); const i=Number(req.params.index);
  if(!r || !Number.isInteger(i) || i<0 || i>=r.photos.length) return res.status(404).send('Not found');
  const filename=path.basename(r.photos[i]); const expected=photoSignature(r.id,i,filename);
  const sig=String(req.query.sig||'');
  try{ if(!sig || !crypto.timingSafeEqual(Buffer.from(sig),Buffer.from(expected))) return res.status(403).send('Forbidden'); }catch{return res.status(403).send('Forbidden');}
  const file=path.join(UPLOAD_DIR,filename); if(!fs.existsSync(file)) return res.status(404).send('Not found');
  res.sendFile(file);
});
app.use('/api', requirePin);
app.use('/uploads', requirePin, express.static(UPLOAD_DIR));

app.get('/api/order/:orderNumber', async (req,res) => {
  try {
    const orderNumber = formatOrder(req.params.orderNumber);
    const found = await sc(`/api/orders?order_number=${encodeURIComponent(orderNumber)}&page=1&page_size=20`);
    const orders = found.orders || [];
    const order = orders.find(o=>o.order_number===orderNumber) || orders[0];
    if(!order) return res.status(404).json({error:'Order not found.'});
    const items = [];
    for(const item of (order.items || [])){
      let product = null;
      if(item.product_id){ try { product = (await sc(`/api/products/${item.product_id}`)).product; } catch {} }
      if(!product && item.sku){
        try {
          const p = await sc(`/api/products?sku=${encodeURIComponent(item.sku)}&marketplace_account_id=${encodeURIComponent(order.marketplace_account_id||'')}&page=1&page_size=20`);
          product = (p.products||[]).find(x=>x.sku===item.sku) || (p.products||[])[0] || null;
        } catch {}
      }
      if(product?.id){
        try{
          const full=await sc(`/api/products/${product.id}`);
          product=full.product||full||product;
        }catch{}
      }
      let inv = [];
      if(product?.id){ try { inv = (await sc(`/api/products/${product.id}/inventory_locations`)).inventory_locations || []; } catch {} }
      const location = item.warehouse_location || product?.item_location || product?.bin_location || inv?.[0]?.location || '';
      items.push({...item, product, inventory_locations:inv, location, sellerchamp_url:sellerChampUrl(product), ebay_url:ebayUrl(product)});
    }
    res.json({order:{...order,items}});
  } catch(e){ res.status(500).json({error:e.message}); }
});

const storage = multer.diskStorage({
  destination:(req,file,cb)=>cb(null,UPLOAD_DIR),
  filename:(req,file,cb)=>cb(null,`${Date.now()}-${crypto.randomUUID()}${path.extname(file.originalname||'').slice(0,8)||'.jpg'}`)
});
const upload = multer({storage, limits:{files:6,fileSize:12*1024*1024}, fileFilter:(req,file,cb)=>cb(null,/^image\//.test(file.mimetype))});

app.post('/api/returns', upload.array('photos',6), (req,res)=>{
  try {
    const incomingOrder=formatOrder(req.body.order_number);
    const db=readDb();
    const duplicate=db.find(r=>formatOrder(r.order_number)===incomingOrder);
    if(duplicate){
      for(const f of (req.files||[])){try{if(fs.existsSync(f.path))fs.unlinkSync(f.path)}catch{}}
      return res.status(409).json({error:`RETURN ALREADY PROCESSED — Order ${incomingOrder} already exists (${duplicate.status}).`,duplicate:{id:duplicate.id,status:duplicate.status,sku:duplicate.sku,location:duplicate.location,created_at:duplicate.created_at,archived_at:duplicate.archived_at||''}});
    }
    const record = {
      id:crypto.randomUUID(), created_at:now(), updated_at:now(), status:'awaiting_processing',
      order_number:incomingOrder, order_id:req.body.order_id||'', marketplace_account_id:req.body.marketplace_account_id||'', marketplace:req.body.marketplace||'',
      order_item_id:req.body.order_item_id||'', sku:req.body.sku||'', title:req.body.title||'', product_id:req.body.product_id||'', marketplace_id:req.body.marketplace_id||'',
      original_condition:req.body.original_condition||'', item_remarks:req.body.item_remarks||'', returned_qty:Number(req.body.returned_qty||1), location:req.body.location||'',
      notes:req.body.notes||'', disposition:req.body.disposition||'return_inventory', observed_condition:req.body.observed_condition||'',
      photos:(req.files||[]).map(f=>`/uploads/${f.filename}`), sellerchamp_url:req.body.sellerchamp_url||'', ebay_url:req.body.ebay_url||'',
      history:[{at:now(),action:'received',details:`Front of house chose ${req.body.disposition||'return_inventory'}`}]
    };
    db.push(record); writeDb(db);
    res.json({ok:true,record,pdf_url:`/api/returns/${record.id}/pdf`});
  } catch(e){ res.status(500).json({error:e.message}); }
});

app.get('/api/direct/search', async(req,res)=>{
  try{
    const type=String(req.query.type||'').toLowerCase(), q=String(req.query.q||'').trim();
    if(!q||!['upc','title'].includes(type))return res.status(400).json({error:'Enter a search value'});
    let products=[];
    if(type==='upc'){
      const found=await sc(`/api/products?upc=${encodeURIComponent(q)}&page=1&page_size=100`);
      products=found.products||[];
      if(!products.length){try{const f=await sc(`/api/products?query=${encodeURIComponent(q)}&page=1&page_size=100`);products=f.products||[]}catch{}}
      const digits=q.replace(/\D/g,'');
      products=products.filter(p=>String(p.upc||p.product_upc||p.barcode||'').replace(/\D/g,'')===digits || !String(p.upc||p.product_upc||p.barcode||''));
    }else{
      // Do not depend on a SellerChamp "title=" API filter. Search the product catalog
      // page-by-page and perform a case-insensitive title match here.
      const words=q.toLowerCase().split(/\s+/).filter(Boolean);
      for(let page=1;page<=20 && products.length<50;page++){
        const f=await sc(`/api/products?page=${page}&page_size=100`);
        const batch=f.products||[];
        products.push(...batch.filter(p=>{
          const title=String(p.title||'').toLowerCase();
          return words.every(w=>title.includes(w));
        }));
        if(batch.length<100)break;
      }
    }
    const results=products.slice(0,50).map(p=>({id:p.id,sku:p.sku||'',title:p.title||'',upc:p.upc||p.product_upc||p.barcode||'',item_condition:p.item_condition??'',ebay_item_condition_id:p.ebay_item_condition_id??p.item_condition_id??'',item_remarks:p.item_remarks||'',marketplace_status:String(p.marketplace_status||p.status||'unknown').toLowerCase()}));
    res.json({results});
  }catch(e){res.status(500).json({error:e.message})}
});
app.get('/api/direct/product/:productId', async(req,res)=>{
  try{
    let product; const full=await sc(`/api/products/${req.params.productId}`); product=full.product||full;
    let inv=[]; try{inv=(await sc(`/api/products/${product.id}/inventory_locations`)).inventory_locations||[]}catch{}
    const locations=inv.map(x=>({id:x.id,location:x.location||'',quantity_available:Number(x.quantity_available||0),priority:x.priority||1,delete_if_empty:x.delete_if_empty!==false}));
    res.json({product:{id:product.id,sku:product.sku,title:product.title||'',item_condition:product.item_condition??'',ebay_item_condition_id:product.ebay_item_condition_id??product.item_condition_id??'',item_remarks:product.item_remarks||'',reserve_quantity:Number(product.reserve_quantity||0),locations,quantity_on_hand:locations.reduce((n,x)=>n+x.quantity_available,0),marketplace_status:String(product.marketplace_status||product.status||'unknown').toLowerCase()}});
  }catch(e){res.status(500).json({error:e.message})}
});

app.get('/api/direct/sku/:sku', async(req,res)=>{
  try{
    const sku=String(req.params.sku||'').trim(); if(!sku)return res.status(400).json({error:'Enter a SKU'});
    const found=await sc(`/api/products?sku=${encodeURIComponent(sku)}&page=1&page_size=50`);
    let product=(found.products||[]).find(x=>String(x.sku).toLowerCase()===sku.toLowerCase())||(found.products||[])[0];
    if(!product)return res.status(404).json({error:'SKU not found in SellerChamp'});
    try{const full=await sc(`/api/products/${product.id}`);product=full.product||full||product}catch{}
    let inv=[]; try{inv=(await sc(`/api/products/${product.id}/inventory_locations`)).inventory_locations||[]}catch{}
    const locations=inv.map(x=>({id:x.id,location:x.location||'',quantity_available:Number(x.quantity_available||0),priority:x.priority||1,delete_if_empty:x.delete_if_empty!==false}));
    const qtyOnHand=locations.reduce((n,x)=>n+x.quantity_available,0);
    res.json({product:{id:product.id,sku:product.sku,title:product.title||'',item_condition:product.item_condition??'',ebay_item_condition_id:product.ebay_item_condition_id??product.item_condition_id??'',item_remarks:product.item_remarks||'',reserve_quantity:Number(product.reserve_quantity||0),reserve_quantity_location:product.reserve_quantity_location||'',locations,quantity_on_hand:qtyOnHand,marketplace_status:String(product.marketplace_status||product.status||'unknown').toLowerCase()}});
  }catch(e){res.status(500).json({error:e.message})}
});
app.post('/api/direct/product/:productId/activate', async(req,res)=>{
  try{
    const productId=req.params.productId;
    await sc(`/api/products/${productId}/relist`,{method:'POST'});
    const refreshed=await freshProduct(productId);
    res.json({ok:true,marketplace_status:String(refreshed.marketplace_status||refreshed.status||'unknown').toLowerCase()});
  }catch(e){res.status(500).json({error:e.message})}
});

app.post('/api/direct/product/:productId/quantity', async(req,res)=>{
  try{
    const productId=req.params.productId, loc=String(req.body.location||'').trim(), qty=Number(req.body.quantity);
    if(!loc)return res.status(400).json({error:'Location is required'});
    if(!Number.isFinite(qty)||qty<0)return res.status(400).json({error:'Enter a valid quantity of 0 or more'});
    const inv=(await sc(`/api/products/${productId}/inventory_locations`)).inventory_locations||[];
    const row=inv.find(x=>String(x.location||'').toLowerCase()===loc.toLowerCase());
    if(row) await sc(`/api/products/${productId}/inventory_locations/${row.id}`,{method:'PUT',body:JSON.stringify({inventory_location:{location:row.location,quantity_available:qty,delete_if_empty:row.delete_if_empty!==false,priority:row.priority||1}})});
    else await sc(`/api/products/${productId}/inventory_locations`,{method:'POST',body:JSON.stringify({inventory_location:{location:loc,quantity_available:qty,delete_if_empty:true,priority:1}})});
    res.json({ok:true,location:loc,quantity_available:qty});
  }catch(e){res.status(500).json({error:e.message})}
});

app.get('/api/returns/check-order/:orderNumber', (req,res)=>{
  const order=formatOrder(req.params.orderNumber);
  const r=readDb().find(x=>formatOrder(x.order_number)===order);
  res.json({exists:!!r,record:r?{id:r.id,status:r.status,sku:r.sku,title:r.title,location:r.location,created_at:r.created_at,archived_at:r.archived_at||''}:null});
});

app.get('/api/returns', (req,res)=>{
  const rows = readDb().filter(r=>req.query.all==='1' || !['completed','archived'].includes(r.status));
  rows.sort((a,b)=>(a.location||'').localeCompare(b.location||'',undefined,{numeric:true,sensitivity:'base'}) || a.created_at.localeCompare(b.created_at));
  res.json({returns:rows});
});

app.delete('/api/returns/:id/delete', (req,res)=>{
  try{
    const db=readDb(), r=db.find(x=>x.id===req.params.id);
    if(!r) return res.status(404).json({error:'Return not found'});
    if(['archived','completed'].includes(r.status)) return res.status(400).json({error:'Only records in Process Returns can be deleted here'});
    for(const photo of (r.photos||[])){
      const file=path.join(UPLOAD_DIR,path.basename(photo));
      try{if(fs.existsSync(file))fs.unlinkSync(file)}catch{}
    }
    writeDb(db.filter(x=>x.id!==req.params.id));
    res.json({ok:true});
  }catch(e){res.status(500).json({error:e.message})}
});

app.delete('/api/returns/archive/purge-older-than-60-days', (req,res)=>{
  try{
    const db=readDb(), cutoff=Date.now()-(60*24*60*60*1000);
    const doomed=db.filter(r=>r.status==='archived'&&r.archived_at&&new Date(r.archived_at).getTime()<cutoff);
    for(const r of doomed) for(const photo of (r.photos||[])){const file=path.join(UPLOAD_DIR,path.basename(photo));try{if(fs.existsSync(file))fs.unlinkSync(file)}catch{}}
    const ids=new Set(doomed.map(r=>r.id)); writeDb(db.filter(r=>!ids.has(r.id)));
    res.json({ok:true,deleted:doomed.length,cutoff:new Date(cutoff).toISOString()});
  }catch(e){res.status(500).json({error:e.message})}
});

app.delete('/api/returns/:id/archive-delete', (req,res)=>{
  try{
    const db=readDb(), r=db.find(x=>x.id===req.params.id);
    if(!r)return res.status(404).json({error:'Return not found'});
    if(r.status!=='archived')return res.status(400).json({error:'Only archived returns can be deleted here'});
    for(const photo of (r.photos||[])){const file=path.join(UPLOAD_DIR,path.basename(photo));try{if(fs.existsSync(file))fs.unlinkSync(file)}catch{}}
    writeDb(db.filter(x=>x.id!==req.params.id));
    res.json({ok:true});
  }catch(e){res.status(500).json({error:e.message})}
});
app.post('/api/returns/:id/restore-to-process', (req,res)=>{
  try{
    const db=readDb(), r=db.find(x=>x.id===req.params.id);
    if(!r)return res.status(404).json({error:'Return not found'});
    if(r.status!=='archived')return res.status(400).json({error:'Only archived returns can be moved back'});
    r.status='awaiting_processing'; r.updated_at=now(); r.archived_at='';
    r.history=r.history||[]; r.history.push({at:now(),action:'restored_to_process',details:'Moved from Archived back to Process Returns'});
    writeDb(db); res.json({ok:true});
  }catch(e){res.status(500).json({error:e.message})}
});

app.get('/api/returns/:id', (req,res)=>{ const r=readDb().find(x=>x.id===req.params.id); if(!r) return res.status(404).json({error:'Return not found'}); res.json({return:r}); });

function pdfText(doc,label,value){ doc.font('Helvetica-Bold').text(label,{continued:true}); doc.font('Helvetica').text(` ${value||''}`); }
function pdfUnderlinedText(doc,label,value){
  const y=doc.y, x=doc.x, text=`${label} ${value||''}`;
  doc.font('Helvetica').text(text);
  const w=Math.min(doc.widthOfString(text),540);
  doc.moveTo(x,y+doc.currentLineHeight()).lineTo(x+w,y+doc.currentLineHeight()).stroke();
}
app.get('/api/returns/:id/pdf', (req,res)=>{
  const r = readDb().find(x=>x.id===req.params.id); if(!r) return res.status(404).send('Return not found');
  res.setHeader('Content-Type','application/pdf'); res.setHeader('Content-Disposition',`inline; filename="return-${r.order_number||r.id}.pdf"`);
  const doc = new PDFDocument({size:'LETTER',margin:36,bufferPages:true}); doc.pipe(res);
  // Keep the title on one line without using lineBreak:false, which changes PDFKit's text cursor.
  doc.font('Helvetica-Bold').fontSize(32).text('RETURN PROCESSING SHEET',36,36,{width:540,align:'center'});
  doc.x=36;
  doc.y=82;
  doc.x=36; doc.fontSize(20);
  pdfText(doc,'Order:',r.order_number);
  pdfText(doc,'SKU:',r.sku);
  doc.moveDown(1);
  pdfText(doc,'Title:',r.title);
  doc.fontSize(25); pdfText(doc,'Qty Returned:',r.returned_qty); doc.fontSize(20);
  const originalRemarks=String(r.item_remarks||'').trim();
  pdfText(doc,'Original Condition:',conditionName(r.original_condition)+(originalRemarks?' - '+originalRemarks:''));
  doc.moveDown(.6);
  doc.font('Helvetica-Bold').text(({return_inventory:'---> RETURN TO INVENTORY <---',reserve_inventory:'PUT IN RESERVE',duplicate_product:'CREATE A NEW ITEM'})[r.disposition] || r.disposition || '');
  doc.moveDown(.4);
  const noteText=[r.observed_condition,r.notes].filter(v=>String(v||'').trim()).join('\n\n')||'None';
  const noteLabel='Observations / Notes / Special Instructions';
  const noteWidth=520;
  doc.font('Helvetica-Bold');
  const labelHeight=doc.heightOfString(noteLabel,{width:noteWidth});
  doc.font('Helvetica');
  const noteHeight=doc.heightOfString(noteText,{width:noteWidth});
  const boxHeight=labelHeight+noteHeight+26;
  if(boxHeight<=720 && doc.y+boxHeight>756)doc.addPage();
  let boxY=doc.y;
  const framePage=()=>{
    const range=doc.bufferedPageRange(),current=range.start+range.count-1;
    doc.switchToPage(current-1);doc.rect(36,boxY,540,756-boxY).stroke();
    doc.switchToPage(current);boxY=36;
  };
  doc.on('pageAdded',framePage);
  doc.font('Helvetica-Bold').text(noteLabel,46,boxY+10,{width:noteWidth});
  doc.font('Helvetica').text(noteText,46,doc.y+6,{width:noteWidth});
  doc.removeListener('pageAdded',framePage);
  doc.rect(36,boxY,540,doc.y-boxY+10).stroke();
  doc.x=36;doc.y+=24;
  const files = r.photos.slice(0,6).map(p=>path.join(UPLOAD_DIR,path.basename(p))).filter(fs.existsSync);
  if(files.length){
    doc.font('Helvetica-Bold').text('Return Photos').moveDown(.3); let x=36, y=doc.y, w=168, h=120;
    files.forEach((f,i)=>{ if(i===3){ y+=h+12; x=36; } else if(i>0 && i!==3) x+=w+12; try{ doc.image(f,x,y,{fit:[w,h],align:'center',valign:'center'}); }catch{} });
    doc.y = y+h+16;
  }
  if(doc.y>650) doc.addPage();
  doc.moveDown(.5).fontSize(24).font('Helvetica-Bold').text('ITEM LOCATION',{align:'center'}); doc.fontSize(68).text(r.location||'NO LOCATION',{align:'center'}); doc.end();
});

async function getProductAndInventory(r){
  let product = null,detailLoaded=false;
  if(r.product_id) try { product=await freshProduct(r.product_id);detailLoaded=true; } catch {}
  if(!product && r.sku){ const p=await sc(`/api/products?sku=${encodeURIComponent(r.sku)}&marketplace_account_id=${encodeURIComponent(r.marketplace_account_id||'')}&page=1&page_size=20`); const matches=(p.products||[]).filter(x=>String(x.sku||'').trim().toLowerCase()===String(r.sku).trim().toLowerCase());if(matches.length!==1)throw Error('Could not identify one exact SellerChamp product for this SKU. Review the Product ID.');product=matches[0]; }
  if(!product) throw new Error('Could not find matching SellerChamp product.');
  if(!detailLoaded)product=await freshProduct(product.id);
  const inventoryData=await sc(`/api/products/${product.id}/inventory_locations`);
  if(!Array.isArray(inventoryData.inventory_locations))throw Error('SellerChamp did not return the current inventory locations. No update was made.');
  const inv=inventoryData.inventory_locations;
  return {product,inv};
}
app.get('/api/returns/:id/inventory', async(req,res)=>{ try{
  const r=readDb().find(x=>x.id===req.params.id);
  if(!r)return res.status(404).json({error:'Return not found'});
  const data=await getProductAndInventory(r);
  const locationTotal=(data.inv||[]).reduce((n,x)=>n+Number(x.quantity_available||0),0);
  const rawTotal=first(data.product,'quantity_on_hand','quantity','inventory_quantity','available_quantity');
  const quantity_on_hand=(rawTotal!==null && Number.isFinite(Number(rawTotal)))?Number(rawTotal):locationTotal;
  res.json({...data,quantity_on_hand});
}catch(e){res.status(500).json({error:e.message});} });

// Only expose field names, item identity and numeric inventory fields, never raw API payloads.
function reserveDiagnosticFields(value,prefix='',out=[],depth=0){
  if(depth>5||!value||typeof value!=='object')return out;
  for(const [key,v] of Object.entries(value)){
    if(/token|secret|password|authorization|cookie|email|address|phone/i.test(key))continue;
    const field=prefix?prefix+'.'+key:key;
    if(Array.isArray(v)){out.push({field,type:'array',length:v.length});continue;}
    if(v&&typeof v==='object'){reserveDiagnosticFields(v,field,out,depth+1);continue;}
    const row={field,type:v===null?'null':typeof v};
    if(/reserve|reserved|quantity|count|stock/i.test(key)&&v!==null&&v!==''&&Number.isFinite(Number(v)))row.value=Number(v);
    out.push(row);
  }
  return out;
}
app.get('/api/returns/:id/reserve-diagnostic',async(req,res)=>{
  const r=readDb().find(x=>x.id===req.params.id);
  if(!r)return res.status(404).json({error:'Return not found'});
  const checks=[];
  const inspect=async(label,url)=>{try{const data=await sc(url,{headers:{'Cache-Control':'no-cache'}});checks.push({lookup:label,ok:true,fields:reserveDiagnosticFields(data)});return data;}catch{checks.push({lookup:label,ok:false,error:'SellerChamp request failed'});return null;}};
  let id=r.product_id;
  const list=await inspect('SKU search',`/api/products?sku=${encodeURIComponent(r.sku||'')}&page=1&page_size=50`);
  const matches=(list?.products||[]).filter(x=>String(x.sku||'').toLowerCase()===String(r.sku||'').toLowerCase());
  checks.push({lookup:'Exact SKU matches',matches:matches.map(x=>({id:x.id,fields:reserveDiagnosticFields(x)}))});
  if(!id&&matches.length===1)id=matches[0].id;
  if(id){
    await inspect('Product JSON detail',`/api/products/${encodeURIComponent(id)}.json`);
    await inspect('Product detail',`/api/products/${encodeURIComponent(id)}`);
    const locations=await inspect('Product locations',`/api/products/${encodeURIComponent(id)}/inventory_locations`);
    const names=[...new Set([r.location,...(locations?.inventory_locations||[]).map(x=>x.location)].filter(Boolean))];
    for(const location of names.slice(0,5)){
      const data=await inspect('Catalog location '+location,`/api/master_product_inventory_locations/items?location=${encodeURIComponent(location)}&page=1&page_size=250`);
      if(data?.items){const rows=data.items.filter(x=>String(x.master_product_id||'')===String(id)||String(x.catalogue_sku||x.sku||'').toLowerCase()===String(r.sku||'').toLowerCase());checks.push({lookup:'Matching catalog rows',matches:rows.map(x=>({fields:reserveDiagnosticFields(x)}))});}
    }
  }
  res.json({version:'2.57',sku:r.sku,stored_product_id:r.product_id||null,checked_product_id:id||null,checks});
});

app.post('/api/returns/:id/archive-only',(req,res)=>{
  const db=readDb(), r=db.find(row=>row.id===req.params.id);
  if(!r)return res.status(404).json({error:'Return not found'});
  if(r.status!=='awaiting_processing'||r.processing_operation||r.inventory_result||r.reserve_result)
    return res.status(409).json({error:'Open this return to check its processing status before archiving.'});
  r.history ||= [];
  archiveRecord(r,'manual_archive','Archived from Warehouse without changing inventory.');
  writeDb(db);
  res.json({archived:true});
});
function archiveRecord(r, action, details){
  r.status='archived'; r.archived_at=now(); r.updated_at=now();
  r.history.push({at:now(),action,details});
}
async function freshProduct(productId){
  const endpoint=`/api/products/${encodeURIComponent(productId)}`;
  async function readProduct(url){
    const data=await sc(url,{headers:{'Cache-Control':'no-cache'}});
    const product=data.product||data;
    if(String(product?.id||'')!==String(productId))throw Error('SellerChamp did not return the requested Product detail.');
    return product;
  }
  function reserveCount(value){
    if(typeof value!=='number'&&(typeof value!=='string'||!value.trim()))return null;
    const count=Number(value);
    return Number.isSafeInteger(count)&&count>=0?count:null;
  }
  let product;
  try{
    product=await readProduct(endpoint);
  }catch{
    product=await readProduct(endpoint+'.json');
    return {...product,reserve_quantity:reserveCount(product.reserve_quantity)};
  }
  // An empty response is ambiguous. Only allow a manual zero after two good detail reads.
  function empty(p){
    return (p.reserve_quantity == null || p.reserve_quantity === '') &&
      !p.reserve_quantity_location && !!p.sku && reserveCount(p.quantity_available)!==null;
  }
  let allowZero=false;
  let count=reserveCount(product.reserve_quantity);
  if(count===null){
    try{
      const alternate=await readProduct(endpoint+'.json');
      allowZero=empty(product)&&empty(alternate)&&product.sku===alternate.sku;
      count=reserveCount(alternate.reserve_quantity);
      if(count!==null)return {...product,reserve_quantity:count,
        reserve_quantity_location:alternate.reserve_quantity_location};
    }catch{}
  }
  return {...product,reserve_quantity:count,can_confirm_empty:allowZero};
}
async function addAtLocation(product, inv, loc, qty){
  const row = inv.find(x=>String(x.location).toLowerCase()===String(loc).toLowerCase());
  if(row) return sc(`/api/products/${product.id}/inventory_locations/${row.id}`,{method:'PUT',body:JSON.stringify({inventory_location:{location:row.location,quantity_available:Number(row.quantity_available||0)+qty,delete_if_empty:row.delete_if_empty!==false,priority:row.priority||1}})});
  return sc(`/api/products/${product.id}/inventory_locations`,{method:'POST',body:JSON.stringify({inventory_location:{location:loc,quantity_available:qty,delete_if_empty:true,priority:1}})});
}
async function cleanupZeroLocationsAfterMove(product, keepLocation){
  const inv=(await sc(`/api/products/${product.id}/inventory_locations`)).inventory_locations||[];
  const updated=[], failed=[];
  for(const row of inv){
    if(String(row.location||'').toLowerCase()===String(keepLocation||'').toLowerCase()) continue;
    if(Number(row.quantity_available||0)!==0) continue;
    try{
      // Do not attempt to remove the location. Only mark an empty location so SellerChamp
      // may remove it later if/when its own delete-if-empty behavior is triggered.
      await sc(`/api/products/${product.id}/inventory_locations/${row.id}`,{
        method:'PUT',
        body:JSON.stringify({inventory_location:{
          location:row.location,
          quantity_available:0,
          delete_if_empty:true,
          priority:row.priority||1
        }})
      });
      updated.push(row.location||'');
    }catch{failed.push(row.location||'')}
  }
  return {removed:[],failed,results:updated.map(location=>({location,method:'delete_if_empty set to true',removed:false})),delete_if_empty_updated:updated};
}

app.get('/api/returns/:id/listing-status', async(req,res)=>{
  try{
    const r=readDb().find(x=>x.id===req.params.id); if(!r)return res.status(404).json({error:'Return not found'});
    const {product}=await getProductAndInventory(r);
    const refreshed=await freshProduct(product.id);
    res.json({marketplace_status:String(refreshed.marketplace_status||product.marketplace_status||'unknown').toLowerCase(),product_id:product.id,ebay_url:ebayUrl(refreshed)||r.ebay_url||''});
  }catch(e){res.status(500).json({error:e.message})}
});

const processVerifiedReturn=require('./verified-return')({readDb,writeDb,getProductAndInventory,freshProduct,sc,archiveRecord,sleep,now});
for(const [route,mode] of [['add-inventory','normal'],['add-reserve','reserve']]){
 app.post('/api/returns/:id/'+route,async(req,res)=>{try{res.json(await processVerifiedReturn(req.params.id,mode,req.body))}catch(e){res.status(409).json({error:e.message})}});
}
app.post('/api/returns/:id/set-inventory-quantity', async(req,res)=>{
  try{
    const db=readDb(), r=db.find(x=>x.id===req.params.id); if(!r)return res.status(404).json({error:'Return not found'});
    const qty=Number(req.body.quantity);
    if(!Number.isFinite(qty)||qty<0)return res.status(400).json({error:'Enter a valid quantity of 0 or more.'});
    const {product,inv}=await getProductAndInventory(r), loc=req.body.location||r.location;
    const row=inv.find(x=>String(x.location).toLowerCase()===String(loc).toLowerCase());
    if(row) await sc(`/api/products/${product.id}/inventory_locations/${row.id}`,{method:'PUT',body:JSON.stringify({inventory_location:{location:row.location,quantity_available:qty,delete_if_empty:row.delete_if_empty!==false,priority:row.priority||1}})});
    else await sc(`/api/products/${product.id}/inventory_locations`,{method:'POST',body:JSON.stringify({inventory_location:{location:loc,quantity_available:qty,delete_if_empty:true,priority:1}})});
    r.updated_at=now(); r.history=r.history||[]; r.history.push({at:now(),action:'inventory_quantity_corrected',details:`Set ${loc} quantity to ${qty}`}); writeDb(db);
    res.json({ok:true,quantity_available:qty,location:loc});
  }catch(e){res.status(500).json({error:e.message})}
});

app.post('/api/returns/:id/archive-active',async(req,res)=>{try{res.json(await processVerifiedReturn(req.params.id,'normal'))}catch(e){res.status(409).json({error:e.message})}});
app.post('/api/returns/:id/relist-and-archive', async(req,res)=>{
  try{
    const db=readDb(), idx=db.findIndex(x=>x.id===req.params.id); if(idx<0)return res.status(404).json({error:'Return not found'});
    const r=db[idx]; if(r.status!=='inventory_added_pending_listing') return res.status(409).json({error:'Inventory must be added before relisting.'});
    const {product}=await getProductAndInventory(r);

    // SellerChamp's own UI queues a relist and explicitly says it may take a few minutes.
    // Submit the same documented bulk relist request. A successful API response means the
    // relist was accepted/queued; it does NOT mean marketplace_status changes immediately.
    let relistResponse;
    try{
      relistResponse=await sc('/api/products/bulk_update',{
        method:'PUT',
        body:JSON.stringify({products:[{id:product.id}],relist:true})
      });
    }catch(e){
      r.updated_at=now(); r.history=r.history||[];
      r.history.push({at:now(),action:'relist_api_error',details:String(e.message||e)});
      writeDb(db);
      return res.status(502).json({error:`SellerChamp rejected the relist request: ${e.message||e}. The return was NOT archived.`});
    }

    let immediateStatus='unknown';
    try{
      const refreshed=await freshProduct(product.id);
      immediateStatus=String(refreshed?.marketplace_status||refreshed?.status||'unknown').toLowerCase();
    }catch{}

    archiveRecord(r,'relist_queued_and_archived',`SellerChamp accepted the relist queue request for ${r.sku}. Immediate status: ${immediateStatus}. SellerChamp notes relisting may take a few minutes.`);
    writeDb(db);
    res.json({ok:true,relist_queued:true,marketplace_status:immediateStatus,archived:true,sku:r.sku||'',sellerchamp_response:relistResponse});
  }catch(e){res.status(500).json({error:e.message});}
});
app.post('/api/returns/:id/archive-inactive',async(req,res)=>{try{res.json(await processVerifiedReturn(req.params.id,'normal'))}catch(e){res.status(409).json({error:e.message})}});
app.post('/api/returns/:id/set-reserve-quantities', async(req,res)=>{
  try{
    const db=readDb(), r=db.find(x=>x.id===req.params.id); if(!r)return res.status(404).json({error:'Return not found'});
    if(r.status!=='reserve_added_pending_review')return res.status(409).json({error:'Reserve inventory must be added first.'});
    const {product,inv}=await getProductAndInventory(r), loc=req.body.location||r.reserve_result?.location||r.location;
    const onHand=Math.max(0,Number(req.body.quantity_available||0)), reserve=Math.max(0,Number(req.body.reserve_quantity||0));
    const row=inv.find(x=>String(x.location||'').toLowerCase()===String(loc||'').toLowerCase());
    if(row) await sc(`/api/products/${product.id}/inventory_locations/${row.id}`,{method:'PUT',body:JSON.stringify({inventory_location:{location:loc,quantity_available:onHand,delete_if_empty:true,priority:row.priority||1}})});
    else await sc(`/api/products/${product.id}/inventory_locations`,{method:'POST',body:JSON.stringify({inventory_location:{location:loc,quantity_available:onHand,delete_if_empty:true,priority:1}})});
    await sc(`/api/products/${product.id}`,{method:'PUT',body:JSON.stringify({product:{reserve_quantity:reserve,reserve_quantity_location:loc}})});
    const verifyInv=(await sc(`/api/products/${product.id}/inventory_locations`)).inventory_locations||[];
    const verifyRow=verifyInv.find(x=>String(x.location||'').toLowerCase()===String(loc||'').toLowerCase());
    const verifyProduct=await freshProduct(product.id);
    const actualOnHand=Number(verifyRow?.quantity_available||0), actualReserve=Number(verifyProduct?.reserve_quantity||0);
    r.reserve_result={...(r.reserve_result||{}),location:loc,quantity_available:actualOnHand,reserve_quantity:actualReserve};
    r.updated_at=now(); r.history.push({at:now(),action:'reserve_quantities_corrected',details:`Set on hand to ${actualOnHand}; reserve to ${actualReserve}`}); writeDb(db);
    res.json({ok:true,location:loc,quantity_available:actualOnHand,reserve_quantity:actualReserve});
  }catch(e){res.status(500).json({error:e.message});}
});

app.post('/api/returns/:id/archive-reserve',async(req,res)=>{try{res.json(await processVerifiedReturn(req.params.id,'reserve'))}catch(e){res.status(409).json({error:e.message})}});
app.post('/api/returns/:id/duplicate', async(req,res)=>{
  try{
    const db=readDb(), idx=db.findIndex(x=>x.id===req.params.id); if(idx<0)return res.status(404).json({error:'Return not found'}); const r=db[idx];
    if(r.status!=='awaiting_processing'||r.processing_operation||r.inventory_result||r.reserve_result)
      return res.status(409).json({error:'This return is no longer available for a new listing.'});
    const {product}=await getProductAndInventory(r);
    if(readDb().find(x=>x.id===r.id)?.status!=='awaiting_processing')throw Error('Return status changed. Reopen it.');
    const ship=process.env.SC_SHIP_FROM_ADDRESS_ID, template=process.env.SC_EBAY_TEMPLATE_ID, base=String(process.env.RETURN_APP_BASE_URL||'').replace(/\/$/,'');
    if(!ship||!template||!base) throw new Error('Duplicate listing setup is incomplete. Configure SC_SHIP_FROM_ADDRESS_ID, SC_EBAY_TEMPLATE_ID, and RETURN_APP_BASE_URL in Render.');
    const newSku=String(req.body.sku||'').trim(); if(!newSku) throw new Error('New SKU is required.');
    const attrs={sku:newSku,title:req.body.title||product.title,quantity:Number(req.body.qty||r.returned_qty||1),item_condition:req.body.item_condition||'good',item_remarks:req.body.item_remarks||r.notes||product.item_remarks||'',retail_price:Number(req.body.retail_price||product.retail_price||0),item_location:req.body.location||r.location,description:product.description||'',brand:product.brand||'',mpn:product.mpn||'',upc:product.upc||'',item_category:product.item_category||'',item_category_id:product.item_category_id||'',listing_format:product.listing_format||'fixed_price',listing_duration:product.listing_duration||'gtc',weight_in_pounds:product.weight_in_pounds||0,package_dimensions_length:product.package_dimensions_length||0,package_dimensions_width:product.package_dimensions_width||0,package_dimensions_height:product.package_dimensions_height||0,image_urls:r.photos.map((p,i)=>`${base}/listing-photo/${encodeURIComponent(r.id)}/${i}?sig=${photoSignature(r.id,i,path.basename(p))}`)};
    const payload={manifest:{name:`Return ${r.order_number} ${newSku}`,marketplace_account_id:r.marketplace_account_id,ship_from_address_id:ship,template_id:template,auto_submit:true,product_listings_attributes:[attrs]}};
    const created=await sc('/api/manifests',{method:'POST',body:JSON.stringify(payload)});
    r.duplicate_result=created; archiveRecord(r,'duplicated',`Created new listing SKU ${newSku}`); writeDb(db); res.json({ok:true,archived:true,result:created});
  }catch(e){res.status(500).json({error:e.message});}
});

app.listen(PORT,()=>console.log(`SellerChamp Returns listening on ${PORT}`));
