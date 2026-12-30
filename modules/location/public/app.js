const $ = id => document.getElementById(id);
let currentProduct = null;
let cameraStream = null;
let detectorTimer = null;
let lookupState = 'item';

const state = {
  pin: sessionStorage.getItem('appPin') || '',
  rapid: localStorage.getItem('rapidMode') === '1',
  history: JSON.parse(localStorage.getItem('moveHistory') || '[]')
};

$('rapidMode').checked = state.rapid;
renderHistory();

function apiHeaders() { return state.pin ? { 'x-app-pin': state.pin } : {}; }
async function api(url, options={}) {
  const res = await fetch(url, { ...options, headers: { 'Content-Type':'application/json', ...apiHeaders(), ...(options.headers||{}) } });
  const data = await res.json().catch(()=>({}));
  if (!res.ok) {
    const detail = Array.isArray(data.details?.errors) ? data.details.errors.join(' ') : (data.details?.errors || data.details?.error || '');
    throw new Error([data.error, detail].filter(Boolean).join(' '));
  }
  return data;
}
function toast(msg,type='') { const t=$('toast'); t.textContent=msg; t.className=`toast ${type}`; clearTimeout(t._timer); t._timer=setTimeout(()=>t.className='toast hidden',3500); }
function busy(btn,on,label) { if(on){btn.dataset.old=btn.textContent;btn.textContent=label;btn.disabled=true}else{btn.textContent=btn.dataset.old||btn.textContent;btn.disabled=false} }

async function checkStatus(){
  try{
    const data=await api('/api/status');
    $('connection').textContent='SellerChamp connected'; if($('appVersion')) $('appVersion').textContent='v'+(data.version||'2.40.0'); $('connection').className='status ok'; $('pinCard').classList.add('hidden');
    showIndexStatus(data.search_index||{});
  }catch(e){
    $('connection').textContent=e.message.includes('PIN')?'PIN required':'Not connected'; $('connection').className='status bad';
    if(e.message.includes('PIN')) $('pinCard').classList.remove('hidden');
  }
}

function showIndexStatus(index){
  if(!$('indexStatus'))return;
  if(index.error){$('indexStatus').textContent=`Listing-title index failed: ${index.error} Tap Refresh Search to retry.`;return;}
  if(index.listing_index_ready===false){$('indexStatus').textContent=index.building?`Indexing SellerChamp titles… ${Number(index.count||0).toLocaleString()} Products, ${Number(index.indexed_listings||0).toLocaleString()} listings${index.rate_limited?' · waiting on SellerChamp rate limit':''}. Searches may be incomplete until finished.`:'Listing-title index is incomplete. Tap Refresh Search to retry.';return;}
  if(index.building){$('indexStatus').textContent=`Building fast search… ${Number(index.count||0).toLocaleString()} saved items available`;return;}
  if(index.count){
    const when=index.updated_at?new Date(index.updated_at).toLocaleString():'';
    $('indexStatus').textContent=`Fast search ready: ${Number(index.count).toLocaleString()} items${when?` • Updated ${when}`:''}`;
    return;
  }
  $('indexStatus').textContent=index.error?'Fast search unavailable; using live search.':'Preparing fast search…';
}

$('refreshIndex').onclick=async()=>{
  busy($('refreshIndex'),true,'Starting…');
  try{await api('/api/search-index/refresh',{method:'POST',body:'{}'});toast('Search refresh started. You can keep working.','success');setTimeout(checkStatus,1500);}
  catch(e){toast(e.message,'error');}
  finally{busy($('refreshIndex'),false);}
};

$('savePin').onclick=()=>{state.pin=$('pin').value.trim();sessionStorage.setItem('appPin',state.pin);checkStatus();};
$('lookup').addEventListener('keydown',e=>{ if(e.key==='Enter'){e.preventDefault();findItem();} });
$('findBtn').onclick=()=>findItem();
$('openProductBtn').onclick=()=>{const u=$('openProductBtn').dataset.url;if(u)window.open(u,'_blank','noopener');};
$('openBatchBtn').onclick=async()=>{
  const u=$('openBatchBtn').dataset.url;
  if(!u)return;
  const sku=currentProduct?.sku||currentProduct?.catalogue_sku||currentProduct?.upc||'';
  try{ if(sku && navigator.clipboard) await navigator.clipboard.writeText(sku); }catch{}
  window.open(u,'_blank','noopener');
};

