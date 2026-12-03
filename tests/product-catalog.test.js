const assert = require('assert')
const fs = require('fs')
const path = require('path')
const store = require('../utils/store')
const util = require('../utils/util')

let app
global.App = definition => { app = definition }
require('../app')
global.getApp = () => app

let stack = []
let navigations = []
let book = 'shop/1'
global.getCurrentPages = () => stack
global.wx = {
  getStorageSync: () => '',
  navigateTo(options) { navigations.push(options.url) },
  switchTab(options) { navigations.push(options.url); if (options.success) options.success() },
  navigateBack() { navigations.push('back') },
  previewImage(options) { navigations.push(options.current) }
}
const products = [
  { id: 'p/1', name: '枕芯', sku: 'Z-01', stock: 120, salePrice: 100, sizes: ['48×74', '60×80'], image: 'cloud://image-one' },
  { id: 'p2', name: '枕芯加厚', sku: '', barcode: '69002', stock: 30, alertQty: 5, salePrice: 69 },
  { id: 'p3', name: '纯棉四件套白色加厚宽幅加长款', stock: 8, alertQty: 1, salePrice: 5490000 }
]
const skus = [
  { productId: 'p/1', id: 's1', size: '48×74', stock: 3, alertQty: 6, salePrice: 68, barcode: '69001' },
  { productId: 'p/1', id: 's2', size: '60×80', stock: 117, alertQty: 6, salePrice: 78 }
]
Object.assign(store, {
  getProducts: () => products,
  getProduct: id => products.find(p => p.id === id),
  getSkus: () => skus,
  getSkusByProduct: id => skus.filter(sku => sku.productId === id),
  getShopId: () => 'shop',
  getBookKey: () => book,
  isReady: () => true,
  readyOrFailure: async () => null,
  ready: async () => true,
  canUseInventoryExtensions: () => false,
  getTotals: () => ({}),
  getRecordSummary: async () => ({ complete: false }),
  getAggregatesStale: () => false,
  dataVersion: () => 1
})

function pageFor(name, version) {
  let page
  require('../pages/' + name + '/controller')(definition => { page = definition })
  page.route = (version || 'pages') + '/' + name + '/' + name
  page.setData = function (patch) {
    for (const [field, value] of Object.entries(patch)) {
      const pos = /^list\[(\d+)\]\.imageFailed$/.exec(field)
      if (pos) this.data.list[pos[1]].imageFailed = value
      else this.data[field] = value
    }
  }
  return page
}

function target(dataset) { return { currentTarget: { dataset } } }
function query(value) { return { detail: { value } } }

async function catalogue() {
  const page = pageFor('products')
  await page.onShow()
  assert.strictEqual(page.data.list.length, 3)
  assert.strictEqual(page.data.longContent, true)
  assert.strictEqual(page.data.list[2].priceText, '5,490,000.00')
  assert.strictEqual(page.data.list[0].priceText, '68.00')
  assert.strictEqual(page.data.list[0].warningLabel, '有规格待补')
  page.onSearch(query('z-01'))
  assert.strictEqual(page.data.list[0].id, 'p/1')
  page.onSearch(query('69001'))
  page.setFilter(target({ filter: 'low' }))
  assert.deepStrictEqual(page.data.list.map(p => p.id), ['p/1'])
  page.onThumbError(target({ id: 'p2', image: 'cloud://old' }))
  assert(!page.data.list[0].imageFailed)
  page.onThumbError(target({ id: 'p/1', image: products[0].image }))
  assert(page.data.list[0].imageFailed)
  page.goDetail(target({ id: 'p/1' }))
  assert.strictEqual(navigations.pop(), '/pages/product-detail/product-detail?id=p%2F1')
  await page.onShow()
  assert.strictEqual(page.data.keyword, '69001')
  assert.strictEqual(page.data.filter, 'low')
  page.onSearch(query('missing'))
  assert.strictEqual(page.data.list.length, 0)
  page.clearConditions()
  assert.strictEqual(page.data.list.length, 3)
  page.onSearch(query('69002'))
  assert.deepStrictEqual(page.data.list.map(p => p.id), ['p2'])
  const saveReady = store.readyOrFailure
  store.readyOrFailure = async () => ({ title: '还不能记账', text: '请选择店铺', retryable: false })
  store.getStatus = () => ({ configured: true, shopId: '' })
  await page.onShow()
  assert(page.data.needsShop && !page.data.loadErrorRetry)
  page.goShop()
  assert.strictEqual(navigations.pop(), '/pages/shop/shop')
  store.readyOrFailure = saveReady
  book = 'shop/2'
  await page.onShow()
  assert.strictEqual(page.data.keyword, '')
  assert(!page.data.needsShop)
  assert.strictEqual(util.startingPriceText({ salePrice: 8 }, [{ isBlank: false, salePrice: 0 }]), '0.00')
}

