const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)]; let currentOrder=null;
const esc=s=>String(s??'').replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
function formatOrder(v){const d=String(v).replace(/\D/g,'').slice(0,12);if(d.length<=2)return d;if(d.length<=7)return d.slice(0,2)+'-'+d.slice(2);return d.slice(0,2)+'-'+d.slice(2,7)+'-'+d.slice(7)}
async function api(url,opt={}){const r=await fetch(url,{cache:'no-store',...opt}),j=await r.json().catch(()=>({error:'Unexpected response'}));if(r.status===401&&j.pin_required){$('#pinGate').classList.remove('hidden');throw new Error('Enter the app PIN to continue.')}if(!r.ok)throw new Error(j.error||'Request failed');return j}
$('#orderInput').addEventListener('input',e=>e.target.value=formatOrder(e.target.value));

let orderSpeechRecognition=null;
$('#speakOrder').onclick=()=>{
  const SR=window.SpeechRecognition||window.webkitSpeechRecognition;
  if(!SR){alert('Direct voice recognition is not available in this browser. The number-pad entry will continue to work normally.');return;}
  const r=new SR(); orderSpeechRecognition=r; r.lang='en-US'; r.interimResults=false; r.maxAlternatives=3;
  $('#speakOrder').textContent='🎤 Listening…'; $('#cancelSpeakOrder').classList.remove('hidden');
  r.onresult=e=>{
    const spoken=Array.from(e.results[0]||[]).map(x=>x.transcript).join(' ');
    let d=String(spoken).replace(/\b(zero|oh)\b/gi,'0').replace(/\bone\b/gi,'1').replace(/\btwo\b/gi,'2').replace(/\bthree\b/gi,'3').replace(/\bfour\b/gi,'4').replace(/\bfive\b/gi,'5').replace(/\bsix\b/gi,'6').replace(/\bseven\b/gi,'7').replace(/\beight\b/gi,'8').replace(/\bnine\b/gi,'9').replace(/\D/g,'').slice(0,12);
    $('#orderInput').value=formatOrder(d);
    if(d.length!==12) $('#orderError').textContent='I heard '+d.length+' digits. Please check the order number before searching.';
  };
  r.onerror=e=>{if(e.error!=='aborted')$('#orderError').textContent='Voice recognition did not get the order number. Please try again or use the number pad.'};
  r.onend=()=>{$('#speakOrder').textContent='🎤 Speak Order';$('#cancelSpeakOrder').classList.add('hidden');orderSpeechRecognition=null};
  try{r.start()}catch(e){$('#speakOrder').textContent='🎤 Speak Order'}
};

$$('.tab').forEach(b=>b.onclick=()=>{$$('.tab').forEach(x=>x.classList.remove('active'));$$('.panel').forEach(x=>x.classList.remove('active'));b.classList.add('active');$('#'+b.dataset.tab).classList.add('active');if(b.dataset.tab==='back')loadQueue();if(b.dataset.tab==='archived')loadArchive()});
(async()=>{try{const c=await api('/api/config');if(c.pinRequired&&!c.authenticated)$('#pinGate').classList.remove('hidden');else refreshCount()}catch(e){$('#pinGate').classList.remove('hidden')}})();
$('#pinForm').onsubmit=async e=>{e.preventDefault();const j=await api('/api/pin',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({pin:$('#pin').value})});if(j.ok){$('#pinError').textContent='';$('#pinGate').classList.add('hidden');refreshCount()}else $('#pinError').textContent='Incorrect PIN'};
$('#cancelSpeakOrder').onclick=()=>{if(orderSpeechRecognition){try{orderSpeechRecognition.abort()}catch{}}$('#cancelSpeakOrder').classList.add('hidden');$('#speakOrder').textContent='🎤 Speak Order';$('#orderInput').focus();};
$('#findOrder').onclick=async()=>{
  try{
    $('#orderError').textContent=''; $('#orderResults').innerHTML='<div class="card">Checking…</div>';
    const order=formatOrder($('#orderInput').value);
    const chk=await api('/api/returns/check-order/'+encodeURIComponent(order));
    if(chk.exists){
      const r=chk.record||{};
      $('#orderResults').innerHTML=`<div class="card error"><h2>RETURN ALREADY PROCESSED</h2><div><b>Order:</b> ${esc(order)}</div><div><b>Status:</b> ${esc(r.status)}</div><div><b>SKU:</b> ${esc(r.sku||'')}</div><div><b>Location:</b> ${esc(r.location||'')}</div><p>This order cannot be processed again unless its existing return record is deleted.</p></div>`;
      return;
    }
    $('#orderResults').innerHTML='<div class="card">Loading SellerChamp order…</div>';
    const j=await api('/api/order/'+encodeURIComponent(order)); currentOrder=j.order; renderOrder(j.order);
  }catch(e){$('#orderResults').innerHTML='';$('#orderError').textContent=e.message}
};
function cond(p){
  const raw=p?.item_condition;
  if(raw!==undefined&&raw!==null&&raw!==''){
    const v=String(raw).trim().toLowerCase();
    const labels={new:'New',like_new:'Like New',very_good:'Very Good',good:'Good',acceptable:'Acceptable',refurbished:'Refurbished',salvage:'For Parts / Salvage',used:'Used'};
    if(labels[v])return labels[v];
    if(!/^\d+$/.test(v))return String(raw).replace(/_/g,' ').replace(/\b\w/g,c=>c.toUpperCase());
  }
  const id=String(p?.ebay_item_condition_id??p?.item_condition_id??raw??'').trim();
  const ids={'1000':'New','1500':'New Other','1750':'New With Defects','2000':'Certified Refurbished','2010':'Excellent - Refurbished','2020':'Very Good - Refurbished','2030':'Good - Refurbished','2500':'Seller Refurbished','3000':'Used','4000':'Very Good','5000':'Good','6000':'Acceptable','7000':'For Parts or Not Working'};
  return ids[id]||id||'Unknown';
}
function itemRemarks(p){return String(p?.item_remarks??'').trim()}
function renderOrder(o){$('#orderResults').innerHTML=(o.items||[]).map((it,i)=>`<div class="card"><h2>${esc(it.title)}</h2><div class="meta"><div><b>Order:</b> ${esc(o.order_number)}</div><div><b>SKU:</b> ${esc(it.sku)}</div><div><b>eBay Condition:</b> ${esc(cond(it.product))} - ${esc(itemRemarks(it.product)||'No Item Remarks')}</div><div><b>Qty Ordered:</b> ${esc(it.quantity)}</div><div><b>Condition:</b> ${esc(cond(it.product))}</div></div><div class="links">${it.sellerchamp_url?`<a target="_blank" href="${esc(it.sellerchamp_url)}">View in SellerChamp</a>`:''}${it.ebay_url?`<a target="_blank" href="${esc(it.ebay_url)}">View on eBay</a>`:''}</div><form class="intakeForm" data-i="${i}"><label>Quantity Returned</label><input name="returned_qty" inputmode="numeric" type="number" min="1" value="1"><label>Photos (up to 6)</label><input name="photos" type="file" accept="image/*" capture="environment" multiple><label>What should be done with it?</label><div class="choices"><label class="choice"><input type="radio" name="disposition" value="return_inventory" checked><div><span>Return to Inventory</span><div class="hint">Same condition as existing stock.</div></div></label><label class="choice"><input type="radio" name="disposition" value="reserve_inventory"><div><span>Put in Reserve</span><div class="hint">Keep it in stock but unavailable until released later.</div></div></label><label class="choice"><input type="radio" name="disposition" value="duplicate_product"><div><span>CREATE A NEW ITEM</span><div class="hint">Substantially different condition.</div></div></label></div><label>Observations / Notes / Special Instructions</label><textarea name="notes" placeholder="Describe what you found and what should be done."></textarea><button type="submit">Save Return & Create Printable PDF</button><p class="msg"></p></form><div class="location">LOCATION: ${esc(it.location||'NO LOCATION')}</div></div>`).join('');$$('.intakeForm').forEach(f=>f.onsubmit=saveReturn)}
async function saveReturn(e){e.preventDefault();const f=e.currentTarget,it=currentOrder.items[Number(f.dataset.i)],fd=new FormData(f);if([...fd.getAll('photos')].filter(x=>x?.size).length>6){f.querySelector('.msg').textContent='Maximum 6 photos.';return}Object.entries({order_number:currentOrder.order_number,order_id:currentOrder.id,marketplace_account_id:currentOrder.marketplace_account_id,marketplace:currentOrder.marketplace,order_item_id:it.order_item_id,sku:it.sku,title:it.title,product_id:it.product?.id||it.product_id||'',marketplace_id:it.product?.marketplace_id||'',original_condition:cond(it.product),item_remarks:itemRemarks(it.product),location:it.location||'',sellerchamp_url:it.sellerchamp_url||'',ebay_url:it.ebay_url||''}).forEach(([k,v])=>fd.append(k,v));try{f.querySelector('.msg').textContent='Saving…';const j=await api('/api/returns',{method:'POST',body:fd});refreshCount();f.querySelector('.msg').innerHTML=`<span class="success">Saved.</span><a class="pdf-button" target="_blank" href="${j.pdf_url}">Open / Print PDF</a>`}catch(err){f.querySelector('.msg').textContent=err.message}}

