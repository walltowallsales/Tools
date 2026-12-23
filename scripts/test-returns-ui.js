'use strict';
const assert=require('assert/strict'),vm=require('vm'),fs=require('fs'),path=require('path');
const src=fs.readFileSync(path.join(__dirname,'../modules/returns/public/app.js'),'utf8');
const esc=v=>String(v??'').replace(/&/g,'&amp;').replace(/</g,'&lt;');
(async()=>{const nodes=new Map();const node=id=>{if(!nodes.has(id))nodes.set(id,{value:'',textContent:'',innerHTML:'',open:false,children:[],showModal(){this.open=true},close(){this.open=false},appendChild(x){this.children.push(x)}});return nodes.get(id)};
const ctx={$:node,esc,queueRows:[{id:'1',sku:'2609-44261',title:'Heyco Connector',location:'A1'},{id:'2',sku:'2510-42859',title:'Watlow Heater',location:'A2'}]};vm.createContext(ctx);const start=src.indexOf('function renderQueue()'),end=src.indexOf('\nwindow.deleteReturn',start);vm.runInContext(src.slice(start,end),ctx);node('#queueSearch').value='4426';vm.runInContext('renderQueue()',ctx);assert(node('#queue').innerHTML.includes('Heyco Connector'));assert(!node('#queue').innerHTML.includes('Watlow Heater'));node('#queueSearch').value='HEATER';vm.runInContext('renderQueue()',ctx);assert(node('#queue').innerHTML.includes('Watlow Heater'));assert(!node('#queue').innerHTML.includes('Heyco Connector'));node('#queueSearch').value='';vm.runInContext('renderQueue()',ctx);assert(!node('#queue').innerHTML.includes('Returns to Process:'));
let fail=false,calls=[];Object.assign(ctx,{window:{},document:{createElement:()=>({})},api:async(url,opt)=>{calls.push({url,opt});if(url==='/api/returns/r')return {return:{processing_operation:{}}};if(fail)throw Error('Update not yet verified');return {verified:true,archived:true,sku:'ABC',title:'Pump',location:'A1',before_quantity:3,quantity_available:5,before_reserve:1,reserve_quantity:3,marketplace_status:'active'}},loadQueue:async()=>{},showSignalMessage:()=>{}});node('#normalLoc').value='A1';node('#normalQty').value=2;node('#reserveLoc').value='A1';node('#reserveQty').value=2;
vm.runInContext(src.slice(src.indexOf('let returnActionBusy=false;'),src.indexOf('window.doAdd=id=>')),ctx);
for(const mode of ['normal','reserve']){node('#returnDialog').open=true;await vm.runInContext(`runVerifiedReturn('r','${mode}')`,ctx);assert(node('#resultDialog').open);assert(!node('#returnDialog').open);assert(node('#processMsg').innerHTML.includes('Verified & Archived'));if(mode==='reserve')assert(node('#processMsg').innerHTML.includes('Reserve:'));assert(calls.at(-1).url.endsWith(mode==='reserve'?'add-reserve':'add-inventory'));}
fail=true;node('#returnDialog').open=true;await vm.runInContext("runVerifiedReturn('r','reserve')",ctx);assert(node('#returnDialog').open,'failure leaves processing form open');assert.equal(node('#processMsg').textContent,'Update not yet verified');assert.equal(node('#processMsg').children.at(-1).textContent,'Recheck Saved Update');
console.log('Returns UI handlers passed: partial SKU/title filtering, visible popup progress/results, normal/reserve routing, failure retains return with recheck.');})().catch(e=>{console.error(e);process.exitCode=1});

(async()=>{
 const elements={},node=id=>elements[id]??={value:""},start=src.indexOf("function renderQueue()"),end=src.indexOf("window.deleteReturn",start);
 const rows=[{id:'a',location:'S723',product_id:'p'},{id:'b',location:'B2'},{id:'c',location:'C3'}];
 const test={queueRows:rows,$:node,esc,document:{getElementById:()=>null},api:async url=>{
 if(url.includes('/b/'))throw Error('offline');
 return {inv:url.includes('/a/')?[{location:'C0514'}]:[{location:'D1'},{location:'D2'}]};
 }};
 vm.createContext(test);
 vm.runInContext(src.slice(src.indexOf('let queueGeneration'),src.indexOf('async function loadQueue()'))+src.slice(start,end),test);
 await test.fetchQueueShelves(rows,0);
 node('#queueSearch').value='';
 test.renderQueue();
 const html=node('#queue').innerHTML;
 for(const value of ['Current Location:', 'C0514','Order Location: S723','Unavailable','D1 &amp; D2'])assert(html.includes(value),value);
 console.log('Warehouse dual locations passed');
})().catch(e=>{console.error(e);process.exitCode=1});
