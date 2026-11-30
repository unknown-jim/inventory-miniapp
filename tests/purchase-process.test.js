const assert = require('assert')
const inventory = require('../utils/inventory')
const apply = require('../utils/ledger-apply')
const records = require('../cloudfunctions/ledger/ledger-records')
const memory = require('./memory-db')

function fixture() {
  const products = [
    { id: 'cloth', name: '布', sku: 'C', colors: ['白', '灰'], blankProcess: true, stock: 30, costPrice: 200 },
    { id: 'milk', name: '奶', stock: 1, costPrice: 3 }
  ]
  const skus = [
    { id: 'pool', productId: 'cloth', isBlank: true, stock: 20, costPrice: 200 },
    { id: 'white', productId: 'cloth', color: '白', stock: 10, costPrice: 100 },
    { id: 'grey', productId: 'cloth', color: '灰', stock: 0, costPrice: 100 }
  ]
  return new memory.MemoryBook().seed([], { products: products, skus: skus })
}

function grid(book, id) {
  const cell = book.ledger.skus.find(function (sku) { return sku.id === id })
  return [cell.stock, cell.costPrice]
}

function product(book, id) { return book.ledger.products.find(function (item) { return item.id === id }) }

function processIntoWhite(book, qty, time) {
  return book.mutate('addProcess', { productId: 'cloth', toSkuId: 'white', qty: qty }, time).record
}

