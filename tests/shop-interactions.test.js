const assert = require('assert')
const store = require('../utils/store')
const navigation = require('../utils/ui-navigation')

function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

function pageFor(register) {
  let page
  register(definition => { page = definition })
  page.setData = function (patch) { Object.assign(this.data, patch) }
  return page
}

async function checkCloudResponseScope() {
  const storage = new Map([['inv_shop_id', 'A'], ['inv_shop_name', 'A店']])
  const calls = []
  global.wx = {
    getStorageSync: key => storage.get(key),
    setStorageSync: (key, val) => storage.set(key, val),
    removeStorageSync: key => storage.delete(key),
    showLoading() {}, hideLoading() {},
    cloud: { callFunction({ data }) {
      const reply = deferred()
      calls.push({ data, reply })
      return reply.promise
    } }
  }

  const rename = store.renameShop('改名')
  storage.set('inv_shop_id', 'B')
  storage.set('inv_shop_name', 'B店')
  calls.at(-1).reply.resolve({ result: { ok: true, shop: { id: 'A', name: '改名' } } })
  await rename
  assert.strictEqual(store.getShopName(), 'B店')

  const removal = store.deleteShop()
  storage.set('inv_shop_id', 'C')
  storage.set('inv_shop_name', 'C店')
  calls.at(-1).reply.resolve({ result: { ok: true } })
  await removal
  assert.strictEqual(store.getShopId(), 'C')

  storage.set('inv_pending_migrate', { customers: [{ id: 'old', name: '旧客' }] })
  const first = store.migrateLocal()
  const repeated = store.migrateLocal()
  assert.strictEqual(calls.filter(c => c.data.action === 'migrateLocal').length, 1)
  const uploading = calls.at(-1)
  assert.strictEqual(uploading.data.shopId, 'C')
  storage.set('inv_shop_id', 'D')
  await assert.rejects(() => store.migrateLocal(), /正在上传/)
  uploading.reply.resolve({ result: { ok: true, ledger: { customers: [{ id: 'old' }] } } })
  await Promise.all([first, repeated])
  assert.strictEqual(storage.has('inv_pending_migrate'), false)
  assert.deepStrictEqual(store.getCustomers(), [], '原店上传回包不能覆盖新店顾客')

  storage.set('inv_pending_migrate', { customers: [{ id: 'keep' }] })
  const invalid = store.migrateLocal()
  calls.at(-1).reply.resolve({ result: { ok: true } })
  await assert.rejects(() => invalid, /本机数据没有删/)
  assert(storage.has('inv_pending_migrate'))
}