let archivedRows=[];
const combinedNotes=r=>[r.observed_condition,r.notes].filter(v=>String(v||'').trim()).join('\n\n');
const dispositionLabel=v=>({return_inventory:'RETURN TO INVENTORY',reserve_inventory:'PUT IN RESERVE',duplicate_product:'CREATE A NEW ITEM'}[v]||v||'');
const when=v=>v?new Date(v).toLocaleString():'';
$('#refreshArchive').onclick=loadArchive;
$('#archiveSearch').addEventListener('input',renderArchiveList);
async function loadArchive(){
  try{
    const j=await api('/api/returns?all=1');
    archivedRows=(j.returns||[]).filter(r=>r.status==='archived').sort((a,b)=>String(b.archived_at||'').localeCompare(String(a.archived_at||'')));
    renderArchiveList();
  }catch(e){$('#archiveQueue').innerHTML=`<p class="error">${esc(e.message)}</p>`}
}
function renderArchiveList(){
  const q=String($('#archiveSearch')?.value||'').trim().toLowerCase();
  const rows=archivedRows.filter(r=>!q||[r.order_number,r.sku,r.title,r.location,r.verified_completion?.location,r.notes,r.observed_condition,r.disposition].some(v=>String(v||'').toLowerCase().includes(q)));
  $('#archiveQueue').innerHTML=rows.length?rows.map(r=>`<div class="queue-row archived-row"><strong>${esc(r.verified_completion?.location||r.location||'NO LOC')}</strong><div><b>${esc(r.sku)}</b><br>${esc(r.title)}<br><span class="badge">${esc(dispositionLabel(r.disposition))}</span><br><span class="hint">Archived ${esc(when(r.archived_at))}</span></div><button onclick="showArchived('${r.id}')">Review</button></div>`).join(''):'<p>No archived returns found.</p>';
}
window.showArchived=async id=>{
  try{
    const r=(await api('/api/returns/'+id)).return;
    const hist=(r.history||[]).slice().reverse().map(h=>`<div class="history-row"><b>${esc(when(h.at))}</b><br>${esc(h.action||'')}<br><span class="hint">${esc(h.details||'')}</span></div>`).join('')||'<p>No processing history recorded.</p>';
    $('#archiveDetail').innerHTML=`<div class="card"><div class="row spread"><div><h2>${esc(r.title)}</h2><span class="badge">ARCHIVED</span></div><div class="hint">${esc(when(r.archived_at))}</div></div><div class="meta"><div><b>Order:</b> ${esc(r.order_number)}</div><div><b>SKU:</b> ${r.sellerchamp_url?`<a target="_blank" href="${esc(r.sellerchamp_url)}"><b>${esc(r.sku)}</b></a>`:esc(r.sku)}</div><div><b>Qty Returned:</b> ${esc(r.returned_qty)}</div><div><b>Order Location:</b> ${esc(r.location)}</div>${r.verified_completion?.location?`<div><b>Verified Location:</b> ${esc(r.verified_completion.location)}</div>`:''}<div><b>Original Condition:</b> ${esc(r.original_condition)}</div><div><b>Front Decision:</b> ${esc(dispositionLabel(r.disposition))}</div><div><b>Status:</b> Archived</div></div><h3>Observations / Notes / Special Instructions</h3><p>${esc(combinedNotes(r)||'None')}</p><div class="photos">${(r.photos||[]).map(p=>`<img src="${esc(p)}">`).join('')}</div><div class="links"><a class="pdf-button" target="_blank" href="/api/returns/${r.id}/pdf">Open / Print PDF</a>${r.sku?`<a target="_blank" href="https://app2.sellerchamp.com/products?utf8=%E2%9C%93&listings_filter=all&product%5Bmarketplace_manually_removed%5D=false&product%5Bquery%5D=${encodeURIComponent(r.sku)}&product%5Bquery_comparison%5D=&product%5Bquery_field%5D=&product%5Bstatus%5D=&product%5Bitem_condition%5D=all&per_page=50">View in SellerChamp</a>`:''}${r.ebay_url?`<a target="_blank" href="${esc(r.ebay_url)}">eBay</a>`:''}</div><div class="row"><button class="secondary" onclick="restoreArchived('${r.id}')">Move Back to Warehouse</button><button class="danger" onclick="deleteArchived('${r.id}')">Delete Archived Record</button></div></div><div class="card"><h2>Processing History</h2>${hist}</div>`;
    $('#archiveDetail').scrollIntoView({behavior:'smooth',block:'start'});
  }catch(e){$('#archiveDetail').innerHTML=`<div class="card error">${esc(e.message)}</div>`}
};



window.deleteArchived=async id=>{
  if(!confirm('Permanently delete this archived return and its stored photos? This cannot be undone.'))return;
  try{await api(`/api/returns/${id}/archive-delete`,{method:'DELETE'});$('#archiveDetail').innerHTML='';await loadArchive()}catch(e){alert(e.message)}
};
window.restoreArchived=async id=>{
  if(!confirm('Move this archived return back to 2. Process Returns?'))return;
  try{
    await api(`/api/returns/${id}/restore-to-process`,{method:'POST'});
    $('#archiveDetail').innerHTML='';refreshCount(); await loadArchive();
    alert('Return moved back to 2. Process Returns.');
  }catch(e){alert(e.message)}
};

$('#purgeArchive').onclick=async()=>{
  const count=archivedRows.filter(r=>r.archived_at&&(Date.now()-new Date(r.archived_at).getTime())>60*24*60*60*1000).length;
  if(!count){alert('There are no archived returns older than 60 days.');return;}
  if(!confirm(`Permanently delete ${count} archived return${count===1?'':'s'} older than 60 days, including their stored photos? This cannot be undone.`))return;
  if(!confirm('Final confirmation: permanently delete these old archived returns?'))return;
  try{const j=await api('/api/returns/archive/purge-older-than-60-days',{method:'DELETE'});alert(`Deleted ${j.deleted} archived return${j.deleted===1?'':'s'}.`);$('#archiveDetail').innerHTML='';await loadArchive()}catch(e){alert(e.message)}
};

