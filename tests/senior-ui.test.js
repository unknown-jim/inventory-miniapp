const assert = require('assert')
const fs = require('fs')
const path = require('path')
const navigation = require('../utils/ui-navigation')
const manifest = require('../app.json')
const pkg = manifest.subPackages.find(entry => entry.root === 'senior')
const files = ['js', 'json', 'wxss', 'wxml']
manifest.pages.forEach(route => {
  const relative = route.slice('pages/'.length)
  assert(pkg.pages.includes(relative), route + ' 缺少大字页面')
  const base = path.resolve(__dirname, '..', 'senior', relative)
  files.forEach(ext => assert(fs.existsSync(base + '.' + ext), base + '.' + ext))
  const markup = fs.readFileSync(base + '.wxml', 'utf8')
  assert(markup.includes('senior-page'), route + ' 缺少大字样式根')
  const register = require(path.resolve(__dirname, '..', route, '../controller'))
  const definitions = []
  register(d => definitions.push(d))
  register(d => definitions.push(d))
  assert.notStrictEqual(definitions[0].data, definitions[1].data, '两个界面的表单状态必须隔离')
})

const prefs = new Map()
const calls = []
let pages = []
let registered
let decision
global.Page = def => { registered = def }
global.getCurrentPages = () => pages
global.wx = {
  getStorageSync: key => prefs.get(key),
  setStorageSync: (key, val) => prefs.set(key, val),
  reLaunch: opts => { calls.push(opts); if (opts.success) opts.success(); if (opts.complete) opts.complete() },
  navigateTo: opts => calls.push(opts),
  showModal: opts => { decision = opts }
}
function createHome() {
  navigation.standardPage('index')({ data: {}, setData(patch) { Object.assign(this.data, patch) } })
  return registered
}
const home = createHome()
home.onLoad({})
home.onShow()
assert.strictEqual(home.data.displayHint, true)
home.dismissHint()
assert.strictEqual(home.data.displayHint, false)
const nextHome = createHome()
nextHome.onShow()
assert(!nextHome.data.displayHint)
pages = [{ route: 'pages/shop/shop', data: { newShopName: '草稿' } }]
navigation.openVersion('senior')
assert.strictEqual(calls.length, 0)
decision.success({ confirm: false })
assert.strictEqual(navigation.mode(), 'standard')
pages = []
navigation.openVersion('senior')
assert.strictEqual(navigation.mode(), 'senior')
assert.strictEqual(calls.pop().url.split('?')[0], '/senior/index/index')
navigation.standardPage('product-detail')({ onLoad() { throw Error('有偏好时应打开大字页面') } })
registered.onLoad({ id: '货/1' })
registered.onReady()
assert.strictEqual(calls.pop().url, '/senior/product-detail/product-detail?id=' + encodeURIComponent('货/1'))
pages = [{ route: 'senior/products/products' }]
navigation.navigateTo({ url: '/pages/product-detail/product-detail?id=1' })
assert.strictEqual(calls.pop().url, '/senior/product-detail/product-detail?id=1')
navigation.openVersion('standard')
assert.strictEqual(calls.pop().url.split('?')[0], '/pages/index/index')
assert.strictEqual(navigation.mode(), 'standard')

