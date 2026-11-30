const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const inventory = require('../utils/inventory')
const util = require('../utils/util')
const exporter = require('../utils/ledger-export-preview')

const root = path.join(__dirname, '..')
let serial = 0
const ledger = inventory.buildSeed(Date.now(), function () { return 'f' + ++serial })
const simple = ledger.products.find(function (p) { return p.sku === 'MK-001' })
const hoodie = ledger.products.find(function (p) { return p.sku === 'HD-006' })
const cells = ledger.skus.filter(function (s) { return s.productId === hoodie.id })
const blank = cells.find(function (s) { return s.isBlank })
const finished = cells.find(function (s) { return !s.isBlank })
const storage = new Map()
const writes = []
const errors = []
let cloudRecord, loseFirstReply = true
const store = {
  getProducts: () => ledger.products, getSkus: () => ledger.skus,
  getProduct: id => ledger.products.find(p => p.id === id),
  createSubmission: () => ({ id: String(++serial), shopId: 'shop', bookId: 'book', generation: 1 }),
  async addPurchase(payload) {
    writes.push(payload)
    if (!cloudRecord) cloudRecord = inventory.applyPurchase(ledger.products, ledger.records, payload, Date.now(), 'receipt', ledger.skus).record
    if (loseFirstReply) { loseFirstReply = false; throw new Error('模拟云端成功后响应丢失') }
    return cloudRecord
  }
}
const wx = {
  showToast(e) { errors.push(e.title) },
  getStorageSync(key) { return storage.get(key) },
  setStorageSync(key, value) { storage.set(key, JSON.parse(JSON.stringify(value))) },
  removeStorageSync(key) { storage.delete(key) }
}
let definition
vm.runInNewContext(fs.readFileSync(path.join(root, 'components/purchase-lines/index.js'), 'utf8'), {
  Component(config) { definition = config }, wx,
  require(name) {
    if (name.endsWith('/inventory')) return inventory
    if (name.endsWith('/store')) return store
    if (name.endsWith('/util')) return Object.assign({}, util, { showError(error) { errors.push(error.message) } })
    if (name.endsWith('/ui-navigation')) return {}
    throw Error(name)
  }
})
function component(properties) {
  const obj = Object.assign({}, definition.methods, {
    properties: properties || {}, data: JSON.parse(JSON.stringify(definition.data)),
    setData(patch) { Object.assign(this.data, patch) }, triggerEvent() {}
  })
  definition.lifetimes.attached.call(obj)
  return obj
}
function event(info) { return { currentTarget: { dataset: info } } }
function add(panel, product, sku, qty, price) {
  panel.selectProduct(product.id)
  if (sku) panel.pickTarget(event({ key: sku.id }))
  panel.setData({ qty: qty, unitPrice: price })
  assert.strictEqual(panel.saveLine(), true)
}
async function run() {
  const handoff = component({ initialLine: { productId: hoodie.id, skuId: finished.id, qty: '2', unitPrice: '18.70', manualPrice: true, remark: '按商议价' } })
  handoff.choose()
  handoff.pick(event({ id: hoodie.id }))
  assert.strictEqual(handoff.data.targetKey, finished.id)
  assert.strictEqual(handoff.data.unitPrice, '18.70', '重选相同商品和入库格应保留手工价')
  handoff.pickTarget(event({ key: blank.id }))
  assert.strictEqual(handoff.data.unitPrice, String(blank.costPrice), '切到不同库存格应取新格进价')
  handoff.input({ currentTarget: { dataset: { field: 'unitPrice' } }, detail: { value: '9.80' } })
  handoff.selectProduct(hoodie.id)
  assert.strictEqual(handoff.data.unitPrice, '9.80')
  const panel = component()
  panel.review()
  assert.strictEqual(panel.data.stage, 'edit')
  add(panel, simple, null, '1', '3')
  add(panel, hoodie, blank, '2', '1.11')
  add(panel, hoodie, finished, '3', '2.22')
  add(panel, hoodie, finished, '4', '3.33')
  const ids = panel.data.lines.map(line => line.lineId)
  assert.strictEqual(new Set(ids).size, 4)
  panel.editLine(event({ id: ids[2] }))
  panel.setData({ qty: '2', unitPrice: '5.11' })
  panel.saveLine()
  assert.strictEqual(panel.data.lines[2].lineId, ids[2])
  panel.removeLine(event({ id: ids[0] }))
  assert.strictEqual(panel.data.lines.length, 3)
  panel.review()
  assert.strictEqual(panel.data.totalAmount, '25.76')
  await panel.book()
  assert.strictEqual(panel.data.awaitingReceipt, true)
  panel.backToEdit()
  assert.strictEqual(panel.data.stage, 'review')
  const restored = component()
  assert.strictEqual(restored.data.stage, 'review')
  await restored.book()
  assert.strictEqual(restored.data.stage, 'done')
  assert.strictEqual(restored.data.finishedAmount, '25.76')
  assert.strictEqual(writes[0].submission.id, writes[1].submission.id)
  assert.deepStrictEqual(JSON.parse(JSON.stringify(writes[0].items)), JSON.parse(JSON.stringify(writes[1].items)))
  assert.strictEqual(storage.size, 0)
  const item = Object.assign({}, cloudRecord, { lines: [{ productName: simple.name }, { productName: hoodie.name }] })
  assert.ok(util.withRecordView(item).productName.includes(hoodie.name))
  const move = inventory.applyProcess(ledger.products, ledger.records, { productId: hoodie.id, toSkuId: finished.id, qty: 1 }, Date.now(), 'move', ledger.skus).record
  const view = util.withRecordView(move)
  assert.strictEqual(view.typeText, '提前加工')
  assert.ok(view.specText.startsWith('待加工 → '))
  const buckets = exporter.aggregateByType([move, cloudRecord], ['convert'])
  assert.deepStrictEqual(buckets.find(b=>b.type === 'process'), { type: 'process', label: '提前加工', count: 1, amount: 0 })
  assert.strictEqual(buckets.find(b=>b.type === 'in').count, 0)
  console.log('采购表单同格异价、逐行编辑、待加工与成品、断网重启恢复回执、加工显示及导出通过')
}
run().catch(e=>{ console.error(e.stack); process.exitCode=1 })