$('#refreshQueue').onclick=loadQueue;
let queueRows=[];
$('#queueSearch').addEventListener('input',renderQueue);
let countRequest=0;
function displayCount(n){
 const badge=$('#warehouseCount');
 badge.textContent=String(n);
 badge.dataset.empty=String(n===0);
 badge.setAttribute('aria-label',n+' returns left to process');
}
async function refreshCount(){
 const request=++countRequest;
 try{
  const {count}=await api('/api/returns/count/open');
  if(request===countRequest)displayCount(count);
 }catch{if(request===countRequest){const badge=$('#warehouseCount');badge.textContent='?';badge.dataset.empty='false';badge.setAttribute('aria-label','Return count unavailable')}}
}
function syncCount(){
 if(!document.hidden&&$('#pinGate').classList.contains('hidden'))refreshCount();
}
document.addEventListener('visibilitychange',syncCount);
setInterval(syncCount,60000);
let queueGeneration=0;
async function fetchQueueShelves(rows,generation){
 const lookups=new Map();
 let next=0;
 async function worker(){
  while(generation===queueGeneration && next<rows.length){
   const row=rows[next++];
   const key=row.product_id?'product:'+row.product_id:'return:'+row.id;
   if(!lookups.has(key))lookups.set(key,api('/api/returns/'+encodeURIComponent(row.id)+'/inventory')
    .then(data=>Array.isArray(data.inv)?data.inv.map(x=>String(x.location||'').trim()).filter(Boolean).join(' & ')||'No location':'Unavailable')
    .catch(()=>'Unavailable'));
   const value=await lookups.get(key);
   if(generation!==queueGeneration)return;
   row.queueShelf=value;
   const el=document.getElementById('queue-shelf-'+row.id);
   if(el)el.textContent=value;
  }
 }
 await Promise.all([worker(),worker()]);
}
async function loadQueue(){const generation=++queueGeneration;const request=++countRequest;const savedY=window.scrollY;try{const j=await api('/api/returns');if(generation!==queueGeneration)return;queueRows=j.returns||[];if(request===countRequest)displayCount(queueRows.length);renderQueue();fetchQueueShelves(queueRows,generation);requestAnimationFrame(()=>window.scrollTo({top:savedY,behavior:'instant'}))}catch(e){if(generation!==queueGeneration)return;$('#queue').innerHTML=`<p class="error">${esc(e.message)}</p>`}}
function renderQueue(){const q=$('#queueSearch').value.trim().toLowerCase();const filtered=queueRows.filter(r=>!q||[r.sku,r.title].some(v=>String(v||'').toLowerCase().includes(q)));const count=filtered.length;$('#queue').innerHTML=(count?filtered.map(r=>`<div class="queue-row" style="border-bottom:6px solid #172238;padding-bottom:28px;margin-bottom:28px"><div style="grid-column:1 / -1;display:block;width:100%;box-sizing:border-box;background:#fff3b0;border:3px solid #d39a00;border-radius:12px;padding:10px 14px;margin:0 0 12px 0;font-size:21px;line-height:1.25;font-weight:900;text-align:left"><div style="overflow-wrap:anywhere"><span style="font-size:15px">Current Location:</span> <strong id="queue-shelf-${esc(r.id)}">${esc(r.queueShelf||'Checking…')}</strong></div><div style="margin-top:5px;font-size:16px;font-weight:600;overflow-wrap:anywhere">Order Location: ${esc(r.location||'No location')}</div></div><div style="grid-column:1 / -1;clear:both">${r.photos&&r.photos[0]?`<img src="${esc(r.photos[0])}" alt="Return photo" style="display:block;width:76px;height:76px;object-fit:cover;border-radius:10px;margin-bottom:10px">`:''}<div><b>Order: ${esc(r.order_number)}</b><br>${r.sellerchamp_url?`<a target="_blank" href="${esc(r.sellerchamp_url)}" style="font-weight:800">SKU: ${esc(r.sku)}</a>`:`<b>SKU: ${esc(r.sku)}</b>`}<br>${esc(r.title)}<br><span class="badge">${esc(r.disposition==='return_inventory'?'Return to Inventory':r.disposition==='reserve_inventory'?'Put in Reserve':r.disposition==='duplicate_product'?'CREATE A NEW ITEM':r.disposition)}</span>${r.status==='verification_pending'?'<p class="error">Saved update. Open to review or Archive if already handled.</p>':''}</div></div><div class="warehouse-actions" style="grid-column:1 / -1"><button onclick="showReturn('${r.id}')">Open</button><button class="archive-only" onclick="archiveOnly('${r.id}')">Archive</button><button class="danger" onclick="deleteReturn('${r.id}','${esc(r.sku)}')">Delete</button></div></div>`).join(''):'<p>No returns waiting.</p>')}

window.deleteReturn=async(id,sku)=>{
  if(!confirm(`Delete return ${sku||''}?\n\nThis permanently deletes the return record and its stored photos. This cannot be undone.\n\nPress OK only if you intended to delete this record.`))return;
  try{
    await api(`/api/returns/${id}/delete`,{method:'DELETE'});
    $('#detail').innerHTML='';
    await loadQueue();
  }catch(e){alert(e.message)}
};