async function checkActionReceipts() {
  const decorate = require('../senior/action-receipt-page')
  let stack = []
  let shop = 'A'
  let category = { id: 't', name: '店内原模板' }
  let product = { id: 'p', name: '商品', image: 'old.jpg' }
  let decision = false
  const prompts = []
  const writes = []
  const routes = []
  global.getCurrentPages = () => stack
  global.wx = {
    showToast() {}, navigateBack() { routes.push('back') },
    redirectTo(o) { routes.push(o.url) }, reLaunch(o) { routes.push(o.url) }
  }
  Object.assign(store, {
    getShopId: () => shop, getBookKey: () => shop + '-book', getCategory: () => category,
    getProduct: () => product, deleteCategory: async id => { writes.push(id); category = null }
  })
  function page(name) {
    const instance = decorate(pageFor(require('../pages/' + name + '/controller')))
    instance.route = 'senior/' + name + '/' + name
    instance.selectComponent = () => ({ open: async opts => { prompts.push(opts); return { confirm: decision } } })
    stack = [instance]
    return instance
  }
  const template = page('category-edit')
  template.setData({ id: 't', name: '未保存的模板改名', isEdit: true })
  await template.remove()
  assert(prompts.at(-1).title.includes('店内原模板'))
  assert.strictEqual(writes.length, 0)
  decision = true
  await Promise.all([template.remove(), template.remove()])
  assert.deepStrictEqual(writes, ['t'])
  assert(template.data.actionReceipt.body.includes('店内原模板'))
  template.finishActionReceipt()
  assert.strictEqual(routes.pop(), '/senior/categories/categories')

  const editor = page('product-edit')
  editor.setData({ id: 'p', isEdit: true, name: '商品', image: 'old.jpg' })
  decision = false
  await editor.removeImage()
  assert.strictEqual(editor.data.image, 'old.jpg')
  decision = true
  await editor.removeImage()
  assert.strictEqual(editor.data.image, '')
  assert.strictEqual(product.image, 'old.jpg')
  assert(!editor.data.actionReceipt)
  store.saveProduct = async () => { throw Error('网络失败') }
  await editor.save()
  assert(!editor.data.actionReceipt)
  assert.strictEqual(editor.data.saving, false)
  store.saveProduct = async data => { product = { id: data.id, name: data.name, image: data.image }; return [product] }
  await editor.save()
  assert(editor.data.actionReceipt.body.includes(product.name))
  const details = { route: 'senior/product-detail/product-detail', data: { productId: 'p' } }
  stack = [details, editor]
  editor.finishActionReceipt()
  assert.strictEqual(routes.pop(), 'back')

  // 微信有时已回 navigateBack:ok，编辑回执仍在栈顶；保留原列表的搜索条件再重试。
  const retryPage = page('category-edit')
  const previous = { route: 'senior/categories/categories', data: { keyword: '原筛选' } }
  stack = [previous, retryPage]
  const backRequests = []
  const redirects = []
  wx.navigateBack = options => backRequests.push(options)
  wx.redirectTo = options => redirects.push(options)
  retryPage.showActionReceipt('已删除', '', '返回', '/senior/categories/categories')
  retryPage.finishActionReceipt()
  retryPage.finishActionReceipt()
  assert.strictEqual(backRequests.length, 1, '仍在等待响应时只发一次返回')
  if (backRequests[0].success) backRequests[0].success()
  retryPage.finishActionReceipt()
  assert.strictEqual(backRequests.length, 1, '成功回调之后的连续点击不重复退栈')
  await new Promise(resolve => setTimeout(resolve, 450))
  retryPage.finishActionReceipt()
  assert.strictEqual(backRequests.length, 2, '微信报成功却仍在原页时可以重新点返回')
  assert.strictEqual(previous.data.keyword, '原筛选')
  stack.push({ route: 'senior/customers/customers', data: {} })
  backRequests[1].fail()
  assert.strictEqual(redirects.length, 0, '迟到的返回失败不能把新页面替换为旧列表')
  stack.pop()
  retryPage.finishActionReceipt()
  shop = 'B'
  backRequests[2].fail()
  assert.strictEqual(redirects.length, 0, '切店后不能打开旧店的返回目标')
  shop = 'A'
  retryPage.finishActionReceipt()
  backRequests[3].fail()
  assert.strictEqual(redirects.length, 1)
  assert.strictEqual(redirects[0].url, '/senior/categories/categories', '仍在原回执才走列表兜底')

  let members = [{ openid: 'staff', displayName: '李姐', role: 'staff' }]
  let failShops = false
  Object.assign(store, {
    readyOrFailure: async () => null, ensureReady: async () => {}, whoami: async () => 'owner',
    getShopName: () => shop ? '常青店' : '', getPendingMigrate: () => null,
    getStatus: () => ({ configured: true, shopId: shop, shopName: store.getShopName(), canBookkeep: !!shop }),
    getProducts: () => [], getCustomers: () => [], getCategories: () => [], getStats: () => ({}),
    hasClearedBackup: () => true, getLatestClear: () => ({ savedAt: 1728500000000, recordCount: 12 }),
    listMembers: async () => ({role: 'owner', members}),
    listShops: async () => {
      if (failShops) throw Error('network fail')
      return [{id:'A',name:'常青店',role:'owner'}, {id:'B',name:'其他店',role:'staff'}]
    }
  })
  const staff = page('members')
  const target = { currentTarget: { dataset: { openid: 'staff' } } }
  await staff.onShow()
  store.removeMember = async () => { throw Error('network fail') }
  await staff.removeMember(target)
  assert(!staff.data.actionReceipt)
  store.removeMember = async id => { members = members.filter(m => m.openid !== id) }
  await staff.removeMember(target)
  assert(staff.data.actionReceipt.body.includes('李姐'))
  staff.finishActionReceipt()
  assert(!staff.data.actionReceipt)
  assert.deepStrictEqual(staff.data.members, [])

  const management = page('shop')
  await management.onShow()
  let restored = 0
  store.restoreCleared = async () => { restored++ }
  decision = false
  await management.restoreCleared()
  assert.strictEqual(restored, 0)
  decision = true
  await management.restoreCleared()
  assert.strictEqual(restored, 1)
  assert(management.data.actionReceipt.body.includes('12 条流水'))
  management.finishActionReceipt()
  assert(!management.data.actionReceipt)
  assert.strictEqual(management.data.shopName, '常青店')
  let typedName = '错别字'
  let deleted = 0
  management.selectComponent = () => ({
    open: async opts => ({ confirm: true, content: opts.editable ? typedName : '' })
  })
  store.deleteShop = async () => { deleted++; shop = ''; failShops = true }
  await management.deleteShop()
  assert.strictEqual(deleted, 0)
  typedName = '常青店'
  await management.deleteShop()
  assert.strictEqual(deleted, 1)
  assert(management.data.actionReceipt.body.includes(typedName))
  management.finishActionReceipt()
  assert(!management.data.actionReceipt)
  assert(management.data.shopsLoadError)
  assert.deepStrictEqual(management.data.shops.map(s => s.id), ['B'], '刷列表失败也不能再次进入已删除的店')
}