async function findItem(forceFullLookup=false,selectedProductId=''){
  const code=$('lookup').value.trim(); if(!code) return toast('Scan or enter an item first.','error');
  ++matchGeneration; $('titleResults').classList.add('hidden');$('titleResults').innerHTML='';
  busy($('findBtn'),true,'Finding…');
  try{
    // The first pass checks Products only, so partial text never triggers the
    // much slower Batch/Manifest scan. A selected result uses the full lookup.
    const data=await api(`/api/lookup?code=${encodeURIComponent(code)}${selectedProductId?`&productId=${encodeURIComponent(selectedProductId)}`:''}${forceFullLookup?'':'&skipBatch=1'}`);
    if(data.choices)return renderTitleResults(data.choices);
    currentProduct=data.product; showProduct();
    if(state.rapid){ lookupState='destination'; $('toLocation').focus(); toast('Item found. Scan the destination location.'); }
  }catch(exactError){
    if(forceFullLookup){currentProduct=null;$('productCard').classList.add('hidden');toast(exactError.message,'error');return;}
    // If exact lookup did not find an item, search partial SKU, UPC, and title.
    try{
      const data=await api(`/api/item-search?q=${encodeURIComponent(code)}`);
      if(data.results?.length)renderTitleResults(data.results);
      else{
        // Preserve exact lookup for items that exist only in an unsubmitted Batch.
        const full=await api(`/api/lookup?code=${encodeURIComponent(code)}`);
        if(full.choices)return renderTitleResults(full.choices);
        currentProduct=full.product;showProduct();
        if(state.rapid){lookupState='destination';$('toLocation').focus();toast('Item found. Scan the destination location.');}
      }
    }catch(e){
      currentProduct=null;$('productCard').classList.add('hidden');toast(e.message||exactError.message,'error');
    }
  }finally{busy($('findBtn'),false);}
}