window.archiveOnly=async id=>{
 const row=queueRows.find(x=>x.id===id);
 if(!row||returnActionBusy)return;
 const pending=!!(row.status!=='awaiting_processing'||row.processing_operation||row.inventory_result||row.reserve_result);
 const message=pending?'This return has a saved or unfinished update. Confirm it has already been handled.':'Archive this return?';
 if(!confirm(message+'\n\nSKU '+row.sku+' · Order '+(row.order_number||'—')+'\n\nArchive only. SellerChamp inventory and reserve will stay unchanged.'))return;
 returnActionBusy=true;
 try{
   await api('/api/returns/'+id+'/archive-only',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({already_handled:pending})});
   await loadQueue();
 }catch(e){alert(e.message)}finally{returnActionBusy=false}
};
window.showReturn=async id=>{$('#detail').innerHTML='<p>Loading return and current inventory…</p>';if(!$('#returnDialog').open)$('#returnDialog').showModal();try{const r=(await api('/api/returns/'+id)).return;let inventory='',snapshot;try{
  const inv=await api(`/api/returns/${id}/inventory`);
  snapshot=inv;const rows=inv.inv||[];
  const orderLoc=String(r.location||'').trim();
  const currentLocs=rows.filter(x=>String(x.location||'').trim()).map(x=>String(x.location).trim()).join(' & ')||'NO LOCATION';
  const totalOnHand=Number(inv.quantity_on_hand||0);
  const rawReserve=inv.product?.reserve_quantity;
  const currentReserve=rawReserve!==null && rawReserve!==undefined && String(rawReserve).trim()!=='' && Number.isFinite(Number(rawReserve))?Number(rawReserve):'Unavailable — could not read SellerChamp reserve';
  inventory=`<div class="card"><h3 style="font-size:23px;margin-bottom:12px">Current SellerChamp Inventory</h3>
    <div style="background:#fff3b0;border:3px solid #d39a00;border-radius:14px;padding:12px 14px;font-size:17px;line-height:1.35;font-weight:700">
      <div><b>Order Location:</b> ${esc(orderLoc||'NO LOC')}</div>
      <div style="margin-top:6px"><b>On Hand:</b> ${esc(totalOnHand)}</div>
      <div style="margin-top:6px"><b>Current Location:</b> ${esc(currentLocs)}</div>
      <div style="margin-top:6px"><b>Current Quantity in Reserve:</b> ${esc(currentReserve)}</div>
    </div>
  </div>`;
}catch(e){inventory=`<div class="card error">${esc(e.message)}</div>`}$('#detail').innerHTML=`<div class="card"><h2>${esc(r.title)}</h2><div class="meta"><div><b>Order:</b> ${esc(r.order_number)}</div><div><b>SKU:</b> ${esc(r.sku)}</div><div><b>Qty:</b> ${esc(r.returned_qty)}</div><div><b>Order Location:</b> ${esc(r.location)}</div></div><h3>Observations / Notes / Special Instructions</h3><p>${esc(combinedNotes(r)||'None')}</p><div class="photos">${r.photos.map(p=>`<img src="${esc(p)}">`).join('')}</div><div class="links"><a class="pdf-button" target="_blank" href="/api/returns/${r.id}/pdf">Open / Print PDF</a>${r.sellerchamp_url?`<a target="_blank" href="${esc(r.sellerchamp_url)}">Open in SellerChamp</a>`:''}${r.ebay_url?`<a target="_blank" href="${esc(r.ebay_url)}">eBay</a>`:''}</div></div>${inventory}${processPanel(r)}`;setupProcessing(r,snapshot);try{
  const st=await api(`/api/returns/${id}/listing-status`);
  const el=$('#normalListingStatus');
  if(el){
    const status=String(st.marketplace_status||'unknown').toUpperCase();
    el.innerHTML=`<b>eBay listing status:</b> ${esc(status)}${status!=='ACTIVE'?'<br><span class="error">This listing is not active. Adding inventory will not activate it. Check activation separately in SellerChamp.</span>':''}`;
  }
}catch(e){const el=$('#normalListingStatus');if(el)el.innerHTML=`<b>eBay listing status:</b> Unable to determine — ${esc(e.message)}`}
$('#detail').scrollTop=0}catch(e){$('#detail').innerHTML=`<div class="card error">${esc(e.message)}</div>`}};
function processPanel(r){
 return `<div class="card processing"><h2>Process Return</h2>
 <div class="original">Intake decision: <b>${esc(dispositionLabel(r.disposition)||'NOT SPECIFIED')}</b></div>
 <div class="action-tabs" role="group" aria-label="Processing action">
 <button class="normal" data-mode="normal">Inventory</button>
 <button class="reserve" data-mode="reserve">Reserve</button>
 <button class="new" data-mode="new">New Item</button></div>
 <p id="override" class="listing-warning" hidden></p>
 <section class="action-panel normal" id="action-normal" hidden><div id="normalListingStatus" class="listing-warning"><b>eBay listing status:</b> Checking…</div><label for="normalLoc">Inventory Location</label><input id="normalLoc" value="${esc(r.location)}"><label for="normalQty">Quantity to Add</label><input id="normalQty" type="number" inputmode="numeric" value="${esc(r.returned_qty)}"><output aria-live="polite"></output><button onclick="doAdd('${r.id}')">Add to Inventory & Complete</button></section>
<section class="action-panel reserve" id="action-reserve" hidden><label for="reserveLoc">Inventory Location</label><input id="reserveLoc" value="${esc(r.location)}"><label for="reserveNote">Reserve Location</label><input id="reserveNote" value="${esc(r.location)}"><label for="reserveQty">Quantity to Add</label><input id="reserveQty" inputmode="numeric" type="number" value="${esc(r.returned_qty)}"><label id="zeroLabel" hidden><input type="checkbox" id="confirmEmpty"> I checked SellerChamp Products and confirmed 0 reserved for ${esc(r.sku)}.</label><output aria-live="polite"></output><button onclick="doReserve('${r.id}')">Add to Reserve & Complete</button></section>
<section class="action-panel new" id="action-new" hidden><label for="newSku">New SKU</label><input id="newSku" value="${esc(r.sku)}-RET"><label for="newTitle">Title</label><input id="newTitle" value="${esc(r.title)}"><label for="newCondition">Condition</label><select id="newCondition"><option value="like_new">Like New</option><option value="very_good">Very Good</option><option value="good">Good</option><option value="acceptable">Acceptable</option><option value="refurbished">Refurbished</option><option value="salvage">Salvage</option></select><label for="newRemarks">Item Remarks</label><textarea id="newRemarks">${esc(r.notes)}</textarea><label for="newLoc">Location</label><input id="newLoc" value="${esc(r.location)}"><label for="newQty">Quantity</label><input id="newQty" type="number" value="${esc(r.returned_qty)}"><label for="newPrice">Price</label><input id="newPrice" type="number" step="0.01" placeholder="Price"><button onclick="doDuplicate('${r.id}')">Create & Activate Listing</button></section>
`+'</div>';
}
function defaultShelf(rows,order){
 if(!Array.isArray(rows))return '';
 const stocked=rows.filter(row=>Number(row.quantity_available)>0);
 const choices=[...new Set((stocked.length?stocked:rows).map(row=>String(row.location||'').trim().toUpperCase()).filter(Boolean))];
 return choices.length>1?'':choices[0]||order||'';
}
function setupProcessing(r,snapshot){
 const original=({return_inventory:'normal',reserve_inventory:'reserve',duplicate_product:'new'})[r.disposition];
 const op=r.processing_operation;
 const saved=op?.mode||(r.reserve_result?'reserve':r.inventory_result?'normal':null);
 const product=snapshot?.product;
 const tabs=$$('.action-tabs button');
 const shelf=defaultShelf(snapshot?.inv,r.location);
 if(!saved){
   for(const id of ['normalLoc','reserveLoc','reserveNote','newLoc']){
     const field=$('#'+id);
     field.value=shelf;
     field.placeholder='Enter destination location';
   }
 }
 const zero=$('#confirmEmpty');
 $('#zeroLabel').hidden=!!saved||!product?.can_confirm_empty||product.sku!==r.sku;
 if(product?.reserve_quantity_location)$('#reserveNote').value=product.reserve_quantity_location;
 function preview(mode){
   const panel=$('#action-'+mode),out=panel.querySelector('output');
   if(!out)return;
   if(saved){out.textContent='Saved update at '+(op?.location||r.reserve_result?.location||r.inventory_result?.location)+'. Recheck this shelf or verify a different shelf below.';return}
   const loc=$('#'+mode+'Loc').value.trim().toLowerCase(),qty=Number($('#'+mode+'Qty').value);
   const rows=snapshot?.inv?.filter(x=>String(x.location||'').trim().toLowerCase()===loc);
   const before=rows?.length===0?0:rows?.[0]?.quantity_available;
   const reserve=zero.checked?0:product?.reserve_quantity;
   const valid=loc&&Number.isSafeInteger(qty)&&qty>0;
   const change=n=>n==null||String(n).trim()===''||!Number.isFinite(Number(n))?'Unavailable':n+' → '+(Number(n)+qty);
   out.textContent=valid?'On hand at '+loc.toUpperCase()+': '+change(rows?.length>1?null:before)+
     '\nReserved: '+(mode==='reserve'?change(reserve)+(zero.checked?' (manually confirmed)':''):(reserve??'Unknown')+' (unchanged)'):'Enter a location and positive whole quantity.';
   panel.querySelector('button').disabled=!valid||(mode==='reserve'&&reserve==null);
   if(mode==='reserve'&&reserve==null)out.textContent+=$('#zeroLabel').hidden?'\nReopen to refresh reserve data.':'\nVerify zero above to continue.';
 }
 function select(mode){
   for(const t of tabs){
     const key=t.dataset.mode,active=key===mode,panel=$('#action-'+key);
     t.setAttribute('aria-pressed',String(active));t.disabled=!!saved&&!active;
     panel.hidden=!active;
     if(active)preview(key);
   }
   $('#override').hidden=!original||mode===original;
   $('#override').textContent='You are overriding the intake decision. Check the selected action before completing.';
 }
 for(const t of tabs)t.onclick=()=>select(t.dataset.mode);
 for(const key of ['normal','reserve']){
   const panel=$('#action-'+key);
   panel.oninput=()=>preview(key);
   if(saved===key){
     const savedData=op||r.reserve_result||r.inventory_result;
     $('#'+key+'Loc').value=savedData.location;
     $('#'+key+'Qty').value=savedData.quantity_added??savedData.qty??r.returned_qty;
     $('#reserveNote').value=savedData.reserve_location||savedData.location;
     panel.querySelectorAll('input').forEach(el=>el.disabled=true);
     const check=panel.querySelector('button');
     check.textContent='Recheck Saved Update';
     check.onclick=()=>{if(confirm('Check the saved quantities and archive if they match? This will not change SellerChamp inventory or reserve.'))runVerifiedReturn(r.id,key,true)};
     if(op&&(!op.inventory_attempted||(key==='reserve'&&!op.reserve_attempted))&&typeof document!=='undefined'){
       const resume=document.createElement('button');
       resume.textContent='Resume Unfinished Update';
       resume.onclick=()=>{if(confirm('This may update SellerChamp stock or reserve. Only continue if the return still needs processing. If already handled, cancel and use Warehouse → Archive.'))runVerifiedReturn(r.id,key)};
       panel.appendChild(resume);
     }
   }
 }
 select(saved||original||'normal');
 if(saved&&snapshot&&typeof document!=='undefined'){
   const previous=op||r.reserve_result||r.inventory_result;
   const box=document.createElement('details');
   box.className='verify-shelf';
   box.innerHTML=`<summary>Already restocked at a different location?</summary>
    <p>Saved location: <b>${esc(previous.location)}</b>. Count all units at the actual shelf, including this return. Check that the return was counted only once in SellerChamp.</p>
    <label for="actualShelf">Actual location</label><input id="actualShelf" value="${esc(shelf)}">
    <label for="actualCount">Total units now at this location</label><input id="actualCount" type="number" min="1" inputmode="numeric">
    <p>This checks SellerChamp and corrects the return record only. No stock will be added or moved.</p>
    <button type="button">Verify Location &amp; Archive</button>
    <p class="error" role="alert"></p>`;
   $('#action-'+saved).appendChild(box);
   const button=box.querySelector('button');
   button.onclick=async()=>{
     if(returnActionBusy)return;
     const location=$('#actualShelf').value.trim(),count=Number($('#actualCount').value);
     if(!location||!Number.isSafeInteger(count)||count<1){box.querySelector('.error').textContent='Enter a shelf and a positive whole count.';return}
     if(!confirm('Confirm '+r.sku+' is already restocked once and you counted '+count+' total at '+location+'. Verify and archive without changing SellerChamp?'))return;
     returnActionBusy=true;button.disabled=true;
     try{
       const result=await api('/api/returns/'+r.id+'/'+(saved==='reserve'?'add-reserve':'add-inventory'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({verify_only:true,location,count,previous_location:previous.location})});
       if(!result.archived||!result.verified)throw Error('Verification incomplete.');
       $('#returnDialog').close();await loadQueue();alert('Verified and archived at '+result.location+'. No inventory changed.');
     }catch(e){box.querySelector('.error').textContent=e.message}
     finally{button.disabled=false;returnActionBusy=false}
   };
 }
}
let returnActionBusy=false;
async function runVerifiedReturn(id,mode,recheck=false){
 if(returnActionBusy)return;
 const loc=$(mode==='reserve'?'#reserveLoc':'#normalLoc').value,qty=$(mode==='reserve'?'#reserveQty':'#normalQty').value;
 const note=$('#reserveNote')?.value;
 returnActionBusy=true;$('#closeResultDialog').disabled=true;
 $('#processMsg').textContent=recheck?'Checking saved quantities without changing SellerChamp…':'Saving and reading the quantities back from SellerChamp. Please wait…';
 if(!$('#resultDialog').open)$('#resultDialog').showModal();
 try{
  const j=await api(`/api/returns/${id}/${mode==='reserve'?'add-reserve':'add-inventory'}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({recheck_only:recheck,location:loc,qty,reserve_location:note,confirm_empty:mode==="reserve"&&$("#confirmEmpty")?.checked===true})});
  if(!j.verified||!j.archived)throw Error('Verified completion was not confirmed. The return remains open.');
  $('#returnDialog').close();$('#detail').innerHTML='';await loadQueue();
  $('#processMsg').innerHTML=`<div class="verifiedResult"><h3>Verified & Archived</h3><p><b>${esc(j.sku)}</b> · ${esc(j.title)}</p><p>Location: <b>${esc(j.location)}</b></p><p>Stock: ${esc(j.before_quantity)} → <b>${esc(j.quantity_available)}</b></p>${mode==='reserve'?`<p>Reserve: ${esc(j.before_reserve)} → <b>${esc(j.reserve_quantity)}</b></p>`:''}<p>Listing status: ${esc(j.marketplace_status)}. Listing activation was not changed.</p><p>This return is now in Archived Returns.</p><p><a target="_blank" rel="noopener" href="https://app2.sellerchamp.com/products?product%5Bquery%5D=${encodeURIComponent(j.sku||'')}">Open in SellerChamp</a></p></div>`;
  const button=document.createElement('button');button.textContent='Prepare Signal Message';button.onclick=()=>{showSignalMessage(`- SKU- ${j.sku||''}\n- Location- ${j.location||''}\n- ${j.title||''}\n- Quantity at location - ${j.quantity_available}\n\n- `)};$('#processMsg').appendChild(button);
 }catch(e){$('#processMsg').textContent=e.message;const retry=document.createElement('button');retry.textContent='Try Again';try{const saved=await api('/api/returns/'+id);if(saved.return?.processing_operation)retry.textContent='Recheck Saved Update'}catch{}retry.onclick=()=>runVerifiedReturn(id,mode,recheck||retry.textContent==='Recheck Saved Update');$('#processMsg').appendChild(retry);}
 finally{returnActionBusy=false;$('#closeResultDialog').disabled=false;}
}
window.doAdd=id=>showInventoryConfirm(()=>runVerifiedReturn(id,'normal'));
function showInventoryConfirm(onConfirm){
  const old=document.getElementById('inventoryConfirmOverlay'); if(old) old.remove();
  const overlay=document.createElement('div');
  overlay.id='inventoryConfirmOverlay';
  overlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:99998;display:flex;align-items:center;justify-content:center;padding:18px';
  overlay.innerHTML=`<div style="background:#fff;width:min(620px,100%);border-radius:22px;padding:24px;box-shadow:0 15px 50px rgba(0,0,0,.3)">
    <div style="font-size:27px;font-weight:800;margin-bottom:14px">Add to SellerChamp Inventory?</div>
    <div style="font-size:20px;line-height:1.4;margin-bottom:22px">Add this quantity back to SellerChamp inventory?</div>
    <button id="inventoryConfirmYes" class="primary" style="width:100%;min-height:70px;font-size:24px;font-weight:800;margin-bottom:14px">YES — ADD TO INVENTORY</button>
    <button id="inventoryConfirmNo" class="secondary" style="width:100%;min-height:58px;font-size:20px">Cancel</button>
  </div>`;
  ($('#returnDialog').open?$('#returnDialog'):document.body).appendChild(overlay);
  document.getElementById('inventoryConfirmNo').onclick=()=>overlay.remove();
  document.getElementById('inventoryConfirmYes').onclick=async()=>{overlay.remove();await onConfirm();};
}
window.changeStockQty=async id=>{
  try{
    const j=await api(`/api/returns/${id}/set-inventory-quantity`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({location:$('#normalLoc').value,quantity:$('#correctedStockQty').value})});
    $('#correctedStockQty').value=j.quantity_available;
    alert(`SellerChamp stock quantity is now ${j.quantity_available} at ${j.location}.`);
  }catch(e){alert(e.message)}
};
window.archiveActive=async (id,sku='')=>{
  try{
    const loc=$('#normalLoc')?.value||'';
    const title=$('#detail h2')?.textContent?.trim()||'';
    const j=await api(`/api/returns/${id}/archive-active`,{method:'POST'});
    sku=sku||j.sku||'';
    $('#detail').innerHTML='';await loadQueue();
    showSignalMessage(await buildSignalText(id,sku,loc,title));
  }catch(e){$('#processMsg').textContent=e.message}
};
window.activateAndArchive=async (id,sku='')=>{
  try{
    $('#processMsg').textContent='Submitting eBay relist to SellerChamp…';
    const loc=$('#normalLoc')?.value||'';
    const title=$('#detail h2')?.textContent?.trim()||'';
    const j=await api(`/api/returns/${id}/relist-and-archive`,{method:'POST'});
    sku=sku||j.sku||'';
    $('#detail').innerHTML=''; await loadQueue(); 
    showSignalMessage(await buildSignalText(id,sku,loc,title));
  }catch(e){$('#processMsg').textContent=e.message}
};

async function buildSignalText(id,sku,loc,title){
  let qty='';
  try{
    const inv=await api(`/api/returns/${id}/inventory`);
    qty=(inv.quantity_on_hand!==undefined&&inv.quantity_on_hand!==null)?inv.quantity_on_hand:'';
  }catch(e){}
  return `- SKU- ${sku||''}\n- Location- ${loc||''}\n- ${title||''}\n- Quantity on hand - ${qty}\n\n- `;
}

function showSignalMessage(message){
  const existing=document.getElementById('signalComposeOverlay');
  if(existing) existing.remove();
  const overlay=document.createElement('div');
  overlay.id='signalComposeOverlay';
  overlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:99999;display:flex;align-items:center;justify-content:center;padding:18px';
  overlay.innerHTML=`
    <div style="background:#fff;width:min(680px,100%);border-radius:20px;padding:22px;box-shadow:0 15px 50px rgba(0,0,0,.3)">
      <div style="font-size:28px;font-weight:800;margin-bottom:12px">Signal to Send</div>
      <textarea id="signalComposeText" style="box-sizing:border-box;width:100%;min-height:180px;font:inherit;font-size:20px;line-height:1.4;padding:14px;border:2px solid #cbd3df;border-radius:12px;resize:vertical"></textarea>
      <div id="signalCopyStatus" style="min-height:28px;margin-top:8px;font-weight:700"></div>
      <button id="signalCopyBtn" class="primary" style="width:100%;font-size:22px;padding:16px;margin-top:4px">Copy Message & Open Signal</button>
      <button id="signalCloseBtn" style="width:100%;font-size:18px;padding:12px;margin-top:10px">Close</button>
    </div>`;
  ($('#resultDialog').open?$('#resultDialog'):document.body).appendChild(overlay);
  const ta=document.getElementById('signalComposeText');
  ta.value=message;
  document.getElementById('signalCloseBtn').onclick=()=>overlay.remove();
  document.getElementById('signalCopyBtn').onclick=async()=>{
    const text=ta.value;
    try{
      await navigator.clipboard.writeText(text);
    }catch{
      ta.focus(); ta.select();
      document.execCommand('copy');
    }
    document.getElementById('signalCopyStatus').textContent='Copied. Opening Signal…';
    setTimeout(()=>{ window.location.href='sgnl://'; },250);
  };
}
window.leaveInactiveAndArchive=async id=>{
  if(!confirm('Leave the eBay item inactive and archive this return?'))return;
  try{ await api(`/api/returns/${id}/archive-inactive`,{method:'POST'}); $('#detail').innerHTML=''; await loadQueue();  }catch(e){$('#processMsg').textContent=e.message}
};
window.doReserve=id=>showReserveConfirm(()=>runVerifiedReturn(id,'reserve'));
function showReserveConfirm(onConfirm){
  const old=document.getElementById('reserveConfirmOverlay');if(old)old.remove();
  const overlay=document.createElement('div');overlay.id='reserveConfirmOverlay';
  overlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:99998;display:flex;align-items:center;justify-content:center;padding:18px';
  overlay.innerHTML=`<div style="background:#fff;width:min(620px,100%);border-radius:22px;padding:24px;box-shadow:0 15px 50px rgba(0,0,0,.3)">
    <div style="font-size:27px;font-weight:800;margin-bottom:14px">Add to Inventory + Reserve?</div>
    <div style="font-size:20px;line-height:1.4;margin-bottom:22px">Add this quantity to SellerChamp inventory and increase the reserve quantity?</div>
    <button id="reserveConfirmYes" class="primary" style="width:100%;min-height:70px;font-size:24px;font-weight:800;margin-bottom:14px">YES — ADD + RESERVE</button>
    <button id="reserveConfirmNo" class="secondary" style="width:100%;min-height:58px;font-size:20px">Cancel</button></div>`;
  ($('#returnDialog').open?$('#returnDialog'):document.body).appendChild(overlay);$('#reserveConfirmNo').onclick=()=>overlay.remove();$('#reserveConfirmYes').onclick=async()=>{overlay.remove();await onConfirm();};
}
window.updateReserveReview=async (id,loc)=>{
  try{
    const j=await api(`/api/returns/${id}/set-reserve-quantities`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({location:loc,quantity_available:$('#reviewOnHand').value,reserve_quantity:$('#reviewReserve').value})});
    $('#reviewOnHand').value=j.quantity_available; $('#reviewReserve').value=j.reserve_quantity;
    alert(`SellerChamp now reports On Hand: ${j.quantity_available} and Reserve: ${j.reserve_quantity}.`);
  }catch(e){alert(e.message)}
};
window.completeReserveArchive=async (id,loc)=>{
  try{
    const j=await api(`/api/returns/${id}/archive-reserve`,{method:'POST'});
    $('#detail').innerHTML='';await loadQueue();
    showSignalMessage(await buildSignalText(id,j.sku||'',j.location||loc||'',j.title||''));
  }catch(e){$('#processMsg').textContent=e.message}
};
window.doDuplicate=async id=>{if(!$('#newLoc').value.trim())return alert('Enter a destination location.');if(returnActionBusy||!confirm('This will create and auto-submit a new SellerChamp/eBay listing. Continue?'))return;returnActionBusy=true;try{await api(`/api/returns/${id}/duplicate`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({sku:$('#newSku').value,title:$('#newTitle').value,item_condition:$('#newCondition').value,item_remarks:$('#newRemarks').value,location:$('#newLoc').value,qty:$('#newQty').value,retail_price:$('#newPrice').value})});alert('New listing submitted. This return has been archived.');$('#returnDialog').close();$('#detail').innerHTML='';await loadQueue();}catch(e){alert(e.message)}finally{returnActionBusy=false}};


let directProduct=null;
$('#directSearch').onclick=searchDirectSku;
let directSpeechRecognition=null;
$('#directSpeak').onclick=()=>{
  const SR=window.SpeechRecognition||window.webkitSpeechRecognition;
  if(!SR){alert('Direct voice recognition is not available in this browser. The number-pad entry will continue to work normally.');return;}
  const r=new SR(); directSpeechRecognition=r; r.lang='en-US'; r.interimResults=false; r.maxAlternatives=3;
  $('#directSpeak').textContent='🎤 Listening…'; $('#cancelDirectSpeak').classList.remove('hidden');
  r.onresult=e=>{
    const spoken=Array.from(e.results[0]||[]).map(x=>x.transcript).join(' ');
    const d=String(spoken).replace(/\b(zero|oh)\b/gi,'0').replace(/\bone\b/gi,'1').replace(/\btwo\b/gi,'2').replace(/\bthree\b/gi,'3').replace(/\bfour\b/gi,'4').replace(/\bfive\b/gi,'5').replace(/\bsix\b/gi,'6').replace(/\bseven\b/gi,'7').replace(/\beight\b/gi,'8').replace(/\bnine\b/gi,'9').replace(/\D/g,'');
    $('#directSku').value=d;
    if(d) searchDirectSku();
  };
  r.onerror=e=>{if(e.error!=='aborted')$('#directError').textContent='Voice recognition did not get the SKU. Please try again or use the number pad.'};
  r.onend=()=>{$('#directSpeak').textContent='🎤 Speak SKU';$('#cancelDirectSpeak').classList.add('hidden');directSpeechRecognition=null};
  try{r.start()}catch(e){$('#directSpeak').textContent='🎤 Speak SKU'}
};

$('#cancelDirectSpeak').onclick=()=>{if(directSpeechRecognition){try{directSpeechRecognition.abort()}catch{}}$('#cancelDirectSpeak').classList.add('hidden');$('#directSpeak').textContent='🎤 Speak SKU';$('#directSku').focus();};
$('#directSku').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();searchDirectSku()}});
async function searchDirectSku(){
  const sku=$('#directSku').value.trim();
  if(!sku)return;
  $('#directError').textContent=''; $('#directResult').innerHTML='<div class="card">Searching SellerChamp…</div>';
  try{
    const j=await api('/api/direct/sku/'+encodeURIComponent(sku)); directProduct=j.product; renderDirect(directProduct);
  }catch(e){directProduct=null;$('#directResult').innerHTML='';$('#directError').textContent=e.message}
}
function directCondition(p){
  const raw=String(p.item_condition??'').trim();
  if(raw&&!/^\d+$/.test(raw)){
    const labels={new:'New',like_new:'Like New',very_good:'Very Good',good:'Good',acceptable:'Acceptable',refurbished:'Refurbished',salvage:'For Parts / Salvage',used:'Used'};
    return labels[raw.toLowerCase()]||raw.replace(/_/g,' ').replace(/\b\w/g,c=>c.toUpperCase());
  }
  const id=String(p.ebay_item_condition_id??raw??'');
  return {'1000':'New','1500':'New Other','1750':'New With Defects','2000':'Certified Refurbished','2010':'Excellent - Refurbished','2020':'Very Good - Refurbished','2030':'Good - Refurbished','2500':'Seller Refurbished','3000':'Used','4000':'Very Good','5000':'Good','6000':'Acceptable','7000':'For Parts or Not Working'}[id]||id||'Unknown';
}
function renderDirect(p){
  const locs=(p.locations||[]);
  const rows=locs.length?locs.map((x,i)=>`<div class="card"><div class="meta"><div><b>Location:</b> ${esc(x.location||'NO LOCATION')}</div><div><b>Quantity at this location:</b> ${esc(x.quantity_available)}</div></div><label>Adjust quantity at ${esc(x.location||'this location')}</label><div class="row"><input id="directQty${i}" type="number" inputmode="numeric" min="0" value="${esc(x.quantity_available)}"><button onclick="updateDirectQty(${i})">Update Quantity</button></div></div>`).join(''):`<div class="card"><p>No inventory locations are currently assigned.</p><label>Location</label><input id="directNewLoc"><label>Quantity</label><input id="directNewQty" type="number" inputmode="numeric" min="0" value="0"><button onclick="addDirectLocation()">Set Quantity</button></div>`;
  $('#directResult').innerHTML=`<div class="card"><h2>${esc(p.sku)}</h2><div class="meta"><div><b>Location:</b> ${esc(locs.map(x=>x.location).filter(Boolean).join(', ')||'NO LOCATION')}</div><div><b>Title:</b> ${esc(p.title)}</div><div><b>Status:</b> ${esc(String(p.marketplace_status||'unknown').toUpperCase())} ${String(p.marketplace_status||'').toLowerCase()!=='active'?`<button class="secondary" onclick="activateDirectProduct()">Activate Item</button>`:''}</div><div><b>Quantity On Hand:</b> ${esc(p.quantity_on_hand)}</div><div><b>Quantity In Reserve:</b> ${esc(p.reserve_quantity)}</div><div><b>eBay Condition:</b> ${esc(directCondition(p))} - ${esc(p.item_remarks||'No Item Remarks')}</div></div></div>${rows}`;
}
window.updateDirectQty=async i=>{
  const row=directProduct.locations[i], qty=$(`#directQty${i}`).value;
  if(!confirm(`Change ${row.location} quantity from ${row.quantity_available} to ${qty}?`))return;
  try{await api(`/api/direct/product/${directProduct.id}/quantity`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({location:row.location,quantity:qty})});await searchDirectSku()}catch(e){alert(e.message)}
};
window.addDirectLocation=async()=>{
  const loc=$('#directNewLoc').value.trim(),qty=$('#directNewQty').value;
  if(!loc)return alert('Enter a location.');
  if(!confirm(`Set ${loc} quantity to ${qty}?`))return;
  try{await api(`/api/direct/product/${directProduct.id}/quantity`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({location:loc,quantity:qty})});await searchDirectSku()}catch(e){alert(e.message)}
};


