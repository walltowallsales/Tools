'use strict';

const express = require('express');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = process.env.PORT || 3000;
const TOKEN = process.env.SELLERCHAMP_TOKEN || '';
const APP_PIN = process.env.APP_PIN || '';
const SC_BASE = (process.env.SELLERCHAMP_BASE_URL || 'https://app.sellerchamp.com').replace(/\/$/, '');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const SEARCH_INDEX_FILE = path.join(DATA_DIR, 'move-product-search-index.json');
const BATCH_INDEX_FILE = path.join(DATA_DIR, 'tag-batch-search-index.json');
const SEARCH_INDEX_MAX_AGE_MS = 24 * 60 * 60 * 1000;
fs.mkdirSync(DATA_DIR, { recursive: true });

let searchIndex = [];
let searchIndexUpdatedAt = null;
let searchIndexBuilding = false;
let searchIndexError = '';
let searchIndexPromise = null;
let searchIndexMtimeMs = 0;

app.use(express.json({ limit: '200kb' }));
app.use(express.static(path.join(__dirname, 'public')));

function assertConfigured(req, res, next) {
  if (!TOKEN) return res.status(503).json({ error: 'SELLERCHAMP_TOKEN is not configured on the server.' });
  next();
}

function checkPin(req, res, next) {
  if (!APP_PIN) return next();
  const pin = req.get('x-app-pin') || '';
  if (pin !== APP_PIN) return res.status(401).json({ error: 'Incorrect app PIN.' });
  next();
}

app.use('/api', assertConfigured, checkPin);

async function scFetch(endpoint, options = {}) {
  const response = await fetch(`${SC_BASE}${endpoint}`, {
    ...options,
    headers: {
      'Token': TOKEN,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });

  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }

  if (!response.ok) {
    const err = new Error(`SellerChamp returned ${response.status}`);
    err.status = response.status;
    err.data = data;
    throw err;
  }
  return data;
}

function indexRowsFromProduct(p) {
  const variants = Array.isArray(p.variants) ? p.variants : [];
  const listingTitles = [p.title,p.product_title,p.marketplace_title,p.listing_title,p.ebay_title,
    ...variants.flatMap(v => [v.title,v.product_title,v.marketplace_title,v.listing_title]),
    ...(Array.isArray(p.product_listings) ? p.product_listings.map(v => v.title) : []),
    ...(Array.isArray(p.marketplace_listings) ? p.marketplace_listings.map(v => v.title) : [])
  ].filter(value => typeof value === 'string' && value.trim());
  const parentSku = String(p.sku || p.custom_catalogue_sku || p.catalogue_sku || '');
  const rawTags = p.tags_array ?? p.tags ?? p.tag_list ?? p.product_tags ?? [];
  const tags = (Array.isArray(rawTags) ? rawTags : String(rawTags).split(','))
    .map(tag => typeof tag === 'string' ? tag.trim() : String(tag?.name || tag?.tag || '').trim()).filter(Boolean);
  const locations = (Array.isArray(p.inventory_locations) ? p.inventory_locations : [])
    .map(location => ({ location:String(location.location || ''), quantity:Number(location.quantity_available || 0) }));
  if (!locations.length && (p.item_location || p.bin_location || p.warehouse_location)) {
    locations.push({ location:String(p.item_location || p.bin_location || p.warehouse_location), quantity:Number(p.quantity_available || 0) });
  }
  const base = {
    id: p.id || '',
    title: String(listingTitles[0] || ''),
    search_titles: [...new Set(listingTitles)],
    image: p.primary_image || p.primary_image_url || p.image_url || p.image ||
      p.product_images?.[0]?.large_image_url || p.product_images?.[0]?.image_url || '',
    quantity_available: Number(p.quantity_available || 0),
    tags,
    locations,
    status: String(p.marketplace_status || p.status || ''),
    source: 'product'
  };
  const rows = [{
    ...base,
    sku: parentSku,
    upc: String(p.upc || p.barcode || '')
  }];
  for (const variant of variants) {
    const variantSku = String(variant.sku || variant.custom_catalogue_sku || variant.catalogue_sku || '');
    const variantUpc = String(variant.upc || variant.barcode || '');
    if (variantSku) rows.push({ ...base, sku: variantSku, upc: '', title: variant.title || base.title });
    if (variantUpc) rows.push({ ...base, sku: parentSku || variantSku, upc: variantUpc });
  }
  return rows.filter(row => row.sku || row.upc || row.title);
}

function loadSearchIndex() {
  try {
    const stat = fs.statSync(SEARCH_INDEX_FILE);
    if (stat.mtimeMs === searchIndexMtimeMs && searchIndex.length) return;
    const saved = JSON.parse(fs.readFileSync(SEARCH_INDEX_FILE, 'utf8'));
    if (Array.isArray(saved.items)) searchIndex = saved.items;
    searchIndexUpdatedAt = saved.updated_at || null;
    searchIndexMtimeMs = stat.mtimeMs;
  } catch {}
}

function listingIndexReady() {
  try { const index=JSON.parse(fs.readFileSync(BATCH_INDEX_FILE, 'utf8'));return index.includes_untagged === true && index.includes_listing_titles === true; }
  catch { return false; }
}