let matchGeneration=0;
function matchInfo(p,d,loading){
  const batch=p.source==='batch', id=batch?p.product_id:p.id;
  const safe=escapeHtml;
  const market=d?.market||'Channel unknown';
  const status=String(d?.status||'Unknown').trim().replace(/[_-]/g,' ').toUpperCase();
  const line=(label,value)=>'<small>'+safe(label)+' <b>'+safe(value)+'</b></small>';
  const chip=(color,text)=>'<b class="match-chip '+color+'">'+safe(text)+'</b>';
  const shelves=(p.locations||[]).map(x=>x.location).filter(Boolean).join(', ');
  const locationLine=(label,value)=>'<b class="match-location">'+safe(label)+': '+safe(value)+'</b>';
  let html=chip(batch?'batch':'product',batch?'BATCH':'PRODUCT');
  if(batch){
    html+=line('Batch:',p.manifest_name||p.manifest_id||'Unknown')+line('Batch status:',p.status||'Unknown')+
      line('Batch qty:',p.quantity_available??'Unknown')+locationLine('Batch location',shelves||'None recorded');
    if(!id)return html+line('No linked product.','Listing and reserve unknown');
    html+=line('Linked product:',d?.sku||id);
  }
  if(loading)return html+locationLine('Location','Checking…');
  const fallback=d?.detailShelves?.join(', ')||(!batch&&shelves);
  const label=batch?'Product location':'Location';
  if(d?.shelves?.length)html+=locationLine(label,d.shelves.join(' · '));
  else if(Array.isArray(d?.shelves))html+=locationLine(label,'No shelf assigned');
  else if(fallback)html+=locationLine('Last known '+label.toLowerCase(),fallback);
  else html+=locationLine(label,'Unavailable');
  const tone=status==='ACTIVE'?'active':['INACTIVE','ENDED'].includes(status)?'inactive':'neutral';
  html+=chip(tone,market+' · '+status);
  if(d?.reserve>0)html+=chip('reserved',d.reserve+' RESERVED');
  const qty=d?d.stock:p.quantity_available;
  html+=line(d?'On hand:':'Last known qty:',qty??'Unknown')+
    line('Reserve:',(d?.reserve??'Unknown')+(d?.reserveShelf?' at '+d.reserveShelf:''));
  if(!batch&&d?.stock===0&&d.shelves?.length===0)html+=chip('active','Out of stock · Add inventory');
  if(d?.condition)html+=line('Condition:',d.condition);
  if(d?.listing)html+=line('Listing ID:',d.listing);
  if(!d?.listing&&id)html+=line('Product ID:',id);
  return html;
}
async function renderTitleResults(results){
  const generation=++matchGeneration,box=$('titleResults');
  currentProduct=null;
  $('productCard').classList.add('hidden');
  box.innerHTML='<div class="title-results-head">'+results.length+(results.length===1?' match':' matches')+' · Choose Product to change stock, or Batch to review the original batch.</div>'+
    results.map((p,i)=>`<button type="button" class="title-result" data-i="${i}">
      ${p.image?`<img src="${escapeHtml(p.image)}" alt="">`:''}
      <span><strong>${escapeHtml(p.sku)}</strong><small>${escapeHtml(p.title||'Untitled item')}</small>
      <em>${escapeHtml(p.match_label||'Matching item')}${p.upc?' • UPC '+escapeHtml(p.upc):''}</em>
      <div class="match-info">${matchInfo(p,null,true)}</div>
      <em class="match-action">${p.source==='batch'?'Open SellerChamp Batch ↗':'Select Product →'}</em></span>
    </button>`).join('');
  box.classList.remove('hidden');
  const buttons=box.querySelectorAll('.title-result');
  buttons.forEach((btn,i)=>btn.onclick=()=>{
    const p=results[i];
    if(p.source==='batch'){
      if(!p.manifest_id)return toast('Batch link unavailable.','error');
      return window.open('https://app.sellerchamp.com/manifests/'+encodeURIComponent(p.manifest_id)+'?product_listing%5Bquery%5D='+encodeURIComponent(p.sku),'_blank','noopener');
    }
    if(!p.id)return toast('Missing product ID. Refresh search.','error');
    $('lookup').value=p.sku;
    return findItem(true,p.id);
  });
  const requests=new Map();
  let next=0;
  async function worker(){
    while(generation===matchGeneration&&next<results.length){
      const i=next++,p=results[i],id=p.source==='batch'?p.product_id:p.id;
      if(id&&!requests.has(id))requests.set(id,api('/api/match-details/'+encodeURIComponent(id)).catch(()=>null));
      const detail=await requests.get(id);
      if(generation===matchGeneration)buttons[i].querySelector('.match-info').innerHTML=matchInfo(p,detail,false);
    }
  }
  await Promise.all([worker(),worker()]);
}
function displayListingStatus(p){
  const badge=$('listingStatus');
  const market=String(p.marketplace_name||'').trim();
  const channel=/^ebay/i.test(market)?'eBay':market||'Marketplace';
  const status=String(p.marketplace_status||'').trim().toUpperCase().replace(/[_-]+/g,' ');
  const label=status||'UNKNOWN';
  badge.dataset.state=label;
  badge.textContent=channel+' listing status: '+label;
}
function showProduct(){
  displayListingStatus(currentProduct);
  const p=currentProduct; $('productCard').classList.remove('hidden');
  const sku=p.sku||p.catalogue_sku||p.upc||'—';
  $('sku').textContent=`SKU  ${sku}`;
  $('listingIdentity').textContent=p.workflow==='batch'?'':(p.marketplace_id?'Listing '+p.marketplace_id:'Product '+p.id)+' · On hand '+(p.quantity_available??'Unknown');
  $('title').textContent=p.title||'Untitled item';
  const productBtn=$('openProductBtn'), batchBtn=$('openBatchBtn');
  const skuForLink=p.sku||p.catalogue_sku||p.upc||'';
  productBtn.dataset.url=skuForLink?`https://app2.sellerchamp.com/products?product%5Bquery%5D=${encodeURIComponent(skuForLink)}`:'';
  batchBtn.dataset.url=p.sellerchamp_batch_url||'';
  batchBtn.disabled=!p.sellerchamp_batch_url;
  batchBtn.title=p.batch_found?(p.manifest_name?`Open batch: ${p.manifest_name}`:'Open originating SellerChamp batch'):'No originating batch was found';
  let bi=$('batchInfo');
  if(!bi){bi=document.createElement('div');bi.id='batchInfo';bi.style.cssText='margin-top:6px;font-size:.9rem;font-weight:700;';batchBtn.parentElement.appendChild(bi);}
  bi.textContent=p.batch_found?`Batch: ${p.manifest_name||p.manifest_id}`:p.batch_lookup_error?p.batch_lookup_error:p.batch_lookup_skipped?'Batch: not checked':'Batch: not found';
  let wi=$('workflowInfo');
  if(!wi){wi=document.createElement('div');wi.id='workflowInfo';wi.style.cssText='margin-top:4px;font-size:.82rem;font-weight:800;';bi.parentElement.appendChild(wi);}
  wi.textContent=p.workflow==='batch'?'WORKFLOW: UNSUBMITTED BATCH':'WORKFLOW: PRODUCTS';
  productBtn.disabled=!skuForLink;
  if(p.image){
    $('productImage').src=p.image;
    $('productImage').classList.remove('hidden');
    $('productImage').onerror=()=>{$('productImage').classList.add('hidden');};
  }else $('productImage').classList.add('hidden');

  const locations=Array.isArray(p.locations)?p.locations:[];
  const all=$('allLocations');
  if(!locations.length){
    all.innerHTML='<div class="location-empty">No inventory locations found.</div>';
  } else {
    all.innerHTML=locations.map((l,i)=>{
      const qty=Number(l.quantity_available||0);
      const canDelete=qty===0 && l.id && p.mode==='legacy';
      const isBatchWorkflow=p.workflow==='batch';
      const canUpdateQty=!isBatchWorkflow && l.id;
      const qtyButton=isBatchWorkflow
        ? `<button class="update-batch-qty" type="button">UPDATE QUANTITY<br><span class="batch-qty-sub">IN SELLERCHAMP</span></button>`
        : (canUpdateQty?`<button class="update-qty" type="button" data-location-index="${i}">Update Qty</button>`:'');
      return `<div class="location-row"><span class="location-name">${escapeHtml(l.location||'—')}</span><span class="location-actions"><span class="location-qty">Qty ${qty}</span>${qtyButton}${canDelete?`<button class="delete-zero" type="button" data-location-index="${i}">Delete Location</button>`:''}</span></div>`;
    }).join('');
    all.querySelectorAll('.update-batch-qty').forEach(btn=>{
      btn.onclick=()=>openBatchForManualUpdate();
    });
    all.querySelectorAll('.update-qty').forEach(btn=>{
      btn.onclick=()=>updateLocationQuantity(Number(btn.dataset.locationIndex));
    });
    all.querySelectorAll('.delete-zero').forEach(btn=>{
      btn.onclick=()=>deleteZeroLocation(Number(btn.dataset.locationIndex));
    });
  }

  const sel=$('fromLocation'); sel.innerHTML='';
  if(!locations.length){const o=new Option('No inventory location found','');sel.add(o);}
  locations.forEach((l,i)=>{const o=new Option(`${l.location} — Qty ${l.quantity_available}`,String(i));sel.add(o)});
  sel.value=locations.length?'0':''; updateSourceQty();
  $('moveAll').checked=true;$('partialQtyWrap').classList.add('hidden');$('toLocation').value='';
  const isBatchWorkflow=p.workflow==='batch';
  const empty=canRestock(p);
  $('moveSource').classList.toggle('hidden',empty);
  $('qtyControls').classList.toggle('hidden',empty);
  $('restockFields').classList.toggle('hidden',!empty);
  $('restockQty').value='1';
  if(empty&&!locations.length)all.textContent='Out of stock. Enter a shelf and quantity below.';
  $('moveAll').disabled=p.mode==='legacy' || isBatchWorkflow;
  $('moveBtn').disabled=false;
  if(isBatchWorkflow){
    $('moveAll').checked=true;
    $('qtyControls').title='Batch location changes must be made in SellerChamp.';
    $('moveBtn').innerHTML='BATCH MOVE DISABLED<br><span class="batch-open-sub">OPEN SELLERCHAMP BATCH INSTEAD</span>';
    $('moveBtn').classList.add('batch-open');
    toast(`Found in SellerChamp Batch${p.manifest_name?`: ${p.manifest_name}`:''}. Tap the button below to open that Batch in SellerChamp.`);
  }else{
    $('moveBtn').textContent=empty?'ADD TO INVENTORY':'MOVE ITEM';
    $('moveBtn').classList.remove('batch-open');
  }
  if(p.mode==='legacy'&&!isBatchWorkflow&&!empty&&!locations.length){
    all.textContent='No source shelf found. Check the listing ID and quantity. Search again to choose another record for this SKU.';
    $('moveSource').classList.add('hidden');
    $('qtyControls').classList.add('hidden');
    $('moveBtn').disabled=true;
    $('moveBtn').textContent='NO SHELF TO MOVE FROM';
  }
  if(p.mode==='legacy'){$('moveAll').checked=true;$('qtyControls').title='Partial transfers require Catalog Sync.';}
  else $('qtyControls').title='';

  // Warehouse flow: after an item is scanned/found, the next keystroke or
  // Bluetooth scanner input should go straight into New Location.
  requestAnimationFrame(()=>{
    $('toLocation').focus({preventScroll:true});
    try{$('toLocation').select();}catch{}
  });
}