$('#directUpcSearch').onclick=()=>searchDirectAlternate('upc');
$('#directTitleSearch').onclick=()=>searchDirectAlternate('title');
$('#directUpc').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();searchDirectAlternate('upc')}});
$('#directTitle').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();searchDirectAlternate('title')}});
async function searchDirectAlternate(type){
  const q=(type==='upc'?$('#directUpc'):$('#directTitle')).value.trim();
  if(!q)return;
  $('#directAltError').textContent='';$('#directResult').innerHTML='';$('#directChoices').innerHTML='<div class="card">Searching SellerChamp…</div>';
  try{
    const j=await api(`/api/direct/search?type=${encodeURIComponent(type)}&q=${encodeURIComponent(q)}`);
    const rows=j.results||[];
    if(!rows.length){$('#directChoices').innerHTML='';$('#directAltError').textContent='No matching SellerChamp products found.';return}
    if(rows.length===1){await chooseDirectProduct(rows[0].id);return}
    $('#directChoices').innerHTML=`<div class="card"><h3>${rows.length} matches — choose the correct item</h3>${rows.map(r=>`<div class="queue-row"><div><b>${esc(r.sku)}</b><br>${esc(r.title)}${r.upc?`<br><span class="hint">UPC: ${esc(r.upc)}</span>`:''}<br><span class="hint"><b>Status:</b> ${esc(String(r.marketplace_status||'unknown').toUpperCase())}</span><br><span class="hint">${esc(directCondition(r))} - ${esc(r.item_remarks||'No Item Remarks')}</span></div><button onclick="chooseDirectProduct('${r.id}')">Select</button></div>`).join('')}</div>`;
  }catch(e){$('#directChoices').innerHTML='';$('#directAltError').textContent=e.message}
}
window.chooseDirectProduct=async id=>{
  try{
    $('#directChoices').innerHTML='<div class="card">Loading product…</div>';
    const j=await api('/api/direct/product/'+encodeURIComponent(id));directProduct=j.product;$('#directChoices').innerHTML='';renderDirect(directProduct);
  }catch(e){$('#directChoices').innerHTML='';$('#directAltError').textContent=e.message}
};


