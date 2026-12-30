const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)]; let currentOrder=null;
const esc=s=>String(s??'').replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
function formatOrder(v){const d=String(v).replace(/\D/g,'').slice(0,12);if(d.length<=2)return d;if(d.length<=7)return d.slice(0,2)+'-'+d.slice(2);return d.slice(0,2)+'-'+d.slice(2,7)+'-'+d.slice(7)}
async function api(url,opt={}){const r=await fetch(url,{cache:'no-store',...opt}),j=await r.json().catch(()=>({error:'Unexpected response'}));if(r.status===401&&j.pin_required){$('#pinGate').classList.remove('hidden');throw new Error('Enter the app PIN to continue.')}if(!r.ok)throw new Error(j.error||'Request failed');return j}
$('#pinForm').onsubmit=async e=>{e.preventDefault();const j=await api('api/pin',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({pin:$('#pin').value})});if(j.ok){$('#pinError').textContent='';$('#pinGate').classList.add('hidden');location.reload()}else $('#pinError').textContent='Incorrect PIN'};
;(()=>{
 const base='api/cancellations', list=$('#cancelRows'), msg=$('#cancelMsg'), fetchBtn=$('#fetchCancelled');
 const date=s=>new Date(s).toLocaleString();
 let archive=false, reasons=[], loading=false;
 function card(r){
  const box=document.createElement('details');
  box.className='card';
  const summary=document.createElement('summary'),body=document.createElement('div');
  box.append(summary,body);
  body.innerHTML=r.items.map(i=>'<p><strong>'+esc(i.title||i.sku)+'</strong><br>SKU '+esc(i.sku||'Unknown')+' · Qty '+esc(i.qty??'Unknown')+'</p><div class="shelf">Current shelf <b>Open to check</b><br>Order shelf '+esc(i.original||'Unknown')+'</div>').join('')||'<p>Item details unavailable. Check SellerChamp.</p>';
  async function check(){
   const labels=body.querySelectorAll('.shelf b');
   labels.forEach(el=>el.textContent='Checking…');
   try{
    const {inventory,restocks}=await api(base+'/'+r.id+'/shelves');
    labels.forEach((el,i)=>{
     const info=inventory[i],item=r.items[i];
     el.textContent=info.shelf+' · Available '+(info.qty??'unknown');
     if(info.qty===0&&r.reason!==4){
      el.style.color='#a51b24';
      el.append(document.createElement('br'),'Zero available. Check physical stock before restocking.');
     }else el.style.color='';
     if(r.reason===4){
      for(const edit of r.corrections||[])if(edit.index===i)el.append(document.createElement('br'),edit.name+' corrected from '+edit.before+' to 0');
      if(!r.archived)for(const shelf of info.locations||[]){
       if(!shelf.id||!shelf.qty)continue;
       const btn=document.createElement('button');
       btn.type='button';btn.className='danger';
       btn.textContent='Set '+shelf.name+' to zero ('+shelf.qty+' → 0)';
       btn.onclick=async()=>{
        if(!confirm('SKU '+item.sku+' · '+shelf.name+'\nChange SellerChamp from '+shelf.qty+' to 0 on this shelf only? Confirm you physically checked the shelf and found none.'))return;
        btn.disabled=true;
        try{
         r=await api(base+'/'+r.id+'/zero',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({index:i,version:r.version,id:shelf.id,name:shelf.name,before:shelf.qty})});
         draw();
        }catch(e){alert(e.message)}
        await check();
       };
       el.append(document.createElement('br'),btn);
      }
      return;
     }
     const prior=restocks?.[i];
     if(prior){
      el.append(document.createElement('br'),prior.state==='verified'?'Added '+prior.quantity+' to '+prior.shelf+' · Shelf verified':'Previous update unconfirmed. Verify in SellerChamp before adjusting.');
     }else if(info.locations&&r.reason!==4&&Number(item.qty)>0){
      const controls=document.createElement('div');
      controls.className='addStock';
      controls.innerHTML='<label>Shelf<input autocomplete="off" placeholder="Scan shelf"></label><label>Qty to add<input type="number" min="1" inputmode="numeric"></label><button type="button">Add to Inventory</button>';
      const [shelf,qty]=controls.querySelectorAll('input'),button=controls.querySelector('button');
      shelf.value=info.target||item.original||'';
      qty.value=qty.max=item.qty;
      button.onclick=async()=>{
       const location=shelf.value.trim(),quantity=Number(qty.value);
       if(!location||!Number.isSafeInteger(quantity)||quantity<1||quantity>Number(item.qty))return alert('Enter a shelf and quantity between 1 and '+item.qty+'.');
       const matches=info.locations.filter(x=>x.name.toUpperCase()===location.toUpperCase());
       if(matches.length>1)return alert('Duplicate shelf. Verify in SellerChamp.');
       const before=matches[0]?.qty??0;
       if(!confirm('SKU '+item.sku+' · Shelf '+location+'\n'+before+' + '+quantity+' → '+(before+quantity)+' units on this shelf.\nOnly add units missing from SellerChamp. Continue?'))return;
       button.disabled=true;button.textContent='Adding…';
       try{
        r=await api(base+'/'+r.id+'/restock',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({version:r.version,index:i,location,quantity,before,available:info.qty})});
        draw();
       }catch(e){alert(e.message);}
       await check();
      };
      el.append(controls);
     }
    });
   }catch{labels.forEach(el=>el.textContent='Unavailable');}
  }
  const refresh=document.createElement('button');
  refresh.className='secondary';refresh.textContent='Recheck SellerChamp inventory';
  refresh.onclick=check;body.append(refresh);
  box.ontoggle=()=>{if(box.open)check()};
  const form=document.createElement('div');
  body.append(form);
  async function save(reason,done,finish=false){
   form.querySelectorAll('input,select,button').forEach(el=>el.disabled=true);
   try{
    const selectChanged=r.reason!==reason;
    r=await api(base+'/'+r.id,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({reason,done,archive:finish,version:r.version})});
    if(selectChanged)check();
    if(finish)return load('Cancellation resolved.');
   }catch(e){alert(e.message);}
   draw();
  }
  function draw(){
   const steps=reasons[r.reason], n=r.done.filter(Boolean).length;
   summary.innerHTML=(r.items.map(i=>esc(i.title||i.sku)).join('<br>')||'Title unavailable')+'<p class="hint">Order '+esc(r.number)+' · SKU '+esc(r.items.map(i=>i.sku).join(', '))+' · '+(r.date?'Cancelled '+date(r.date):r.updated?'Updated '+date(r.updated):'Date unavailable')+'</p>'+esc(steps?.[0]||'Select cancellation reason')+(steps?' · '+n+'/'+r.done.length:'');
   form.innerHTML=r.archived?'<p>Resolved '+date(r.archived)+'</p>':'<label>Cancellation reason<select><option disabled selected>Choose a reason</option>'+reasons.map(([name],i)=>'<option value="'+i+'" '+(i===r.reason?'selected':'')+'>'+esc(name)+'</option>').join('')+'</select></label>';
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
   btn.className='finish';if(n===r.done.length){btn.style.background='#087854';btn.style.color='white';}btn.textContent='Mark as Resolved';btn.disabled=n!==r.done.length;
   btn.onclick=()=>save(r.reason,r.done,true);form.append(btn);
  }
  draw();return box;
 }
 async function load(note='',scan=false){
  if(loading)return;
  loading=true;fetchBtn.disabled=true;
  msg.textContent=scan?'Checking the last 6 months…':'Loading…';
  try{
   if(scan){
    const result=await api(base+'/fetch',{method:'POST'});
    note=result.added+' new cancellations imported.';
    archive=false;
   }
   let data=await api(base);
   if(!scan&&!data.sixMonths){
    msg.textContent='Importing the last 6 months…';
    try{
     const result=await api(base+'/fetch',{method:'POST'});
     data=await api(base);
     note=result.added+' new cancellations imported.';
    }catch(e){note=e.message;}
   }
   reasons=data.reasons;
   const pending=data.rows.filter(r=>!r.archived).length;
   $('#cancelCount').textContent=pending;
   $('#lastScan').textContent='Last successful check · '+(data.checked?date(data.checked):'Never')+' · 6 months of updates';
   $('#pendingC').textContent='Pending ('+pending+')';
   $('#archivedC').textContent='Resolved ('+(data.rows.length-pending)+')';
   $('#pendingC').className=archive?'secondary':'';
   $('#archivedC').className=archive?'':'secondary';
   const rows=data.rows.filter(r=>!!r.archived===archive).sort((a,b)=>Date.parse(b.archived||b.date||b.updated)-Date.parse(a.archived||a.date||a.updated));
   list.replaceChildren(...rows.map(card));
   msg.textContent=note+(rows.length?'':archive?' No resolved cancellations.':' No pending cancellations.');
  }catch(e){msg.textContent=e.message;}
  finally{loading=false;fetchBtn.disabled=false;}
 }
 fetchBtn.onclick=()=>load('',true);
 $('#pendingC').onclick=()=>{archive=false;load()};
 $('#archivedC').onclick=()=>{archive=true;load()};
 load();
})();