function openBatchForManualUpdate(){
  if(!currentProduct)return toast('Find an item first.','error');
  const u=$('openBatchBtn')?.dataset?.url || '';
  const sku=currentProduct.sku||currentProduct.catalogue_sku||currentProduct.upc||'';
  try{if(sku && navigator.clipboard) navigator.clipboard.writeText(sku);}catch{}
  if(!u)return toast('SellerChamp Batch link is unavailable. Look the item up again.','error');
  window.open(u,'_blank','noopener');
}

let pendingQtyLocationIndex=null;

function closeQtyModal(){
  $('qtyModal').classList.add('hidden');
  pendingQtyLocationIndex=null;
}

function openQtyModal(index){
  if(!currentProduct || currentProduct.workflow==='batch') return toast('Batch quantities must be changed in SellerChamp.','error');
  const loc=(currentProduct.locations||[])[index];
  if(!loc || !loc.id) return toast('This location cannot be updated here.','error');
  pendingQtyLocationIndex=index;
  $('qtyModalLocation').textContent=`${loc.location} — Current quantity: ${Number(loc.quantity_available||0)}`;
  $('qtyModalInput').value=String(Number(loc.quantity_available||0));
  $('qtyModal').classList.remove('hidden');
  requestAnimationFrame(()=>{
    $('qtyModalInput').focus();
    try{$('qtyModalInput').select();}catch{}
  });
}