window.activateDirectProduct=async()=>{
  if(!directProduct)return;
  if(!confirm(`Activate ${directProduct.sku} on eBay through SellerChamp?`))return;
  try{
    const btn=event?.target; if(btn){btn.disabled=true;btn.textContent='Activating…'}
    const j=await api(`/api/direct/product/${directProduct.id}/activate`,{method:'POST'});
    const refreshed=await api('/api/direct/product/'+encodeURIComponent(directProduct.id));
    directProduct=refreshed.product; renderDirect(directProduct);
    alert(`Activation request completed. Current SellerChamp status: ${String(j.marketplace_status||directProduct.marketplace_status||'unknown').toUpperCase()}.`);
  }catch(e){alert(e.message);renderDirect(directProduct)}
};

$('#closeReturnDialog').onclick=()=>{if(!returnActionBusy)$('#returnDialog').close()};
$('#closeResultDialog').onclick=()=>$('#resultDialog').close();
$('#resultDialog').addEventListener('cancel',e=>{if(returnActionBusy)e.preventDefault()});
$('#returnDialog').addEventListener('cancel',e=>{if(returnActionBusy)e.preventDefault()});
new MutationObserver(()=>{if($('#processMsg').textContent.trim()&&!$('#resultDialog').open)$('#resultDialog').showModal()}).observe($('#processMsg'),{childList:true,subtree:true,characterData:true});


