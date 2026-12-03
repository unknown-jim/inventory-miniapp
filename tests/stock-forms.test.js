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
function stockPage(name) {
  let page
  require('../pages/' + name + '/controller')(definition => { page = definition })
  page.setData = function (patch) { Object.assign(this.data, patch) }
  return page
}

async function verifyGiftReturn() {
  const page = stockPage('sale-return')
  const sharedStore = require('../utils/store')
  const sale = inventory.applySaleOrder(ledger.products, ledger.records, {
    items: [{ productId: simple.id, qty: 2, unitPrice: 0 }], paidAmount: 0
  }, Date.now(), 'gift-sale', () => String(++serial), ledger.skus)
  let returned
  sharedStore.readyOrFailure = async () => null
  sharedStore.fetchRecord = async () => sale.record
  sharedStore.addReturn = async payload => {
    returned = inventory.applyReturnOrder(sale.products, sale.records, payload, Date.now(), () => String(++serial), sale.skus)
    return returned.recordsCreated
  }
  page.orderId = sale.record.id
  await page.load()
  const id = page.data.lines[0].id
  page.onQty({ currentTarget: { dataset: { id } }, detail: { value: '' } })
  assert.strictEqual(page.data.canSubmit, false)
  page.stepUp(event({ id }))
  assert.strictEqual(page.data.canSubmit, true, '售价为零的赠品仍可退回库存')
  assert.ok(page.data.submitText.includes('¥0.00'))
  page.reviewBooking = async (title, rows) => {
    assert.ok(rows.some(row => row.includes('退 1 件')))
    assert.ok(rows.some(row => row.includes('¥0.00')))
    return true
  }
  page.bookingDone = () => {}
  await page.submit()
  assert.strictEqual(returned.record.amount, 0)
  assert.strictEqual(returned.record.paidAmount, 0)
  assert.strictEqual(returned.products.find(p => p.id === simple.id).stock, sale.products.find(p => p.id === simple.id).stock + 1)
}