async function run() {
  const book = fixture()
  const rows = [
    { lineId: 'milk-line', productId: 'milk', target: 'product', qty: 2, unitPrice: 2 },
    { lineId: 'white-1', productId: 'cloth', target: 'sku', skuId: 'white', qty: 2, unitPrice: 40 },
    { lineId: 'white-2', productId: 'cloth', target: 'sku', skuId: 'white', qty: 3, unitPrice: 50 },
    { lineId: 'pool-line', productId: 'cloth', target: 'blank', qty: 4, unitPrice: 70 }
  ]
  const bought = book.mutate('addPurchase', { items: rows }, 1000).record
  assert.strictEqual(bought.purchaseKind, 'items')
  assert.strictEqual(bought.amount, 514)
  assert.deepStrictEqual(bought.lines.map(function (line) { return line.lineId }), rows.map(function (row) { return row.lineId }))
  assert.deepStrictEqual(grid(book, 'white'), [15, 50])
  assert.deepStrictEqual(grid(book, 'pool'), [24, 70])
  assert.strictEqual(product(book, 'cloth').costPrice, 70)
  assert.strictEqual(book.records().length, 1)
  const unchanged = JSON.stringify(book.ledger)
  assert.throws(function () { book.mutate('addPurchase', { items: [rows[0], Object.assign({}, rows[1], { skuId: 'invalid' })] }, 1010) }, /规格/)
  assert.throws(function () { book.mutate('addPurchase', { items: [rows[0], rows[0]] }, 1010) }, /重复/)
  assert.throws(function () { book.mutate('updateRecord', { id: bought.id, qty: 1, unitPrice: 9 }, 1010) }, /逐行/)
  assert.strictEqual(JSON.stringify(book.ledger), unchanged)
  book.mutate('updateRecord', { id: bought.id, items: [
    { lineId: 'white-1', qty: 4, unitPrice: 30 }, { lineId: 'white-2', qty: 2, unitPrice: 80 }
  ] }, 1100)
  assert.deepStrictEqual(grid(book, 'white'), [16, 80])
  assert.strictEqual(book.records()[0].amount, 564)
  book.mutate('deleteRecord', { id: bought.id }, 1200)
  assert.deepStrictEqual(grid(book, 'white'), [10, 100])
  assert.deepStrictEqual(grid(book, 'pool'), [20, 200])
  assert.strictEqual(product(book, 'milk').costPrice, 3)
  assert.strictEqual(product(book, 'cloth').stock, 30)

  const processed = processIntoWhite(book, 10, 2000)
  assert.strictEqual(processed.convertKind, 'process')
  assert.deepStrictEqual(grid(book, 'white'), [20, 150])
  assert.strictEqual(inventory.summarizeRecords(book.records()).purchaseAmount, 0)
  book.mutate('deleteRecord', { id: processed.id }, 2001)
  assert.deepStrictEqual(grid(book, 'white'), [10, 100])
  assert.deepStrictEqual(grid(book, 'pool'), [20, 200])

  const move = processIntoWhite(book, 10, 2100)
  const sale = book.mutate('addSale', { items: [
    { productId: 'cloth', skuId: 'white', qty: 5, unitPrice: 240 }
  ] }, 2200).order
  const saleTotal = sale.profit
  const onward = book.mutate('addConvert', { productId: 'cloth', fromSkuId: 'white', toSkuId: 'grey', qty: 3 }, 2300).record
  book.mutate('updateRecord', { id: move.id, qty: 6 }, 2400)
  assert.deepStrictEqual(grid(book, 'white'), [8, 137.5])
  assert.deepStrictEqual(grid(book, 'grey'), [3, 137.5])
  assert.strictEqual(book.records().find(function (r) { return r.id === onward.id }).lines[0].costPrice, 137.5)
  assert.strictEqual(book.records().find(function (r) { return r.id === sale.id }).profit, saleTotal)
  book.mutate('deleteRecord', { id: move.id }, 2500)
  assert.deepStrictEqual(grid(book, 'white'), [2, 100])
  assert.deepStrictEqual(grid(book, 'grey'), [3, 100])
  assert.throws(function () { processIntoWhite(book, 21, 2600) }, /库存不足/)
  assert.throws(function () { book.mutate('addProcess', { productId: 'cloth', toSkuId: 'pool', qty: 1 }, 2700) }, /成品/)

  const old = fixture()
  const before = processIntoWhite(old, 10, 500)
  old.mutate('addPurchase', { productId: 'cloth', qty: 1, unitPrice: 80 }, 600)
  old.mutate('addPurchase', { items: [rows[1]] }, 700)
  old.mutate('deleteRecord', { id: before.id }, 800)
  assert.deepStrictEqual(grid(old, 'pool'), [21, 80])
  assert.deepStrictEqual(grid(old, 'white'), [12, 40])

  const legacyBook = fixture()
  const legacyLine = { lineId: 'old-in', productId: 'cloth', skuId: 'pool', qty: 10, unitPrice: 200, costPrice: 200, amount: 2000, profit: 0 }
  const oldReceipt = { id: 'old-in', type: 'in', createdAt: 100, amount: 2000, lines: [legacyLine] }
  const prior = { id: 'prior', type: 'in', createdAt: 90, amount: 1000,
    lines: [Object.assign({}, legacyLine, { lineId: 'prior', amount: 1000, unitPrice: 100, costPrice: 100 })] }
  legacyBook.seed([prior, oldReceipt], fixture().ledger)
  const afterLegacy = processIntoWhite(legacyBook, 10, 200)
  legacyBook.mutate('updateRecord', { id: oldReceipt.id, qty: 10, unitPrice: 80 }, 300)
  assert.deepStrictEqual(grid(legacyBook, 'pool'), [10, 80])
  assert.deepStrictEqual(grid(legacyBook, 'white'), [20, 90])
  assert.strictEqual(legacyBook.records().find(function (r) { return r.id === afterLegacy.id }).lines[0].costPrice, 80)
  legacyBook.mutate('deleteRecord', { id: oldReceipt.id }, 400)
  assert.deepStrictEqual(grid(legacyBook, 'pool'), [0, 100])
  assert.deepStrictEqual(grid(legacyBook, 'white'), [20, 100])

  const clockless = fixture().seed([prior, oldReceipt], fixture().ledger)
  const firstNew = processIntoWhite(clockless, 1, 80)
  assert.strictEqual(firstNew.createdAt, 101, '第一次写旧账必须先读集合里的最新时间')
  clockless.mutate('clearAll', {}, 150)
  clockless.mutate('restoreCleared', {}, 151)
  assert.strictEqual(processIntoWhite(clockless, 1, 81).createdAt, 102)

  const used = fixture()
  const fullyUsed = processIntoWhite(used, 20, 100)
  used.mutate('addSale', { items: [{ productId: 'cloth', skuId: 'white', qty: 30, unitPrice: 250 }] }, 110)
  const usedState = JSON.stringify(used.lists())
  assert.throws(function () { used.mutate('deleteRecord', { id: fullyUsed.id }, 120) }, /库存不足/)
  assert.strictEqual(JSON.stringify(used.lists()), usedState)

  const short = fixture()
  short.mutate('addPurchase', { items: [{ productId: 'cloth', skuId: 'grey', target: 'sku', qty: 10, unitPrice: 300 }] }, 90)
  const consumed = processIntoWhite(short, 10, 100)
  short.mutate('addSale', { items: [{ productId: 'cloth', skuId: 'white', qty: 15, unitPrice: 320 }] }, 110)
  short.mutate('addConvert', { productId: 'cloth', fromSkuId: 'grey', toSkuId: 'white', qty: 10 }, 120)
  const snapshot = JSON.stringify(short.lists())
  assert.throws(function () { short.mutate('deleteRecord', { id: consumed.id }, 130) }, /库存不足/)
  assert.throws(function () { short.mutate('updateRecord', { id: consumed.id, qty: 1 }, 132) }, /库存不足/)
  assert.strictEqual(JSON.stringify(short.lists()), snapshot)

  for (const earlyStart of [150, 200]) {
    const concurrent = fixture()
    concurrent.ledger.skus[0].costPrice = 100
    const receipt = concurrent.mutate('addPurchase', { items: [{
      productId: 'cloth', target: 'blank', qty: 10, unitPrice: 200
    }] }, 200).record
    const converted = processIntoWhite(concurrent, 10, earlyStart)
    assert.ok(converted.createdAt > receipt.createdAt)
    concurrent.mutate('deleteRecord', { id: receipt.id }, 250)
    assert.deepStrictEqual(grid(concurrent, 'white'), [20, 100])
    assert.strictEqual(concurrent.records()[0].lines[0].costPrice, 100)
  }

  // 无库存索引和成本快照的旧进货，和新版非首行进货混放在同一账套。
  const bag = {}
  const store = records.recordStore(memory.memRecordsCtx(bag), 'book', 'shop')
  const legacy = Object.assign({}, bought, { id: 'old', createdAt: 900, lines: [bought.lines[1]] })
  const doc = apply.toRecordDoc(legacy, 'book', 'shop')
  delete doc.stockKeys
  bag[doc._id] = doc
  await store.set(bought)
  assert.deepStrictEqual((await store.latestPurchases('cloth', 'white')).map(function (r) { return r.id }), [bought.id, 'old'])
  assert.deepStrictEqual((await store.latestPurchases('cloth', 'white', apply.makeSortKey(1000, bought.id))).map(function (r) { return r.id }), ['old'])
  assert.strictEqual((await store.stockHistory({ from: 900, id: 'old', products: ['cloth', 'milk'] })).length, 1)
  console.log('purchase/process: multi-line amounts, legacy index, edits, downstream costing and reversal passed')
}

run().catch(function (error) { console.error(error); process.exitCode = 1 })