;(()=>{
 const base='/api/cancellations', list=$('#cancelRows'), msg=$('#cancelMsg'), fetchBtn=$('#fetchCancelled');
 const date=s=>new Date(s).toLocaleString();
 let archive=false, reasons=[], loading=false;
 function card(r){
  const box=document.createElement('details');
  box.className='card';
  const summary=document.createElement('summary'),body=document.createElement('div');
  box.append(summary,body);
  body.innerHTML=r.items.map(i=>'<p><strong>'+esc(i.title||i.sku)+'</strong><br>SKU '+esc(i.sku||'Unknown')+' · Qty '+esc(i.qty??'Unknown')+'</p><div class="shelf">Current shelf <b>Open to check</b><br>Order shelf '+esc(i.original||'Unknown')+'</div>').join('')||'<p>Item details unavailable. Check SellerChamp.</p>';
  box.ontoggle=async()=>{
   if(!box.open)return;
   const labels=body.querySelectorAll('.shelf b');
   labels.forEach(el=>el.textContent='Checking…');
   try{
    const {shelves}=await api(base+'/'+r.id+'/shelves');
    labels.forEach((el,i)=>el.textContent=shelves[i]||'Unavailable');
   }catch{labels.forEach(el=>el.textContent='Unavailable');}
  };
  const form=document.createElement('div');
  body.append(form);
  async function save(reason,done,finish=false){
   form.querySelectorAll('input,select,button').forEach(el=>el.disabled=true);
   try{
    r=await api(base+'/'+r.id,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({reason,done,archive:finish,version:r.version})});
    if(finish)return load('Cancellation archived.');
   }catch(e){alert(e.message);}
   draw();
  }
  function draw(){
   const steps=reasons[r.reason], n=r.done.filter(Boolean).length;
   summary.innerHTML='Order '+esc(r.number)+'<p class="hint">'+esc(r.items.map(i=>i.sku).join(', '))+' · '+(r.date?'Cancelled '+date(r.date):r.updated?'Updated '+date(r.updated):'Date unavailable')+'</p>'+esc(steps?.[0]||'Select cancellation reason')+(steps?' · '+n+'/'+r.done.length:'');
   form.innerHTML=r.archived?'<p>Archived '+date(r.archived)+'</p>':'<label>Cancellation reason<select><option disabled selected>Choose a reason</option>'+reasons.map(([name],i)=>'<option value="'+i+'" '+(i===r.reason?'selected':'')+'>'+esc(name)+'</option>').join('')+'</select></label>';
   const select=form.querySelector('select');
   if(select){
    if(steps)select.value=r.reason;
    select.onchange=()=>{
     const id=Number(select.value);
     if(n&&!confirm('Change reason and reset completed steps?'))return draw();
     save(id,reasons[id].slice(1).map(()=>false));
    };
   }
   if(!steps)return;
   form.insertAdjacentHTML('beforeend','<p>'+n+' of '+r.done.length+' complete</p><progress value="'+n+'" max="'+r.done.length+'"></progress>'+steps.slice(1).map((s,i)=>'<label class="task"><input type="checkbox" '+(r.done[i]?'checked ':'')+(r.archived?'disabled':'')+'>'+esc(s)+'</label>').join(''));
   if(r.archived)return;
   form.querySelectorAll('input').forEach((el,i)=>el.onchange=()=>save(r.reason,r.done.map((v,k)=>i===k?el.checked:v)));
   const btn=document.createElement('button');
   btn.className='finish';btn.textContent='Archive cancellation';btn.disabled=n!==r.done.length;
   btn.onclick=()=>save(r.reason,r.done,true);form.append(btn);
  }
  draw();return box;
 }
 async function load(note='',scan=false){
  if(loading)return;
  loading=true;fetchBtn.disabled=true;
  msg.textContent=scan?'Checking the last 30 days…':'Loading…';
  try{
   if(scan){
    const result=await api(base+'/fetch',{method:'POST'});
    note=result.added+' new cancellations imported.';
    archive=false;
   }
   const data=await api(base);
   reasons=data.reasons;
   const pending=data.rows.filter(r=>!r.archived).length;
   $('#cancelCount').textContent=pending;
   $('#lastScan').textContent='Last successful check · '+(data.checked?date(data.checked):'Never')+' · 30 days of updates';
   $('#pendingC').textContent='Pending ('+pending+')';
   $('#archivedC').textContent='Archived ('+(data.rows.length-pending)+')';
   $('#pendingC').className=archive?'secondary':'';
   $('#archivedC').className=archive?'':'secondary';
   const rows=data.rows.filter(r=>!!r.archived===archive).sort((a,b)=>Date.parse(b.archived||b.date||b.updated)-Date.parse(a.archived||a.date||a.updated));
   list.replaceChildren(...rows.map(card));
   msg.textContent=note+(rows.length?'':archive?' No archived cancellations.':' No pending cancellations.');
  }catch(e){msg.textContent=e.message;}
  finally{loading=false;fetchBtn.disabled=false;}
 }
 fetchBtn.onclick=()=>load('',true);
 $('#pendingC').onclick=()=>{archive=false;load()};
 $('#archivedC').onclick=()=>{archive=true;load()};
 $('[data-tab="cancellations"]').addEventListener('click',()=>load());
})();
