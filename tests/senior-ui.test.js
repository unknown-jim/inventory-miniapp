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
assert.strictEqual(calls.pop().url, '/senior/index/index')
navigation.standardPage('product-detail')({ onLoad() { throw Error('有偏好时应打开大字页面') } })
registered.onLoad({ id: '货/1' })
registered.onReady()
assert.strictEqual(calls.pop().url, '/senior/product-detail/product-detail?id=' + encodeURIComponent('货/1'))
pages = [{ route: 'senior/products/products' }]
navigation.navigateTo({ url: '/pages/product-detail/product-detail?id=1' })
assert.strictEqual(calls.pop().url, '/senior/product-detail/product-detail?id=1')
navigation.openVersion('standard')
assert.strictEqual(calls.pop().url, '/pages/index/index')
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
verifyReview().then(() => console.log('senior-ui tests passed')).catch(error => {
  console.error(error)
  process.exitCode = 1
})