async function rebuildSearchIndex() {
  if (searchIndexPromise) return searchIndexPromise;
  searchIndexBuilding = true;
  searchIndexError = '';
  searchIndexPromise = (async () => {
    const next = [];
    const seen = new Set();
    const previousById = new Map(searchIndex.map(row => [String(row.id || ''), row]));
    const pageSize = 100;
    for (let page = 1; page <= 5000; page += 1) {
      // Use the same Products collection endpoint as the working Auction module.
      // The .json variant can omit tags_array and must not overwrite the shared
      // tag index with tagless records.
      const data = await scFetch(`/api/products?page=${page}&page_size=${pageSize}`);
      const products = Array.isArray(data.products) ? data.products : [];
      if (!products.length) break;
      for (const product of products) {
        for (const row of indexRowsFromProduct(product)) {
          const previous = previousById.get(String(row.id || ''));
          if (previous) {
            if (!row.tags?.length && previous.tags?.length) row.tags = previous.tags;
            if (!row.locations?.length && previous.locations?.length) row.locations = previous.locations;
          }
          const key = `${row.id}|${row.sku.toLowerCase()}|${row.upc.toLowerCase()}`;
          if (!seen.has(key)) { seen.add(key); next.push(row); }
        }
      }
      if (products.length < pageSize) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const updatedAt = new Date().toISOString();
    const temporary = `${SEARCH_INDEX_FILE}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify({ updated_at: updatedAt, items: next }));
    fs.renameSync(temporary, SEARCH_INDEX_FILE);
    searchIndex = next;
    searchIndexUpdatedAt = updatedAt;
    searchIndexMtimeMs = fs.statSync(SEARCH_INDEX_FILE).mtimeMs;
    return { count: next.length, updated_at: updatedAt };
  })().catch(error => {
    searchIndexError = error.message || 'Search index refresh failed.';
    throw error;
  }).finally(() => {
    searchIndexBuilding = false;
    searchIndexPromise = null;
  });
  return searchIndexPromise;
}

function searchLocalIndex(query) {
  const needle = query.toLowerCase();
  let batchRows = [];
  try {
    const saved = JSON.parse(fs.readFileSync(BATCH_INDEX_FILE, 'utf8'));
    if (Array.isArray(saved.items)) batchRows = saved.items;
  } catch {}
  return [...searchIndex, ...batchRows].map(row => {
    const sku = String(row.sku || '');
    const upc = String(row.upc || '');
    const titles = [row.title,...(Array.isArray(row.search_titles)?row.search_titles:[])].map(String);
    let score = 0;
    let matchLabel = '';
    if (sku.toLowerCase() === needle) { score = 500; matchLabel = 'SKU match'; }
    else if (upc.toLowerCase() === needle) { score = 490; matchLabel = 'UPC match'; }
    else if (sku.toLowerCase().startsWith(needle)) { score = 400; matchLabel = 'SKU match'; }
    else if (sku.toLowerCase().includes(needle)) { score = 350; matchLabel = 'SKU match'; }
    else if (upc.toLowerCase().includes(needle)) { score = 330; matchLabel = 'UPC match'; }
    else if (titles.some(title=>title.toLowerCase().startsWith(needle))) { score = 250; matchLabel = 'Title match'; }
    else if (titles.some(title=>title.toLowerCase().includes(needle))) { score = 200; matchLabel = 'Title match'; }
    return score ? { ...row, score, match_label: matchLabel,
      // A manifest listing ID is not a Product ID. Only pass a real product ID
      // to the live lookup; otherwise resolve the exact SKU in its Batch.
      product_id: row.source === 'batch' ? String(row.product_id || '') : String(row.id || '') } : null;
  }).filter(Boolean).sort((a,b) => b.score - a.score || a.sku.localeCompare(b.sku)).slice(0,30)
    .map(({ score, ...row }) => row);
}

loadSearchIndex();

const CHANGE_LOG_URL = 'https://script.google.com/macros/s/AKfycbw2UHYXOzZajklEXvHf-o5Ht1f6P6e4ifmzWVsRdbyUnVisv-23SUxRrlVr6QMgJk5ZpA/exec';
async function logChange(entry) {
  try {
    const response = await fetch(CHANGE_LOG_URL, {
      method:'POST', headers:{'Content-Type':'text/plain;charset=utf-8'},
      body:JSON.stringify(entry), redirect:'follow'
    });
    const text=await response.text(); let data={};
    try{data=JSON.parse(text)}catch{}
    if(!response.ok || data.success===false) return {logged:false,warning:data.error||`HTTP ${response.status}`};
    return {logged:true};
  } catch(e) { return {logged:false,warning:e.message||'Google Sheets logging failed'}; }
}

function normalizeMasterProduct(p) {
  return {
    mode: 'catalog',
    marketplace_status:p.marketplace_status, marketplace_name:p.marketplace_name,
    id: p.id,
    sku: p.catalogue_sku || '',
    catalogue_sku: p.catalogue_sku || '',
    upc: p.upc || '',
    asin: p.asin || '',
    title: p.title || '',
    image: p.primary_image || p.primary_image_url || p.image_url || p.image ||
      p.images?.[0]?.large_url || p.images?.[0]?.image_url || p.images?.[0]?.url || '',
    quantity_available: Number(p.quantity_available || 0),
    item_remarks: p.item_remarks || '',
    ebay_item_condition_id: p.ebay_item_condition_id ?? null,
    notes_product_id: p.id,
    locations: (p.inventory_locations || []).map(x => ({
      id: x.id || '',
      location: x.location || '',
      quantity_available: Number(x.quantity_available || 0)
    }))
  };
}

function normalizeLegacyProduct(p) {
  return {
    mode: 'legacy',
    marketplace_status:p.marketplace_status, marketplace_name:p.marketplace_name,
    id: p.id,
    sku: p.sku || '',
    catalogue_sku: p.custom_catalogue_sku || p.catalog_sku || '',
    upc: p.upc || '',
    asin: p.asin || '',
    title: p.title || '',
    item_location: p.item_location || '',
    image: p.primary_image || p.primary_image_url || p.image_url || p.image ||
      p.product_images?.[0]?.large_image_url || p.product_images?.[0]?.original_image_url ||
      p.product_images?.[0]?.image_url || p.product_images?.[0]?.url || '',
    quantity_available: Number(p.quantity_available || 0),
    quantity_listed: Number(p.quantity_listed || 0),
    marketplace_id: p.marketplace_id || '',
    list_status: p.list_status || '',
    item_remarks: p.item_remarks || '',
    ebay_item_condition_id: p.ebay_item_condition_id ?? null,
    notes_product_id: p.id,
    sellerchamp_product_url: `https://app.sellerchamp.com/products?sku=${encodeURIComponent(p.sku || p.custom_catalogue_sku || p.upc || '')}`,
    sellerchamp_batch_url: p.manifest_id ? `https://app.sellerchamp.com/manifests/${encodeURIComponent(p.manifest_id)}` : `https://app.sellerchamp.com/manifests`,
    locations: (p.inventory_locations || []).map(x => ({
      id: x.id || '',
      location: x.location || '',
      quantity_available: Number(x.quantity_available || 0),
      priority: Number(x.priority || 1),
      delete_if_empty: x.delete_if_empty !== false
    }))
  };
}

async function getLegacyProductForNotes(code) {
  const product = await lookupLegacy(code);
  return product ? {
    id: product.id,
    item_remarks: product.item_remarks || ''
  } : null;
}

function discoverNotesField(product) {
  if (!product || typeof product !== 'object') return null;

  // SellerChamp's public docs do not document the listing-card "Notes" field.
  // Prefer likely internal field names, then fall back to any top-level string
  // field whose key contains "note" (excluding item_remarks, which is a
  // different condition/remarks field).
  const preferred = [
    'notes',
    'product_notes',
    'internal_notes',
    'item_notes',
    'listing_notes',
    'seller_notes',
    'private_notes'
  ];

  for (const key of preferred) {
    if (Object.prototype.hasOwnProperty.call(product, key) && typeof product[key] === 'string') {
      return { field: key, value: product[key] };
    }
  }

  for (const [key, value] of Object.entries(product)) {
    if (key === 'item_remarks') continue;
    if (/note/i.test(key) && typeof value === 'string') return { field: key, value };
  }
  return null;
}

async function prependPreviousLocation(notesProductId, oldLocation) {
  if (!notesProductId) {
    return { updated: false, verified: false, warning: 'No standard SellerChamp listing was found for updating Notes.' };
  }

  // Read the live product first so the existing Notes text is never overwritten.
  const detail = await scFetch(`/api/products/${encodeURIComponent(notesProductId)}.json`);
  const product = detail.product || detail || {};
  const discovered = discoverNotesField(product);

  if (!discovered) {
    return {
      updated: false,
      verified: false,
      warning: 'SellerChamp did not expose the listing-card Notes field in this product API response. The location was moved, but Notes were left unchanged.',
      visible_note_fields: Object.keys(product).filter(k => /note|remark/i.test(k))
    };
  }

  const notesField = discovered.field;
  const currentNotes = discovered.value || '';
  const prefix = `Previously on ${String(oldLocation).trim()} - `;
  const newNotes = currentNotes.startsWith(prefix) ? currentNotes : prefix + currentNotes;

  await scFetch(`/api/products/${encodeURIComponent(notesProductId)}.json`, {
    method: 'PUT',
    body: JSON.stringify({ product: { [notesField]: newNotes } })
  });

  // Verify by rereading the product and rediscovering the Notes field.
  let verify = await scFetch(`/api/products/${encodeURIComponent(notesProductId)}.json`);
  let verifiedProduct = verify.product || verify || {};
  let verified = discoverNotesField(verifiedProduct);
  if (verified && verified.field === notesField && String(verified.value || '') === newNotes) {
    return { updated: true, verified: true, method: 'product_put', notes_field: notesField, notes: newNotes };
  }

  // Retry via bulk update. SellerChamp may accept more product attributes there
  // than are explicitly documented in the single-product endpoint.
  await scFetch('/api/products/bulk_update.json', {
    method: 'PUT',
    body: JSON.stringify({ products: [{ id: notesProductId, [notesField]: newNotes }] })
  });

  verify = await scFetch(`/api/products/${encodeURIComponent(notesProductId)}.json`);
  verifiedProduct = verify.product || verify || {};
  verified = discoverNotesField(verifiedProduct);
  if (verified && verified.field === notesField && String(verified.value || '') === newNotes) {
    return { updated: true, verified: true, method: 'bulk_update', notes_field: notesField, notes: newNotes };
  }

  return {
    updated: false,
    verified: false,
    notes_field: notesField,
    warning: `SellerChamp exposed the Notes field as “${notesField}”, but did not persist the Notes update through the public product API. The location move still succeeded.`,
    expected: newNotes,
    actual: verified && verified.field === notesField ? String(verified.value || '') : null
  };
}

async function lookupCatalog(code) {
  const attempts = [
    `/api/master_products?catalogue_sku=${encodeURIComponent(code)}&page=1&page_size=25`,
    `/api/master_products?upc=${encodeURIComponent(code)}&page=1&page_size=25`,
    `/api/master_products?asin=${encodeURIComponent(code)}&page=1&page_size=25`
  ];
  for (const endpoint of attempts) {
    try {
      const data = await scFetch(endpoint);
      const items = data.master_products || [];
      if (items.length) {
        const exact = items.find(p =>
          [p.catalogue_sku, p.upc, p.asin].filter(Boolean).some(v => String(v).toLowerCase() === code.toLowerCase())
        );
        if (exact) return normalizeMasterProduct(exact);
      }
    } catch (e) {
      // Catalog Sync disabled is a normal fallback case.
      if (![400, 404, 422].includes(e.status)) throw e;
    }
  }
  return null;
}

async function lookupLegacy(code,choose=false) {
  const attempts = [
    `/api/products.json?sku=${encodeURIComponent(code)}&page=1&page_size=25`,
    `/api/products.json?upc=${encodeURIComponent(code)}&page=1&page_size=25`,
    `/api/products.json?asin=${encodeURIComponent(code)}&page=1&page_size=25`
  ];
  for (const endpoint of attempts) {
    try {
      const data = await scFetch(endpoint);
      const items = data.products || [];
      if (items.length) {
        const matches = items.filter(p => [
          p.sku, p.upc, p.asin,
          ...(Array.isArray(p.variants) ? p.variants.flatMap(v => [v.sku, v.upc, v.barcode, v.asin]) : [])
        ].filter(Boolean).some(v => String(v).toLowerCase() === code.toLowerCase()));
        const exact=matches[0];
        if (!exact) continue;
        if(choose){
          loadSearchIndex();
          const key=code.toLowerCase();
          const byId=new Map();
          for(const row of searchIndex){
            if(row.id && row.source!=='batch' && [row.sku,row.upc,row.asin].some(v=>String(v||'').trim().toLowerCase()===key))
              byId.set(String(row.id),{...row,source:'product'});
          }
          for(const row of matches)if(row.id)byId.set(String(row.id),{...normalizeLegacyProduct(row),source:'product'});
          if(byId.size>1)return {choices:[...byId.values()]};
        }
        const exactVariant = (Array.isArray(exact.variants) ? exact.variants : []).find(v =>
          [v.sku, v.upc, v.barcode, v.asin].filter(Boolean).some(value => String(value).toLowerCase() === code.toLowerCase())
        );
        let p = exactVariant ? { ...exact, sku: exactVariant.sku || exact.sku, upc: exactVariant.upc || exactVariant.barcode || exact.upc } : exact;
        // Fetch full product detail when available so title/photo fields are complete.
        try {
          const detail = await scFetch(`/api/products/${encodeURIComponent(p.id)}.json`);
          const full = detail.product || detail || {};
          p = { ...p, ...full };
        } catch {}
        // Get authoritative location list because list/detail responses may omit/lag it.
        try {
          const locData = await scFetch(`/api/products/${encodeURIComponent(p.id)}/inventory_locations`);
          p.inventory_locations = locData.inventory_locations || p.inventory_locations || [];
        } catch {}
        return normalizeLegacyProduct(p);
      }
    } catch (e) {
      if (![400, 404].includes(e.status)) throw e;
    }
  }
  return null;
}


function indexedBatch(code){
 try{const saved=JSON.parse(fs.readFileSync(BATCH_INDEX_FILE,'utf8')),needle=String(code||'').trim().toLowerCase();return (saved.items||[]).find(x=>x.manifest_id&&[x.sku,x.upc].some(v=>v&&String(v).trim().toLowerCase()===needle))||null}catch{return null}
}
function attachBatchLink(product,row){
 if(!row)return product;
 product.batch_found=true;product.batch_lookup_skipped=false;product.manifest_id=row.manifest_id;product.manifest_name=row.manifest_name||'';
 product.sellerchamp_batch_url=`https://app.sellerchamp.com/manifests/${encodeURIComponent(row.manifest_id)}?product_listing%5Bquery%5D=${encodeURIComponent(product.sku||row.sku||'')}`;
 return product;
}
let batchMarketplaceAccounts = null;
async function batchFetch(path) {
  try { return await scFetch(path); }
  catch (e) {
    if (!/marketplace_account_id.*required/i.test(JSON.stringify(e.data || e.message))) throw e;
    if (!batchMarketplaceAccounts) {
      const data = await scFetch('/api/marketplace_accounts');
      batchMarketplaceAccounts = (data.marketplace_accounts || []).map(a => a.id).filter(Boolean);
    }
    if (!batchMarketplaceAccounts.length) throw new Error('No connected marketplace accounts were returned for Batch lookup.');
    const field = path.includes('/product_listings') ? 'product_listings' : 'manifests';
    const rows = [];
    for (const id of batchMarketplaceAccounts) {
      const data = await scFetch(`${path}${path.includes('?') ? '&' : '?'}marketplace_account_id=${encodeURIComponent(id)}`);
      let entries = data[field] || data[field === 'manifests' ? 'manifest' : 'product_listing'] || [];
      if (!Array.isArray(entries)) entries = [entries];
      rows.push(...entries);
    }
    return { [field]: [...new Map(rows.map(x => [String(x.id || JSON.stringify(x)), x])).values()] };
  }
}

async function findManifestForCode(code) {
  const needle = String(code || '').trim().toLowerCase();
  if (!needle) return null;

  const indexed=indexedBatch(code);
  if(indexed){
   for(let page=1;page<=100;page++){
    try{const data=await batchFetch(`/api/manifests/${encodeURIComponent(indexed.manifest_id)}/product_listings?page=${page}&page_size=100`);let rows=data.product_listings||data.product_listing||[];if(!Array.isArray(rows))rows=[rows];const match=rows.find(x=>[x.sku,x.alt_sku,x.upc,x.barcode,x.custom_catalogue_sku,x.catalogue_sku].some(v=>v&&String(v).trim().toLowerCase()===needle));if(match)return {manifest_id:indexed.manifest_id,manifest_name:indexed.manifest_name||'',listing:match,url:`https://app.sellerchamp.com/manifests/${encodeURIComponent(indexed.manifest_id)}?product_listing%5Bquery%5D=${encodeURIComponent(code)}`};if(rows.length<100)break}catch{break}
   }
  }
  // Marketplace Batches are SellerChamp Manifests. Search manifests newest-first,
  // then inspect each manifest's documented product_listings endpoint.
  const pageSize = 100;
  for (let page = 1; page <= 10; page++) {
    let data;
    try {
      data = await batchFetch(`/api/manifests?page=${page}&page_size=${pageSize}`);
    } catch (e) {
      if ([400,404].includes(e.status)) return null;
      throw e;
    }
    let list = data.manifests || data.manifest || [];
    if (!Array.isArray(list)) list = list ? [list] : [];
    if (!list.length) break;

    for (const manifest of list) {
      if (!manifest?.id) continue;
      for (let lp = 1; lp <= 20; lp++) {
        let listingData;
        try {
          listingData = await batchFetch(`/api/manifests/${encodeURIComponent(manifest.id)}/product_listings?page=${lp}&page_size=100`);
        } catch (e) {
          if ([400,404].includes(e.status)) break;
          throw e;
        }
        let rows = listingData.product_listings || listingData.product_listing || [];
        if (!Array.isArray(rows)) rows = rows ? [rows] : [];
        const matches = rows.filter(x => [
          x.sku, x.alt_sku, x.upc, x.barcode, x.asin,
          x.catalogue_sku, x.custom_catalogue_sku
        ].filter(Boolean).some(v => String(v).trim().toLowerCase() === needle));
        // SellerChamp's product_listing response exposes quantity_listed.
        // A positive quantity_listed is our strongest documented signal that
        // this Batch listing was submitted. Prefer it over draft/history rows.
        const match = matches.find(x => Number(x.quantity_listed || 0) > 0) || matches[0];
        if (match) {
          return {
            manifest_id: match.manifest_id || manifest.id,
            manifest_name: manifest.name || '',
            manifest_status: manifest.status || '',
            listing: match,
            url: `https://app.sellerchamp.com/manifests/${encodeURIComponent(match.manifest_id || manifest.id)}?product_listing%5Bquery%5D=${encodeURIComponent(code)}`
          };
        }
        if (rows.length < 100) break;
      }
    }
    if (list.length < pageSize) break;
  }
  return null;
}

async function lookupProductById(productId) {
  if (!productId) return null;
  try {
    const detail = await scFetch(`/api/products/${encodeURIComponent(productId)}.json`);
    const raw = detail.product || detail || {};
    if (!raw || !raw.id) return null;
    try {
      const locData = await scFetch(`/api/products/${encodeURIComponent(productId)}/inventory_locations`);
      raw.inventory_locations = locData.inventory_locations || raw.inventory_locations || [];
    } catch {}
    return normalizeLegacyProduct(raw);
  } catch (e) {
    if ([400,404].includes(e.status)) return null;
    throw e;
  }
}

function applyManifestMatch(product, match) {
  if (!product || !match) return product;
  const listing = match.listing || {};
  product.manifest_id = match.manifest_id;
  product.manifest_name = match.manifest_name;
  product.batch_listing_id = listing.id || '';
  product.batch_product_id = listing.product_id || '';
  product.manifest_status = match.manifest_status;
  product.sellerchamp_batch_url = match.url;
  product.batch_listing_id = listing.id || '';
  product.batch_found = true;

  // For an unsubmitted item, Products may legitimately show zero/no locations.
  // Use the manifest listing's own location/quantity for warehouse display.
  const batchLocation = listing.location || listing.item_location || '';
  // Products inventory always wins. A historical Batch match must never force a
  // submitted Product back into Batch mode. Only use Batch inventory as the
  // authoritative fallback when Products has BOTH no inventory-location records
  // AND no available quantity (the not-yet-submitted pattern).
  const hasProductLocations = Array.isArray(product.locations) && product.locations.length > 0;
  const hasProductQuantity = Number(product.quantity_available || 0) > 0;
  const batchWasSubmitted = Number(listing.quantity_listed || 0) > 0;
  product.batch_quantity_listed = Number(listing.quantity_listed || 0);
  product.batch_was_submitted = batchWasSubmitted;
  if (!batchWasSubmitted && !hasProductLocations && !hasProductQuantity && batchLocation) {
    const qty = Number(listing.quantity ?? listing.quantity_available ?? 0);
    product.locations = [{
      id: '',
      location: batchLocation,
      quantity_available: qty,
      priority: 1,
      delete_if_empty: false,
      source: 'batch'
    }];
    product.location_source = 'batch';
    product.mode = 'batch';
  } else {
    // Keep Batch metadata/button for history/navigation, but do not let it alter
    // the Product-mode write path.
    product.location_source = hasProductLocations ? 'product' : (product.location_source || 'product');
  }
  if (!product.title && listing.title) product.title = listing.title;
  if (!product.sku && listing.sku) product.sku = listing.sku;

  // Explicit workflow consumed by the UI. A historical Batch association alone
  // never selects Batch controls.
  const hasWritableProductLocation = Array.isArray(product.locations) &&
    product.locations.some(x => x && x.id && String(x.location || '').trim());
  product.workflow = hasWritableProductLocation ? 'product' :
    (product.location_source === 'batch' ? 'batch' : 'product');
  return product;
}

app.get('/api/status', async (req, res) => {
  try {
    let sharedStatus={};
    if(process.env.SHARED_INDEX_OWNER==='tags'){
      try{const response=await fetch(`${process.env.TAG_SORT_INTERNAL_URL||'http://127.0.0.1:3106'}/api/index-status`);if(response.ok)sharedStatus=await response.json()}catch{}
    }
    res.json({
      ok: true,
      version: '2.49.0',
      pinRequired: !!APP_PIN,
      accounts: [],
      search_index: {
        count: searchIndex.length,
        updated_at: searchIndexUpdatedAt,
        building: searchIndexBuilding||!!sharedStatus.building,
        phase: sharedStatus.progress?.phase||'',
        indexed_listings: sharedStatus.progress?.batches||0,
        rate_limited: sharedStatus.progress?.rate_limited||0,
        error: sharedStatus.error||searchIndexError,
        listing_index_ready: listingIndexReady()
      }
    });
  } catch (e) {
    res.status(e.status || 500).json({ error: 'Could not connect to SellerChamp.', details: e.data || e.message });
  }
});

app.post('/api/search-index/refresh', async (req, res) => {
  if (process.env.SHARED_INDEX_OWNER === 'tags') {
    try {
      const response = await fetch(`${process.env.TAG_SORT_INTERNAL_URL || 'http://127.0.0.1:3106'}/api/refresh`, { method:'POST', headers:{'Content-Type':'application/json'}, body:'{}' });
      const data = await response.json().catch(() => ({}));
      return res.status(response.status).json(data);
    } catch (error) {
      return res.status(503).json({ error:'The shared index service is still starting. Try again in a moment.', details:error.message });
    }
  }
  if (searchIndexBuilding) return res.status(202).json({ ok:true, building:true, count:searchIndex.length, updated_at:searchIndexUpdatedAt });
  rebuildSearchIndex().catch(error => console.error('Search index refresh failed:', error.message));
  res.status(202).json({ ok:true, building:true, count:searchIndex.length, updated_at:searchIndexUpdatedAt });
});

app.get('/api/match-details/:id',async(req,res)=>{
  res.set('Cache-Control','no-store');
  try{
    const id=req.params.id;
    const base='/api/products/'+encodeURIComponent(id);
    const data=await scFetch(base+'.json').catch(()=>null);
    const product=data?.product||data;
    const p=String(product?.id)===id?product:{};
    const locations=await scFetch(base+'/inventory_locations').catch(()=>null);
    const rows=locations?.inventory_locations;
    const names=list=>Array.isArray(list)?[...new Set(list.map(x=>String(x?.location||'').trim()).filter(Boolean))]:[];
    const live=names(rows);
    const shelves=live.length?live:Array.isArray(rows)&&!rows.length?[]:null;
    const count=v=>/^\d+$/.test(String(v))?Number(v):null;
    const reserve=count(p.reserve_quantity);
    res.json({sku:p.sku,market:p.marketplace_name,status:p.marketplace_status,
      stock:count(p.quantity_available),reserve,
      reserveShelf:p.reserve_quantity_location,condition:p.item_condition,
      listing:p.marketplace_id,shelves,detailShelves:names(p.inventory_locations)});
  }catch{res.status(502).json({error:'Product details unavailable'});}
});

app.get('/api/item-search', async (req,res)=>{
  const q=String(req.query.q||'').trim();
  if(q.length<2)return res.status(400).json({error:'Enter at least 2 characters from the SKU, UPC, or title.'});
  try{
    loadSearchIndex();
    const localResults=searchLocalIndex(q);
    if(localResults.length)return res.json({results:localResults,source:'local-index',updated_at:searchIndexUpdatedAt});

    const needle=q.toLowerCase(), candidates=[], seen=new Set();

    const addMatchingRows=(rows)=>{
      for(const p of rows){
        const titles=[p.title,p.product_title,p.marketplace_title,p.listing_title,p.ebay_title,
          ...(Array.isArray(p.variants)?p.variants.flatMap(v=>[v.title,v.product_title,v.marketplace_title,v.listing_title]):[]),
          ...(Array.isArray(p.product_listings)?p.product_listings.map(v=>v.title):[])]
          .filter(value=>typeof value==='string'&&value.trim());
        const title=String(titles[0]||'');
        const variants=Array.isArray(p.variants)?p.variants:[];
        const identifiers=[
          {type:'SKU',value:p.sku||p.custom_catalogue_sku||p.catalogue_sku||''},
          {type:'UPC',value:p.upc||p.barcode||''},
          ...variants.flatMap(v=>[
            {type:'SKU',value:v.sku||v.custom_catalogue_sku||v.catalogue_sku||''},
            {type:'UPC',value:v.upc||v.barcode||''}
          ])
        ].filter(item=>String(item.value||'').trim());
        const identifierMatch=identifiers.find(item=>String(item.value).toLowerCase().includes(needle));
        const titleMatch=titles.some(value=>value.toLowerCase().includes(needle));
        if(!identifierMatch&&!titleMatch)continue;
        const matchedSku=identifierMatch?.type==='SKU'?identifierMatch.value:'';
        const sku=matchedSku||p.sku||p.custom_catalogue_sku||p.catalogue_sku||variants.find(v=>v.sku)?.sku||p.upc||p.asin||'';
        if(!sku)continue;
        const upc=(identifierMatch?.type==='UPC'?identifierMatch.value:'')||p.upc||p.barcode||variants.find(v=>v.upc||v.barcode)?.upc||variants.find(v=>v.upc||v.barcode)?.barcode||'';
        const key=`${String(p.id||'')}|${String(sku).toLowerCase()}`;
        if(seen.has(key))continue;
        seen.add(key);
        candidates.push({
          id:p.id||'',sku,upc,title,source:'product',
          match_label:identifierMatch?`${identifierMatch.type} match`:'Title match',
          image:p.primary_image||p.primary_image_url||p.image_url||p.image||
            p.product_images?.[0]?.large_image_url||p.product_images?.[0]?.image_url||'',
          quantity_available:Number(p.quantity_available||0)
        });
        if(candidates.length>=30)break;
      }
    };

    // Filtered requests can find older products beyond the first catalogue pages.
    for(const filter of ['sku','upc','query']){
      try{
        const data=await scFetch(`/api/products.json?${filter}=${encodeURIComponent(q)}&page=1&page_size=100`);
        addMatchingRows(Array.isArray(data.products)?data.products:[]);
      }catch(e){
        if(![400,404,422].includes(e.status))throw e;
      }
      if(candidates.length>=30)break;
    }

    res.json({results:candidates.slice(0,30),source:'sellerchamp-live',updated_at:searchIndexUpdatedAt,listing_index_ready:listingIndexReady()});
  }catch(e){
    res.status(e.status||500).json({error:'SellerChamp item search failed.',details:e.data||e.message});
  }
});

app.get('/api/lookup', async (req, res) => {
  const code = String(req.query.code || '').trim();
  const productId = String(req.query.productId || '').trim();
  if (!code) return res.status(400).json({ error: 'Enter or scan an SKU/barcode.' });
  try {
    let product = productId ? await lookupProductById(productId) : await lookupLegacy(code,true);
    if(product?.choices)return res.json(product);
    if(productId){
      if(!product||String(product.id)!==productId)return res.status(404).json({error:'Selected product unavailable. Refresh search.'});
      product.workflow='product';
      const batch=indexedBatch(product.sku||code);
      if(batch&&String(batch.product_id)===productId)attachBatchLink(product,batch);
      return res.json({product});
    }
    if (!product && !productId) product = await lookupCatalog(code);

    // FAST PATH: if Products already returned a real inventory-location record,
    // it is immediately usable by this app. Do not scan Batches at all.
    if (product) {
      const hasWritableProductLocation = Array.isArray(product.locations) &&
        product.locations.some(x => x && x.id && String(x.location || '').trim());
      if (hasWritableProductLocation) {
        product.workflow = 'product';
        product.location_source = 'product';
        product.batch_found = false;
        product.batch_lookup_skipped = true;
        attachBatchLink(product,indexedBatch(product.sku||code));
        return res.json({ product });
      }
    }

    // Partial searches use this fast pass first. Do not scan every marketplace
    // Batch unless an exact result is selected or no Product search result exists.
    if (req.query.skipBatch === '1' && !/^\d{4}-\d{5}$/.test(code)) {
      return res.status(404).json({ error: `No exact SellerChamp Product matched “${code}”.` });
    }

    // SLOW FALLBACK: Products did not provide writable inventory. Only now search
    // SellerChamp Batches for an unsubmitted listing/location.
    let manifestMatch = null;
    try { manifestMatch = await findManifestForCode(code); } catch (e) {
      console.warn('Manifest lookup failed:', e.message);
      if (product) product.batch_lookup_error = 'Batch lookup failed. Please retry or check the Batch diagnostic.';
      else throw e;
    }

    if (manifestMatch && Number(manifestMatch.listing?.quantity_listed || 0) > 0 && manifestMatch.listing?.product_id) {
      // If the fallback discovers a submitted listing, follow its exact Product ID
      // once; this covers duplicate/draft Product rows without penalizing normal lookups.
      const submittedProduct = await lookupProductById(manifestMatch.listing.product_id);
      if (submittedProduct) {
        const hasSubmittedLocation = Array.isArray(submittedProduct.locations) &&
          submittedProduct.locations.some(x => x && x.id && String(x.location || '').trim());
        if (hasSubmittedLocation) {
          submittedProduct.workflow = 'product';
          submittedProduct.location_source = 'product';
          submittedProduct.submitted_from_batch = true;
          submittedProduct.batch_found = true;
          submittedProduct.manifest_id = manifestMatch.manifest_id;
          submittedProduct.manifest_name = manifestMatch.manifest_name;
          submittedProduct.sellerchamp_batch_url = manifestMatch.url;
          return res.json({ product: submittedProduct });
        }
        product = submittedProduct;
      }
    }

    if (product) {
      applyManifestMatch(product, manifestMatch);
      if (!product.workflow) product.workflow = product.location_source === 'batch' ? 'batch' : 'product';
      return res.json({ product });
    }

    // A listing can exist in an unsubmitted manifest before a usable Products
    // record exists. Still return it so the exact Batch button and location show.
    if (manifestMatch) {
      const x = manifestMatch.listing || {};
      const qty = Number(x.quantity_available ?? x.quantity ?? 0);
      return res.json({ product: {
        mode: 'batch',
        marketplace_status:x.marketplace_status, marketplace_name:x.marketplace_name,
        workflow: 'batch',
        id: x.product_id || x.id || '',
        sku: x.sku || code,
        catalogue_sku: x.catalogue_sku || x.custom_catalogue_sku || '',
        upc: x.upc || '',
        asin: x.asin || '',
        title: x.title || '',
        image: x.primary_image || x.image_url || '',
        locations: (x.location || x.item_location) ? [{id:'',location:(x.location || x.item_location),quantity_available:qty,source:'batch'}] : [],
        manifest_id: manifestMatch.manifest_id,
        manifest_name: manifestMatch.manifest_name,
        manifest_status: manifestMatch.manifest_status,
        batch_listing_id: x.id || '',
        batch_found: true,
        location_source: 'batch',
        sellerchamp_batch_url: manifestMatch.url
      }});
    }

    res.status(404).json({ error: `No SellerChamp item matched “${code}”.` });
  } catch (e) {
    res.status(e.status || 500).json({ error: 'SellerChamp lookup failed.', details: e.data || e.message });
  }
});

app.get('/api/batch-diagnostic', async (req, res) => {
  const code = String(req.query.code || '').trim();
  if (!code) return res.status(400).json({error:'Enter a SKU.'});
  try {
    const match = await findManifestForCode(code);
    if (!match) return res.json({ok:true,found:false,sku:code});
    const x=match.listing||{};
    res.json({
      ok:true, found:true, sku:code,
      manifest_id:match.manifest_id,
      manifest_name:match.manifest_name,
      manifest_status:match.manifest_status,
      product_listing_id:x.id||'',
      product_id:x.product_id||'',
      listing_sku:x.sku||'',
      location:x.location||x.item_location||'',
      quantity:Number(x.quantity ?? x.quantity_available ?? 0),
      quantity_listed:Number(x.quantity_listed || 0),
      list_status:x.list_status || '',
      considered_submitted:Number(x.quantity_listed || 0) > 0,
      url:match.url
    });
  } catch(e) {
    res.status(e.status||500).json({error:'Batch diagnostic failed.',details:e.data||e.message});
  }
});


const restocking=new Set();
app.post('/api/restock',async(req,res)=>{
  const {productId,sku,quantity,location,mode}=req.body||{};
  const shelf=typeof location==='string'?location.trim():'';
  if(mode!=='legacy'||typeof productId!=='string'||!productId.trim()||!sku||!shelf||!Number.isSafeInteger(quantity)||quantity<1)
    return res.status(400).json({error:'Choose a product, shelf and positive whole quantity.'});
  if(restocking.has(productId))return res.status(409).json({error:'Restock in progress. Refresh before continuing.'});
  restocking.add(productId);
  let attempted=false;
  try{
    const base='/api/products/'+encodeURIComponent(productId);
    const path=base+'/inventory_locations';
    const detail=await scFetch(base+'.json');
    const p=detail.product||detail;
    const incremental=req.body.before!==undefined;
    if(incremental&&(!process.env.SUITE_INTERNAL_KEY||req.headers['x-suite-internal']!==process.env.SUITE_INTERNAL_KEY))
      return res.status(409).json({error:'Open the cancellation again.'});
    const count=v=>typeof v==='number'||(typeof v==='string'&&/^\d+$/.test(v))?Number(v):NaN;
    const available=incremental?req.body.available:0;
    if(String(p.id)!==productId||p.sku!==sku||!Number.isSafeInteger(available)||available<0||count(p.quantity_available)!==available)
      return res.status(409).json({error:'Product or quantity changed. Recheck inventory.'});
    const rows=(await scFetch(path)).inventory_locations;
    if(!Array.isArray(rows)||!rows.every(x=>incremental?Number.isSafeInteger(count(x.quantity_available))&&count(x.quantity_available)>=0:count(x.quantity_available)===0))
      return res.status(409).json({error:'Could not verify shelf quantities.'});
    const matches=list=>list.filter(x=>String(x.location||'').trim().toUpperCase()===shelf.toUpperCase());
    const found=matches(rows), existing=found[0];
    if(found.length>1||(existing&&!existing.id))return res.status(409).json({error:'Ambiguous shelf. Check SellerChamp.'});
    const old=existing?count(existing.quantity_available):0;
    const total=old+quantity;
    if(!Number.isSafeInteger(total)||(incremental&&req.body.before!==old))
      return res.status(409).json({error:'Shelf count changed. Recheck inventory.'});
    const target=existing?.location||shelf;
    attempted=true;
    await scFetch(existing?path+'/'+encodeURIComponent(existing.id):path,{
      method:existing?'PUT':'POST',body:JSON.stringify({inventory_location:{
        location:target,quantity_available:total,priority:existing?.priority||1,delete_if_empty:existing?.delete_if_empty!==false
      }})
    });
    const after=matches((await scFetch(path)).inventory_locations);
    if(after.length!==1||count(after[0].quantity_available)!==total)throw Error('Unverified');
    await logChange({app:'Location Mover',action:'Restocked',sku,title:p.title,oldLocation:'',newLocation:target,quantity,details:'Shelf '+old+' → '+total}).catch(()=>{});
    res.json({success:true,location:target,quantity});
  }catch(e){
    res.status(502).json({error:attempted?'Update unconfirmed. Check SellerChamp before retrying.':'Could not verify inventory. No update sent.'});
  }finally{restocking.delete(productId);}
});

app.post('/api/update-location-quantity', async (req,res)=>{
  const {mode,productId,locationId,location,newQuantity,sku,title}=req.body||{};
  if(mode==='batch') return res.status(409).json({error:'Batch quantities must be changed in SellerChamp.'});
  if(mode!=='legacy') return res.status(409).json({error:'Quantity update is only enabled for standard SellerChamp inventory locations.'});
  const qty=Number(newQuantity);
  if(!productId || !locationId || !Number.isInteger(qty) || qty<0) return res.status(400).json({error:'Product, location, and a whole-number quantity of 0 or greater are required.'});
  try{
    const beforeData=await scFetch(`/api/products/${encodeURIComponent(productId)}/inventory_locations`);
    const before=(beforeData.inventory_locations||[]).find(x=>String(x.id)===String(locationId));
    if(!before) return res.status(404).json({error:'The inventory location no longer exists. Look the item up again.'});
    const oldQty=Number(before.quantity_available||0);
    const payload={inventory_location:{
      location:String(before.location||location||'').trim(),
      quantity_available:qty,
      delete_if_empty:before.delete_if_empty!==false,
      priority:Number(before.priority||1)
    }};
    await scFetch(`/api/products/${encodeURIComponent(productId)}/inventory_locations/${encodeURIComponent(before.id)}`,{
      method:'PUT',body:JSON.stringify(payload)
    });
    const afterData=await scFetch(`/api/products/${encodeURIComponent(productId)}/inventory_locations`);
    const after=(afterData.inventory_locations||[]).find(x=>String(x.id)===String(locationId));
    if(!after || Number(after.quantity_available)!==qty)
      return res.status(409).json({error:'SellerChamp did not confirm the quantity change. No success was reported.'});
    let log={logged:false};
    try{log=await logChange({
      app:'Location Mover',action:'Quantity Updated',sku:sku||'',title:title||'',
      oldLocation:String(before.location||location||''),newLocation:String(before.location||location||''),
      quantity:qty,details:`Quantity changed from ${oldQty} to ${qty}`
    });}catch(e){log={logged:false,warning:e.message||'Google Sheets logging failed'};}
    return res.json({success:true,oldQuantity:oldQty,newQuantity:qty,location:after.location,log});
  }catch(e){return res.status(e.status||500).json({error:'SellerChamp quantity update failed.',details:e.data||e.message});}
});

app.post('/api/move', async (req, res) => {
  const { mode, productId, fromLocation, toLocation, quantity, allQuantity, sourceLocationId, manifestId, batchListingId, sku, title } = req.body || {};
  if (mode === 'batch') {
    return res.status(409).json({
      error:'Batch location moves are temporarily disabled for safety. Open the SellerChamp Batch and edit the existing listing there.'
    });
  }

  if (!productId || !fromLocation || !toLocation) return res.status(400).json({ error: 'Product, source location, and destination location are required.' });
  if (String(fromLocation).trim().toLowerCase() === String(toLocation).trim().toLowerCase()) return res.status(400).json({ error: 'The new location is the same as the current location.' });

  try {
if (mode === 'catalog') {
      const body = {
        master_product_id: productId,
        inventory_action: 'transfer',
        from_location: String(fromLocation).trim(),
        location: String(toLocation).trim()
      };
      if (allQuantity) body.all_quantity = true;
      else {
        const q = Number(quantity);
        if (!Number.isInteger(q) || q <= 0) return res.status(400).json({ error: 'Quantity must be a whole number greater than zero.' });
        body.quantity = q;
      }
      const data = await scFetch('/api/master_product_inventory_locations/update_quantities', {
        method: 'POST', body: JSON.stringify(body)
      });

      let log={logged:false};
      try {
        log=await logChange({
          app:'Location Mover', action:'Location Move', sku:sku||'', title:title||'',
          oldLocation:String(fromLocation).trim(), newLocation:String(toLocation).trim(),
          quantity:allQuantity ? '' : Number(quantity),
          details:allQuantity ? 'Moved all quantity from source location' : ''
        });
      } catch(e) { log={logged:false,warning:e.message||'Google Sheets logging failed'}; }
      return res.json({ok:true,mode:'catalog',result:data,log});
    }

    if (mode === 'legacy') {
      if (!sourceLocationId) return res.status(400).json({ error: 'Legacy SellerChamp location ID is missing. Look the item up again.' });
      if (!allQuantity) return res.status(400).json({ error: 'Partial moves require SellerChamp Catalog Sync. In legacy mode, move the full quantity at this location.' });

      const locData = await scFetch(`/api/products/${encodeURIComponent(productId)}/inventory_locations`);
      const source = (locData.inventory_locations || []).find(x => x.id === sourceLocationId || x.location === fromLocation);
      if (!source) return res.status(404).json({ error: 'The source location no longer exists. Look the item up again.' });

      const payload = {
        inventory_location: {
          location: String(toLocation).trim(),
          quantity_available: Number(source.quantity_available || 0),
          delete_if_empty: source.delete_if_empty !== false,
          priority: Number(source.priority || 1)
        }
      };
      const data = await scFetch(`/api/products/${encodeURIComponent(productId)}/inventory_locations/${encodeURIComponent(source.id)}`, {
        method: 'PUT', body: JSON.stringify(payload)
      });

      let log={logged:false};
      try {
        log=await logChange({
          app:'Location Mover', action:'Location Move', sku:sku||'', title:title||'',
          oldLocation:String(fromLocation).trim(), newLocation:String(toLocation).trim(),
          quantity:Number(source.quantity_available||0),
          details:'Moved full quantity from source location'
        });
      } catch(e) { log={logged:false,warning:e.message||'Google Sheets logging failed'}; }
      return res.json({ok:true,mode:'legacy',result:data,log});
    }

    res.status(400).json({ error: 'Unknown inventory mode. Look the item up again.' });
  } catch (e) {
    const details = e.data || e.message;
    const error = e.status === 422 ? 'SellerChamp rejected the inventory change.' : 'SellerChamp move failed.';
    res.status(e.status || 500).json({ error, details });
  }
});


app.delete('/api/inventory-location', async (req, res) => {
  const { productId, locationId, sku, title } = req.body || {};
  if (!productId || !locationId) return res.status(400).json({ error: 'Product ID and location ID are required.' });
  try {
    const locData = await scFetch(`/api/products/${encodeURIComponent(productId)}/inventory_locations`);
    const location = (locData.inventory_locations || []).find(x => String(x.id) === String(locationId));
    if (!location) return res.status(404).json({ error: 'That inventory location no longer exists.' });

    // Safety check: never delete a location unless SellerChamp currently reports Qty 0.
    if (Number(location.quantity_available || 0) !== 0) {
      return res.status(409).json({ error: 'This location no longer has quantity zero, so it was not deleted.' });
    }

    const payload = {
      inventory_location: {
        location: String(location.location || ''),
        quantity_available: 0,
        delete_if_empty: true,
        priority: Number(location.priority || 1)
      }
    };
    const data = await scFetch(`/api/products/${encodeURIComponent(productId)}/inventory_locations/${encodeURIComponent(locationId)}`, {
      method: 'PUT',
      body: JSON.stringify(payload)
    });

    // Verify SellerChamp actually removed the zero-quantity location.
    const verify = await scFetch(`/api/products/${encodeURIComponent(productId)}/inventory_locations`);
    const stillThere = (verify.inventory_locations || []).some(x => String(x.id) === String(locationId));
    if (stillThere) {
      return res.status(409).json({ error: 'SellerChamp accepted the cleanup request, but the zero-quantity location is still present.' });
    }
    const log=await logChange({
      app:'Location Mover',action:'Zero-Quantity Location Deleted',sku:sku||'',title:title||'',
      oldLocation:location.location||'(blank)',newLocation:'',quantity:0,
      details:'Removed zero-quantity inventory location'
    });
    res.json({ok:true,deletedLocation:location.location||'(blank)',result:data,log});
  } catch (e) {
    res.status(e.status || 500).json({ error: 'SellerChamp could not delete the zero-quantity location.', details: e.data || e.message });
  }
});

app.get('/api/locations', async (req, res) => {
  const query = String(req.query.q || '').trim();
  try {
    const data = await scFetch(`/api/master_product_inventory_locations?query=${encodeURIComponent(query)}&page=1&page_size=50`);
    res.json({ locations: data.inventory_locations || data.locations || [] });
  } catch (e) {
    // Catalog Sync may be disabled; autocomplete is optional.
    res.json({ locations: [] });
  }
});

app.use((req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.listen(PORT, () => {
  console.log(`SellerChamp Location Mover running on port ${PORT}`);
  const age = searchIndexUpdatedAt ? Date.now() - new Date(searchIndexUpdatedAt).getTime() : Infinity;
  if (process.env.SHARED_INDEX_OWNER !== 'tags' && age >= SEARCH_INDEX_MAX_AGE_MS) {
    rebuildSearchIndex().catch(error => console.error('Initial search index refresh failed:', error.message));
  }
});

if (process.env.SHARED_INDEX_OWNER !== 'tags') {
  setInterval(() => {
    rebuildSearchIndex().catch(error => console.error('Scheduled search index refresh failed:', error.message));
  }, SEARCH_INDEX_MAX_AGE_MS).unref();
}