async function main() {
  await checkCloudResponseScope()
  let dialogDefinition
  global.Component = definition => { dialogDefinition = definition }
  require('../components/confirm-dialog/index')
  const typedDialog = Object.assign({ data: Object.assign({}, dialogDefinition.data) }, dialogDefinition.methods)
  typedDialog.setData = patch => Object.assign(typedDialog.data, patch)
  const typed = typedDialog.open({ editable: true, requiredText: 'C店' })
  typedDialog.onInput({ detail: { value: '其他店' } })
  typedDialog.onConfirm()
  assert.strictEqual(typedDialog.data.show, true)
  typedDialog.onInput({ detail: { value: 'C店' } })
  typedDialog.onConfirm()
  assert.deepStrictEqual(await typed, { confirm: true, content: 'C店' })
  let current = 'A'
  const notices = []
  global.wx = { showToast: result => notices.push(result.title) }
  Object.assign(store, {
    getBookKey: () => current + '-book', getShopId: () => current, getShopName: () => current + '店',
    getStatus: () => ({ configured: true, shopId: current, shopName: current + '店', canBookkeep: true }),
    getPendingMigrate: () => ({ records: [] }), getProducts: () => [{}], hasClearedBackup: () => true,
    ensureReady: async () => {}, whoami: async () => 'owner',
    listShops: async () => [{ id: current, name: current + '店', role: 'owner' }]
  })
  const page = pageFor(require('../pages/shop/controller'))
  let dialog
  const prompts = []
  page.selectComponent = () => ({
    open(opts) { prompts.push(opts); dialog = deferred(); return dialog.promise },
    close() { if (dialog) dialog.resolve({ confirm: false }) }
  })
  await page.onShow()
  store.getProducts = () => []
  store.getCustomers = () => [{ id: 'customer-only' }]
  page.refreshLedgerReset(true)
  assert.strictEqual(page.data.isEmpty, false, '只有客户的账本也可以清空')
  let uploaded = 0
  store.migrateLocal = async () => { uploaded++ }
  const dismissed = page.migrateLocal()
  assert.strictEqual(uploaded, 0, '上传必须先确认目标店铺')
  assert(prompts.at(-1).body.includes('A店'))
  dialog.resolve({ confirm: false })
  await dismissed
  assert.strictEqual(uploaded, 0)
  const accepted = page.migrateLocal()
  const repeat = page.migrateLocal()
  dialog.resolve({ confirm: true })
  await Promise.all([accepted, repeat])
  assert.strictEqual(uploaded, 1)
  let cleared = 0
  store.clearAll = async () => { cleared++ }
  const pending = page.clearData()
  current = 'B'
  dialog.resolve({ confirm: true })
  await pending
  assert.strictEqual(cleared, 0, '旧店弹窗不得作用于当前新店')
  await page.onShow()
  const oldShops = deferred()
  store.listShops = () => oldShops.promise
  const older = page.onShow()
  await new Promise(resolve => setImmediate(resolve))
  current = 'C'
  store.listShops = async () => [{ id: 'C', name: '新店', role: 'staff' }]
  await page.onShow()
  oldShops.resolve([{ id: 'B', name: '旧店', role: 'owner' }])
  await older
  assert.strictEqual(page.data.shopName, '新店')
  assert.strictEqual(page.data.isOwner, false)
  const memberPage = pageFor(require('../pages/members/controller'))
  store.readyOrFailure = async () => null
  store.listMembers = async () => ({ role: 'owner', members: [{ openid:'other', displayName:'李姐', role:'staff' }] })
  await memberPage.onShow()
  const write = deferred()
  let writes = 0
  store.addMember = () => { writes++; return write.promise }
  const one = memberPage.addMember()
  const two = memberPage.addMember()
  assert.strictEqual(writes, 1, '连续点击添加只发一次')
  write.resolve()
  await Promise.all([one, two])
  assert(notices.includes('已添加店员'))
  let modal
  let launched = 0
  const stack = [{ route: 'pages/members/members', data: { newOpenid: '未提交身份码' } }]
  global.getCurrentPages = () => stack
  wx.getStorageSync = () => undefined
  wx.setStorageSync = () => {}
  wx.showModal = options => { modal = options }
  wx.reLaunch = options => { launched++; options.success() }
  navigation.openVersion('senior')
  assert(modal, '输入的身份码也是待保护的草稿')
  assert.strictEqual(launched, 0)
  modal.success({ confirm: false })
  assert.strictEqual(launched, 0)
  wx.getStorageSync = () => 'senior'
  stack[0] = { route: 'pages/shop/shop', data: {} }
  stack.push({ route: 'senior/display/display', data: {} })
  assert.strictEqual(navigation.visibleMode(), 'standard')
  navigation.openVersion('senior')
  assert.strictEqual(launched, 1, '自动跳转失败时仍可从真实标准版重试已保存的大字版')
  await checkActionReceipts()
  console.log('shop-interactions.test.js ok')
}
main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