let review
global.Component = obj => { review = obj }
require('../senior/components/book-review/index')
const dialog = Object.assign({ data: {}, setData(p) { Object.assign(this.data, p) } }, review.methods)
async function verifyReview() {
  let attemptCount = 0
  const navigationFinished = new Promise(resolve => {
    wx.reLaunch = opts => {
      attemptCount++
      if (attemptCount === 1) return opts.fail({ errMsg: 'reLaunch:fail timeout' })
      assert.strictEqual(navigation.mode(), 'senior')
      opts.success()
      resolve()
    }
  })
  navigation.openVersion('senior')
  assert.strictEqual(prefs.get('inventory_display_mode'), 'standard')
  await navigationFinished
  assert.strictEqual(attemptCount, 2)
  assert.strictEqual(prefs.get('inventory_display_mode'), 'senior')
  wx.reLaunch = opts => opts.fail({ errMsg: 'reLaunch:fail permission denied' })
  let failureText = ''
  wx.showToast = opts => { failureText = opts.title }
  navigation.openVersion('standard')
  assert.strictEqual(navigation.mode(), 'senior')
  assert.ok(failureText.includes('切换未完成'))
  const first = dialog.review('核对销售单', ['应收 352', '实收 268', '欠款 84'])
  assert.strictEqual(await dialog.review('重复打开', []), false)
  dialog.edit()
  assert.strictEqual(await first, false)
  const second = dialog.review('核对销售单', ['应收 352'])
  dialog.confirm()
  assert.strictEqual(await second, true)
  dialog.finish('销售已记账', ['实收 268'], [{ id: 'sale-123' }], true)
  assert.deepStrictEqual(dialog.data.recordIds, ['sale-123'])
  dialog.seeReceipt({ currentTarget: { dataset: { id: 'sale-123' } } })
  assert.strictEqual(calls.pop().url, '/senior/record-edit/record-edit?id=sale-123')
}
async function verifyModeArrival() {
  const navFile = require.resolve('../utils/ui-navigation')
  const seniorFile = require.resolve('../senior/index/index')
  const standardFile = require.resolve('../pages/index/index')
  const previous = [navFile, seniorFile, standardFile].map(file => require.cache[file])
  const oldWx = global.wx
  const positions = global.getCurrentPages
  const currentPage = global.Page
  const storage = new Map([['inventory_display_mode', 'standard']])
  const requests = []
  const notices = []
  let routeStack = []
  const makeChoice = url => Object.fromEntries(new URLSearchParams(url.split('?')[1] || ''))
  function mount(path, query) {
    let registered
    global.Page = d => { registered = Object.assign(d, { route: path, setData(p) { Object.assign(this.data, p) } }) }
    const file = path.startsWith('senior/') ? seniorFile : standardFile
    delete require.cache[file]
    require(file)
    routeStack = [registered]
    registered.options = query
    if (registered.onLoad) registered.onLoad(query)
    return registered
  }
  function freshNavigation() {
    delete require.cache[navFile]
    return require(navFile)
  }
  try {
    global.getCurrentPages = () => routeStack
    global.wx = {
      getStorageSync: k => storage.get(k), setStorageSync: (k,v) => storage.set(k,v),
      reLaunch: opt => requests.push(opt), showToast: o => notices.push(o.title)
    }
    const origin = freshNavigation()
    mount('senior/index/index', {})
    assert.strictEqual(storage.get('inventory_display_mode'), 'standard', '普通直达大字工作台不更改偏好')
    mount('pages/index/index', {})
    origin.openVersion('senior')
    const one = requests.pop()
    assert.strictEqual(storage.get('inventory_display_mode'), 'standard')
    const target = freshNavigation()
    mount('senior/index/index', { displayChoice: 'senior-invalid' })
    assert.strictEqual(storage.get('inventory_display_mode'), 'standard', '过期或伪造的切换标记不生效')
    mount('senior/index/index', makeChoice(one.url))
    assert.strictEqual(storage.get('inventory_display_mode'), 'senior', '没有成功回调，目标工作台仍能确认')
    target.openVersion('standard')
    const two = requests.pop()
    one.success()
    one.fail({ errMsg: 'reLaunch:fail unrelated' })
    assert.strictEqual(notices.length, 0, '上一笔迟到的回调不能误报失败')
    freshNavigation()
    const home = mount('pages/index/index', makeChoice(two.url))
    assert(!home._openingPreferred, '先确认切回标准，再执行标准入口的偏好跳转')
    assert.strictEqual(storage.get('inventory_display_mode'), 'standard')
    two.success()
    one.success()
    assert.strictEqual(storage.get('inventory_display_mode'), 'standard', '迟到成功不能覆盖后一次选择')

    const nav = require(navFile)
    nav.openVersion('senior')
    const firstTry = requests.pop()
    firstTry.fail({ errMsg: 'reLaunch:fail timeout' })
    await new Promise(resolve => setTimeout(resolve, 550))
    const retry = requests.pop()
    assert(retry, '首个超时且仍在原页时重试一次')
    routeStack = [{route:'senior/index/index', options: makeChoice(retry.url), data:{}}]
    retry.fail({ errMsg:'reLaunch:fail timeout' })
    assert.strictEqual(storage.get('inventory_display_mode'), 'senior', '第二次超时时已到目标，应确认')
    assert.strictEqual(notices.length, 0)
    nav.openVersion('standard')
    const rejected = requests.pop()
    rejected.fail({ errMsg: 'reLaunch:fail denied' })
    assert.strictEqual(storage.get('inventory_display_mode'), 'senior', '失败且未到达时保留原偏好')
    assert.strictEqual(notices.length, 1)
    const normal = mount('pages/index/index', makeChoice(rejected.url))
    assert(normal._openingPreferred, '已失败的旧链接不能拦截正常偏好跳转')
    assert.strictEqual(storage.get('inventory_display_mode'), 'senior')
    nav.openVersion('standard')
    assert.strictEqual(requests.length, 1, '失败后应可立即重试')
  } finally {
    global.wx=oldWx
    global.getCurrentPages=positions
    global.Page=currentPage
    ;[navFile, seniorFile, standardFile].forEach((file,i) => {
      if (previous[i]) require.cache[file]=previous[i]
      else delete require.cache[file]
    })
  }
}

