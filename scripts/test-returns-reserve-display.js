const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('modules/returns/server.js', 'utf8');
const body = source.slice(source.indexOf('async function freshProduct('), source.indexOf('async function addAtLocation'));

async function check(primary, alternate, expected) {
  const calls = [];
  const context = vm.createContext({
    sc: async url => {
      calls.push(url);
      const response = url.endsWith('.json') ? alternate : primary;
      if (!response) throw Error('Unavailable');
      return {product: {id: 'p', ...response}};
    }
  });
  vm.runInContext(body, context);
  const product = await context.freshProduct('p');
  assert.deepEqual([product.reserve_quantity, product.reserve_quantity_location], expected);
  assert.equal(calls[0], '/api/products/p');
  assert.ok(calls.every(url => /^\/api\/products\/p(?:\.json)?$/.test(url)));
  if (primary?.reserve_quantity !== undefined) assert.equal(calls.length, 1);
}

(async () => {
  await check({reserve_quantity: 1, reserve_quantity_location: 'C0831'}, null, [1, 'C0831']);
  await check({reserve_quantity: 0}, {reserve_quantity: 7}, [0, undefined]);
  await check({}, {reserve_quantity: '7', reserve_quantity_location: 'A2'}, [7, 'A2']);
  await check(null, {reserve_quantity: 4}, [4, undefined]);
  await check({quantity_available: 2, quantity_listed: 1, reserve_quantity_count: 0}, {}, [null, undefined]);
  console.log('Returns reserve lookup passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