async function saveLocationQuantity(){
  const index=pendingQtyLocationIndex;
  if(index===null || !currentProduct)return;
  const loc=(currentProduct.locations||[])[index];
  if(!loc || !loc.id)return closeQtyModal();
  const qty=Number(String($('qtyModalInput').value).trim());
  if(!Number.isInteger(qty) || qty<0)return toast('Quantity must be a whole number of 0 or greater.','error');
  const oldQty=Number(loc.quantity_available||0);
  if(qty===oldQty){closeQtyModal();return toast('Quantity is already '+qty+'.');}
  busy($('qtyModalSave'),true,'Updating…');
  try{
    await api('/api/update-location-quantity',{method:'POST',body:JSON.stringify({
      mode:currentProduct.mode,productId:currentProduct.id,locationId:loc.id,
      location:loc.location,newQuantity:qty,sku:currentProduct.sku||currentProduct.catalogue_sku||currentProduct.upc||'',
      title:currentProduct.title||''
    })});
    const code=currentProduct.sku||currentProduct.catalogue_sku||currentProduct.upc||'';
    closeQtyModal();
    toast(`Quantity updated: ${loc.location} — Qty ${qty}`,'success');
    // Refresh directly. The old code called lookupItem(), which does not exist.
    // Using the normal lookup endpoint also keeps the fast Products-first path.
    if(code){
      const data=await api(`/api/lookup?code=${encodeURIComponent(code)}`);
      currentProduct=data.product;
      showProduct();
    }
  }catch(e){toast(e.message,'error');}
  finally{busy($('qtyModalSave'),false);}
}

async function updateLocationQuantity(index){
  openQtyModal(index);
}

$('qtyModalCancel').onclick=closeQtyModal;
$('qtyModalSave').onclick=saveLocationQuantity;
$('qtyModalInput').addEventListener('keydown',e=>{
  if(e.key==='Enter'){e.preventDefault();saveLocationQuantity();}
});