async function detailRoutes(version) {
  const detail = pageFor('product-detail', version)
  const list = pageFor('products', version)
  stack = [list, detail]
  for (const product of products) {
    detail.onLoad({ id: product.id })
    await detail.onShow()
    detail.goSale()
    assert.strictEqual(app.consumeSelectedProduct(), product.id)
    assert.strictEqual(navigations.pop(), '/' + version + '/sale/sale')
    detail.goPurchase()
    assert.strictEqual(app.consumeSelectedProduct(), product.id)
    assert.strictEqual(navigations.pop(), '/' + version + '/purchase/purchase')
    detail.goPrice()
    assert.strictEqual(navigations.pop(), '/' + version + '/product-edit/product-edit?id=' + encodeURIComponent(product.id) + '&focus=price')
    detail.goStockTake()
    assert.strictEqual(navigations.pop(), '/' + version + '/stock-take/stock-take?id=' + encodeURIComponent(product.id))
  }
  detail.onLoad({ id: 'p/1' })
  await detail.onShow()
  assert.strictEqual(detail.data.startingPrice, '68.00')
  assert.strictEqual(detail.data.totalStock, 120)
  assert.deepStrictEqual(detail.data.lowRows.map(r => [r.specText, r.stock, r.alertQty]), [['48×74', 3, 6]])
  detail.goAdjust(target({ sku: 's1' }))
  assert.strictEqual(navigations.pop(), '/' + version + '/adjust/adjust?id=p%2F1&skuId=s1')
  const adjust = pageFor('adjust', version)
  adjust.onLoad({ id: 'p/1', skuId: 's1' })
  await adjust.onShow()
  assert.strictEqual(adjust.data.skuId, 's1')
  assert.strictEqual(adjust.data.stockText, '3')
  return { list, detail }
}

async function history(version) {
  const { detail, list } = await detailRoutes(version)
  const page = pageFor('records', version)
  detail.goProductRecords()
  if (version === 'senior') {
    assert.strictEqual(navigations.pop(), '/senior/records/records?productId=p%2F1')
    page.onLoad({ productId: 'p/1' })
    stack.push(page)
  } else {
    assert.strictEqual(navigations.pop(), '/pages/records/records')
    stack = [page]
    page.onLoad({})
    page.onSearch(query('此前搜索'))
  }
  const record = (id, lines) => ({ id, type: 'out', amount: 10, createdAt: Date.now(), lines })
  const first = record('false-positive', [{ productId: 'p2', productName: '枕芯', qty: 1 }])
  const mixed = record('multi-line', [{ productId: 'p2', productName: '其他', qty: 1 },
    { productId: 'p/1', productName: '改名前的商品名', qty: 1 }])
  const legacy = Object.assign(record('header-id', []), { productId: 'p/1' })
  const pages = []
  store.listRecords = async options => {
    pages.push(options)
    return options.cursor ? { records: [mixed, legacy], cursor: 'end', hasMore: false }
      : { records: [first], cursor: 'next', hasMore: true }
  }
  await page.onShow()
  assert.strictEqual(page.data.productName, '枕芯')
  assert.strictEqual(page.data.windowKey, 'all')
  assert.strictEqual(page.data.list.length, 1)
  assert.strictEqual(page.data.visibleList.length, 0)
  assert(page.data.hasMore)
  await page.onLoadMore()
  assert.deepStrictEqual(pages.map(p => p.cursor), ['', 'next'])
  assert.deepStrictEqual(page.data.visibleList.map(r => r.id), ['multi-line', 'header-id'])
  page.onSearch(query('改名前'))
  assert.deepStrictEqual(page.data.visibleList.map(r => r.id), ['multi-line'])
  page.returnToProduct()
  if (version === 'senior') assert.strictEqual(navigations.pop(), 'back')
  else {
    assert.deepStrictEqual(navigations.slice(-2), ['/pages/products/products', '/pages/product-detail/product-detail?id=p%2F1'])
    assert.strictEqual(page.data.productId, '')
    assert.strictEqual(page.data.keyword, '此前搜索')
  }
  stack = [list]
}

async function main() {
  await catalogue()
  await history('pages')
  await history('senior')
  for (const version of ['pages', 'senior']) {
    const wxml = fs.readFileSync(path.join(__dirname, '..', version, 'products/products.wxml'), 'utf8')
    assert(wxml.includes('js-clear-product-search') && wxml.includes('data-image="{{item.image}}"'))
  }
  console.log('product-catalog tests passed')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