async function verifyReturnLinks() {
  const store = require('../utils/store')
  let version = 0
  let sale = {
    id: 'sale-1', type: 'out', customerId: 'customer-1', amount: 352, paidAmount: 268,
    createdAt: 1, lines: [
      { lineId: 'l1', qty: 2, unitPrice: 128, productName: '四件套' },
      { lineId: 'l2', qty: 1, unitPrice: 96, productName: '窗帘布' }
    ]
  }
  store.getShopId = () => 'test-shop'
  store.dataVersion = () => version
  store.readyOrFailure = async () => null
  store.fetchRecord = async () => sale
  let outstanding = 84
  store.getCustomer = () => ({ account: { receivable: outstanding } })
  store.whoami = async () => ''
  store.listMembers = async () => ({ members: [] })
  wx.setNavigationBarTitle = () => {}
  global.getApp = () => ({ consumeSelectedCustomer: () => '' })
  let page
  require('../pages/record-edit/controller')(definition => { page = definition })
  page.setData = function (data) { Object.assign(this.data, data) }
  await page.onLoad({ id: sale.id })
  assert.strictEqual(page.data.recordState, 'ready')
  assert.strictEqual(page.data.debtNowAmountText, '84.00')
  await dialog.finish('部分退货', [], [{ id: 'return-0' }], false, sale.id)
  assert.strictEqual(dialog.data.collectCustomerId, 'customer-1')
  outstanding = 0
  await dialog.finish('客户已收清', [], [{ id: 'return-0' }], false, sale.id)
  assert.strictEqual(dialog.data.collectCustomerId, '')
  sale.lines[1].returnedQty = 1
  sale.lines[1].returnedAmount = 96
  version++
  await page.onShow()
  assert.strictEqual(page.data.canCollect, false)
  assert.strictEqual(page.data.debtNowText, '¥0.00（已清）')
  await dialog.finish('退货已记账', [], [{ id: 'return-1' }], false, sale.id)
  assert.strictEqual(dialog.data.sourceSaleId, 'sale-1')
  assert.deepStrictEqual(dialog.data.recordIds, ['return-1'])
  assert.strictEqual(dialog.data.collectCustomerId, '')
  page.data.editing = true
  page.data.remark = '还没提交'
  version++
  await page.onShow()
  assert.strictEqual(page.data.remark, '还没提交')
  page.data.editing = false
  sale = null
  await page.onShow()
  assert.strictEqual(page.data.recordState, 'missing')
  store.readyOrFailure = async () => ({ retryable: true, text: '网络异常' })
  await page.reloadRecord()
  assert.strictEqual(page.data.recordState, 'error')
  assert.strictEqual(page.data.canRetryRecord, true)
}
function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

async function verifyDetailShopChanges() {
  const store = require('../utils/store')
  let shop = 'A'
  store.getShopId = () => shop
  store.dataVersion = () => 0
  store.readyOrFailure = async () => null
  store.fetchRecord = async id => ({
    id, type: 'out', amount: 100, paidAmount: 10, createdAt: 1,
    customerId: shop, customerName: shop + ' 订单', lines: [{ lineId: '1', qty: 1, unitPrice: 100 }]
  })
  const aMembers = deferred()
  const readingMembers = deferred()
  store.listMembers = () => {
    if (shop !== 'A') return Promise.resolve({ members: [] })
    readingMembers.resolve()
    return aMembers.promise
  }
  let page
  require('../pages/record-edit/controller')(definition => { page = definition })
  page.setData = patch => Object.assign(page.data, patch)
  const readingA = page.onLoad({ id: 'same-id' })
  await readingMembers.promise
  shop = 'B'
  await page.onShow()
  aMembers.resolve({ members: [] })
  await readingA
  assert.strictEqual(page.data.customerName, 'B 订单', '旧店成员响应不能重新显示 A 店流水')
  assert.strictEqual(page.loadedShop, 'B')

  page.startEdit()
  page.data.remark = 'B 店草稿'
  const confirmed = deferred()
  page.selectComponent = () => ({ open: () => confirmed.promise })
  let writes = 0
  store.updateRecord = store.deleteRecord = async () => { writes++ }
  const pendingDelete = page.remove()
  shop = 'C'
  const navCount = calls.length
  page.goCollect()
  page.goReturn()
  await page.save()
  assert.strictEqual(calls.length, navCount, '换店后不能带旧流水或客户编号跳转')
  await page.onShow()
  confirmed.resolve({ confirm: true })
  await pendingDelete
  assert.strictEqual(writes, 0, '换店后不能提交旧草稿或确认删除旧单')
  assert.strictEqual(page.data.customerName, 'C 订单')
  assert.strictEqual(page.data.editing, false)
  assert.strictEqual(page.data.remark, '')

  const previousRead = deferred()
  const startedRead = deferred()
  store.fetchRecord = () => { startedRead.resolve(); return previousRead.promise }
  const previous = page.reloadRecord()
  await startedRead.promise
  store.fetchRecord = async () => null
  await page.reloadRecord()
  previousRead.reject(new Error('过期请求错误'))
  await previous
  assert.strictEqual(page.data.recordState, 'missing', '迟到的同店错误不覆盖较新的读取结果')
}
verifyReview().then(verifyModeArrival).then(verifyReturnLinks).then(verifyDetailShopChanges).then(() => console.log('senior-ui tests passed')).catch(error => {
  console.error(error)
  process.exitCode = 1
})