async function deleteZeroLocation(index){
  if(!currentProduct)return;
  const loc=currentProduct.locations[index];
  if(!loc || Number(loc.quantity_available||0)!==0 || !loc.id)return;
  const name=loc.location||'(blank location)';
  if(!window.confirm(`Delete the zero-quantity location "${name}" from this item?`))return;
  try{
    await api('/api/inventory-location',{
      method:'DELETE',
      body:JSON.stringify({productId:currentProduct.id,locationId:loc.id,sku:currentProduct.sku||currentProduct.catalogue_sku||'',title:currentProduct.title||''})
    });
    toast(`Deleted zero-quantity location: ${name}`,'success');
    const code=currentProduct.sku||currentProduct.catalogue_sku||currentProduct.upc||'';
    if(code){
      const data=await api(`/api/lookup?code=${encodeURIComponent(code)}`);
      currentProduct=data.product;
      showProduct();
    }
  }catch(e){toast(e.message,'error');}
}

$('fromLocation').onchange=updateSourceQty;
function selectedLocation(){const p=currentProduct;if(!p)return null;const i=Number($('fromLocation').value);return Number.isInteger(i)?p.locations[i]:null;}
function updateSourceQty(){const l=selectedLocation();$('sourceQty').textContent=l?`Available at this location: ${l.quantity_available}`:'';if(l)$('moveQty').max=l.quantity_available;}
$('moveAll').onchange=()=>{$('partialQtyWrap').classList.toggle('hidden',$('moveAll').checked);};

let locDebounce;
$('toLocation').addEventListener('input',()=>{clearTimeout(locDebounce);locDebounce=setTimeout(loadLocationSuggestions,220)});
$('toLocation').addEventListener('keydown',e=>{if(e.key==='Enter' && state.rapid){e.preventDefault();moveItem();}});
async function loadLocationSuggestions(){const q=$('toLocation').value.trim();if(!q)return;try{const d=await api(`/api/locations?q=${encodeURIComponent(q)}`);const list=$('locationSuggestions');list.innerHTML='';(d.locations||[]).forEach(x=>{const v=typeof x==='string'?x:(x.location||x.name||'');if(v)list.appendChild(new Option(v,v));});}catch{}}

$('moveBtn').onclick=moveItem;
function canRestock(p){
  return p.mode==='legacy' && p.workflow!=='batch' && p.quantity_available===0 &&
    (p.locations||[]).every(row=>row.quantity_available===0);
}
let addingStock=false;
async function restock(p){
  const location=$('toLocation').value.trim(),quantity=Number($('restockQty').value);
  if(!location)return toast('Enter or scan a shelf.','error');
  if(!Number.isSafeInteger(quantity)||quantity<1)return toast('Enter a positive whole quantity.','error');
  if(!window.confirm([p.title,p.marketplace_name,p.marketplace_id?'Listing '+p.marketplace_id:'Product '+p.id].filter(Boolean).join(' · ')+'\nAdd '+quantity+' of SKU '+p.sku+' to shelf '+location+'?'))return;
  addingStock=true;
  busy($('moveBtn'),true,'ADDING…');
  try{
    const result=await api('/api/restock',{method:'POST',body:JSON.stringify({mode:p.mode,productId:String(p.id),sku:p.sku,location,quantity})});
    if(!result.success)throw Error('Check SellerChamp before retrying.');
    if(currentProduct===p)clearForNext();
    toast('Added '+quantity+' of '+p.sku+' to '+result.location,'success');
    addHistory({sku:p.sku,title:p.title,from:'Out of stock',to:result.location,qty:quantity,time:new Date().toISOString()});
  }catch(e){window.alert(e.message||'Check SellerChamp before retrying.');}
  finally{addingStock=false;if(!currentProduct||currentProduct===p)busy($('moveBtn'),false);}
}
async function moveItem(){
  if(addingStock)return;
  if(currentProduct&&canRestock(currentProduct))return restock(currentProduct);
  if(!currentProduct)return toast('Find an item first.','error');
  if(currentProduct.mode==='batch'){
    openBatchForManualUpdate();
    return;
  } const source=selectedLocation(); if(!source)return toast('This item has no source location to move.','error');
  let destination=$('toLocation').value.trim(); if(!destination)return toast('Enter or scan the new location.','error');
  if(destination.length%2===0){
    const half=destination.slice(0,destination.length/2);
    if(half && destination===half+half){destination=half;$('toLocation').value=half;}
  }
  const all=$('moveAll').checked; const qty=all?source.quantity_available:Number($('moveQty').value);
  if(!all && (!Number.isInteger(qty)||qty<1||qty>source.quantity_available)) return toast('Enter a valid quantity to move.','error');
  busy($('moveBtn'),true,'MOVING…');
  try{
    const result=await api('/api/move',{method:'POST',body:JSON.stringify({mode:currentProduct.mode,productId:currentProduct.id,fromLocation:source.location,toLocation:destination,quantity:qty,allQuantity:all,sourceLocationId:source.id,manifestId:currentProduct.manifest_id||'',batchListingId:currentProduct.batch_listing_id||'',sku:currentProduct.sku||currentProduct.catalogue_sku||currentProduct.upc||'',title:currentProduct.title||''})});
    addHistory({sku:currentProduct.sku||currentProduct.catalogue_sku,title:currentProduct.title,from:source.location,to:destination,qty:all?source.quantity_available:qty,time:new Date().toISOString()});
    showMoveConfirmation({
      sku: currentProduct.sku||currentProduct.catalogue_sku||'Item',
      title: currentProduct.title||'',
      from: source.location,
      to: destination,
      qty: all?source.quantity_available:qty
    });
  }catch(e){toast(e.message,'error');}
  finally{busy($('moveBtn'),false);}
}