async function verifyConvertDraft() {
  const sharedStore = require('../utils/store')
  let scope = 'shop-book-1'
  let shopId = 'shop'
  let skus = cells.map(s => Object.assign({}, s))
  let booked = 0
  let readFailure = null
  Object.assign(sharedStore, {
    readyOrFailure: async () => readFailure, getShopId: () => shopId, getBookKey: () => scope,
    getProducts: () => [hoodie], getProduct: id => id === hoodie.id ? hoodie : null,
    getSkus: () => skus, getSku: id => skus.find(s => s.id === id),
    canUseInventoryExtensions: () => true,
    addProcess: async () => { booked++; return { id: 'process-' + booked } }
  })
  global.getApp = () => ({ consumeSelectedProduct: () => '' })
  global.wx = Object.assign({}, wx, { setNavigationBarTitle() {} })
  const page = stockPage('convert')
  page.onLoad({ mode: 'process', id: hoodie.id })
  await page.onShow()
  const input = () => {
    page.pickTo(event({ id: finished.id }))
    page.onQty({ detail: { value: '2' } })
    page.onField({ currentTarget: { dataset: { field: 'remark' } }, detail: { value: '样品' } })
  }
  input()
  readFailure = { title: '加载失败', text: '检查网络后重试', retryable: true }
  await page.onShow()
  assert.strictEqual(page.data.loadError, readFailure)
  await page.submit()
  assert.strictEqual(booked, 0)
  readFailure = null
  await page.onShow()
  assert.strictEqual(page.data.loadError, null)
  assert.strictEqual(page.data.qty, '2', '原账本重试后保留换格草稿')
  const source = skus.find(s => s.id === blank.id)
  source.stock = 1
  await page.onShow()
  assert.strictEqual(page.data.toSkuId, finished.id)
  assert.strictEqual(page.data.qty, '2')
  assert.strictEqual(page.data.maxQty, 1)
  assert.strictEqual(page.data.remark, '样品')
  await page.submit()
  assert.strictEqual(booked, 0, '现存减少时也不能提交超量的旧草稿')
  source.stock = 3
  await page.onShow()
  const target = skus.find(s => s.id === finished.id)
  let acceptReview
  page.reviewBooking = () => new Promise(resolve => { acceptReview = resolve })
  const oldReview = page.submit()
  target.stock += 1
  await page.onShow()
  acceptReview(true)
  await oldReview
  assert.strictEqual(booked, 0, '仅目标库存发生变化，也应重新确认核对页的余量')
  assert.strictEqual(page.data.qty, '2')
  const cachedReview = page.submit()
  source.stock = 5
  acceptReview(true)
  await cachedReview
  assert.strictEqual(booked, 0, '缓存已更新而页面尚未 onShow 时也不能提交旧预览')

  // 云端提交时两格的库存又发生变化。回执记下的是事务中的数量。
  let resultRows
  let receipt = { id: 'process-1', convertKind: 'process', lines: [{
    productName: hoodie.name, color: finished.color, size: finished.size,
    qty: 2, fromBeforeStock: 12, beforeStock: 7
  }] }
  sharedStore.addProcess = async () => { booked++; return receipt }
  page.reviewBooking = async () => true
  page.bookingDone = (title, rows) => { resultRows = rows.join('\n') }
  await page.submit()
  assert.strictEqual(booked, 1)
  assert.ok(resultRows.includes('10 件') && resultRows.includes('9 件'), '完成页应展示回执的转后件数')
  assert.ok(page.data.finishedText.includes('2 件'))
  assert.strictEqual(page.data.qty, '')
  assert.strictEqual(page.data.toSkuId, '')
  assert.strictEqual(page.data.remark, '')
  assert.strictEqual(page.data.processRecordId, 'process-1')
  input()
  skus = skus.filter(s => s.id !== finished.id)
  await page.onShow()
  assert.strictEqual(page.data.toSkuId, '')
  assert.strictEqual(page.data.qty, '')
  skus.push(finished)
  await page.onShow()
  input()
  scope = 'restored-book'
  await page.onShow()
  assert.strictEqual(page.data.productId, '', '相同店铺恢复账本后不能带出原草稿')
  assert.strictEqual(page.data.processRecordId, '')
  page.onPick(event({ id: hoodie.id }))
  input()
  let accept
  page.reviewBooking = () => new Promise(resolve => { accept = resolve })
  const submitting = page.submit()
  shopId = 'another-shop'
  scope = 'another-book'
  await page.onShow()
  accept(true)
  await submitting
  assert.strictEqual(booked, 1, '原账核对后换店时不能把确认发给新店')
  assert.strictEqual(page.data.hasSpecs, false)

  // 发送时属于旧账，后来才收到的回执不能打开在新账上，即便中途又切回原账。
  page.onPick(event({ id: hoodie.id }))
  input()
  let reply
  let sent
  const pending = new Promise(resolve => { sent = resolve })
  sharedStore.addProcess = () => new Promise(resolve => { reply = resolve; sent() })
  page.reviewBooking = async () => true
  const writing = page.submit()
  await pending
  shopId = 'shop'
  scope = 'restored-book'
  await page.onShow()
  shopId = 'another-shop'
  scope = 'another-book'
  await page.onShow()
  reply({ id: 'old-receipt' })
  await writing
  assert.strictEqual(page.data.processRecordId, '')
  assert.strictEqual(page.data.productId, '')

  // 重放一个老回执，老单据只有本次转格数，不带两边记账前的库存。
  page.onPick(event({ id: hoodie.id }))
  input()
  receipt = { id: 'prior-receipt', convertKind: 'process', lines: [{
    productName: '旧单商品', qty: 1, color: '旧单规格'
  }] }
  sharedStore.addProcess = async () => receipt
  await page.submit()
  assert.ok(resultRows.includes('旧单商品') && resultRows.includes('1 件'))
  assert.ok(!resultRows.includes('2 件') && !resultRows.includes('转出后') && !resultRows.includes('转入后'))
  assert.ok(page.data.finishedText.includes('1 件'))
  assert.strictEqual(page.data.processRecordId, 'prior-receipt')
}
async function verifyAdjustReview() {
  const sharedStore = require('../utils/store')
  let book = 'shop-first'
  const product = Object.assign({}, simple, { stock: 10 })
  let failure = null
  let writes = 0
  Object.assign(sharedStore, {
    getShopId: () => 'shop', getBookKey: () => book,
    readyOrFailure: async () => failure, getProduct: () => product, getSkusByProduct: () => [],
    addAdjust: async payload => {
      writes++
      product.stock -= payload.qty
      return { id: 'adjust-' + writes }
    }
  })
  const page = stockPage('adjust')
  page.onLoad({ id: product.id })
  await page.onShow()
  page.setDirection(event({ direction: 'out' }))
  page.setAdjustment({ qty: '1.239' })
  await page.submit()
  assert.strictEqual(writes, 0)
  assert.strictEqual(page.data.stockPreview, '')
  let accept
  page.reviewBooking = () => new Promise(resolve => { accept = resolve })
  page.setAdjustment({ qty: '3' })
  const pending = page.submit()
  await page.submit()
  product.stock = 20
  accept(true)
  await pending
  assert.strictEqual(writes, 0)
  assert.strictEqual(page.data.stockPreview, '当前 20 件 → 调整后 17 件')
  page.reviewBooking = async () => true
  await page.submit()
  assert.strictEqual(writes, 1)
  assert.strictEqual(product.stock, 17)
  page.setAdjustment({ qty: '1' })
  page.reviewBooking = () => new Promise(resolve => { accept = resolve })
  const originalBook = page.submit()
  book = 'shop-restored'
  await page.onShow()
  accept(true)
  await originalBook
  assert.strictEqual(writes, 1)
  assert.strictEqual(page.data.productId, '')
  failure = { title: '读取失败', text: '请重试', retryable: true }
  page.onLoad({ id: product.id })
  await page.onShow()
  assert.strictEqual(page.data.loadError, failure)
  failure = null
  await page.onShow()
  assert.strictEqual(page.data.loadError, null)
  assert.strictEqual(page.data.stockText, '17')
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
  await verifyGiftReturn()
  await verifyConvertDraft()
  await verifyAdjustReview()
  console.log('采购表单同格异价、逐行编辑、待加工与成品、断网重启恢复回执、加工显示及导出通过')
}
run().catch(e=>{ console.error(e.stack); process.exitCode=1 })