function showMoveConfirmation(m){
  $('confirmText').innerHTML=`<div><strong>SKU:</strong> ${escapeHtml(m.sku)}</div>${m.title?`<div class="confirm-title">${escapeHtml(m.title)}</div>`:''}<div class="confirm-route"><strong>${escapeHtml(m.from)}</strong> → <strong>${escapeHtml(m.to)}</strong></div><div>Quantity moved: <strong>${Number(m.qty||0)}</strong></div>`;
  $('moveConfirm').classList.remove('hidden');
  setTimeout(()=>$('confirmOk').focus(),0);
}
$('confirmOk').onclick=()=>{
  $('moveConfirm').classList.add('hidden');
  clearForNext();
  requestAnimationFrame(()=>$('lookup').focus({preventScroll:false}));
};

function clearForNext(){currentProduct=null;$('productCard').classList.add('hidden');$('lookup').value='';lookupState='item';$('lookup').focus();}
$('clearBtn').onclick=clearForNext;
$('rapidMode').onchange=()=>{state.rapid=$('rapidMode').checked;localStorage.setItem('rapidMode',state.rapid?'1':'0');if(state.rapid)toast('Rapid Move Mode on: scan item, then destination.');};

function addHistory(item){state.history.unshift(item);state.history=state.history.slice(0,30);localStorage.setItem('moveHistory',JSON.stringify(state.history));renderHistory();}
function renderHistory(){const h=$('history');if(!state.history.length){h.className='history empty';h.textContent='No moves yet.';return}h.className='history';h.innerHTML=state.history.map(x=>`<div class="history-item"><div class="history-top"><span>${escapeHtml(x.sku||'Item')}</span><span class="history-time">${new Date(x.time).toLocaleString()}</span></div><div class="history-route">${escapeHtml(x.from)} → <strong>${escapeHtml(x.to)}</strong> · Qty ${Number(x.qty||0)}</div></div>`).join('');}
function escapeHtml(s){return String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));}
$('clearHistory').onclick=()=>{state.history=[];localStorage.removeItem('moveHistory');renderHistory();};

checkStatus();$('lookup').focus();
setInterval(checkStatus,30000);

// Open the order's specific SellerChamp record for review. Never submit a move.
;(async()=>{
 const q=new URLSearchParams(location.search);
 if(!q.get('reviewProduct')||!q.get('sku'))return;
 state.rapid=false;
 document.getElementById("rapidMode").checked=false;
 $('lookup').value=q.get('sku');
 await findItem(true,q.get('reviewProduct'));
 if(currentProduct&&canRestock(currentProduct)){
   $('toLocation').value=q.get('shelf')||'';
   $('restockQty').value=q.get('qty')||'1';
   toast('Confirm physical stock and shelf before adding inventory.');
 }
})();
