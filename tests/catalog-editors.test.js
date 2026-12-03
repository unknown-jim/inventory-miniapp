const assert = require('assert')
const store = require('../utils/store')
const navigation = require('../utils/ui-navigation')

function pageFor(name) {
  let page
  require('../pages/' + name + '/controller')(definition => { page = definition })
  page.setData = patch => Object.assign(page.data, patch)
  return page
}

function input(page, field, value) {
  page.onField({currentTarget: {dataset: {field}}, detail: {value}})
}

async function checkDuplicateSave(name, method) {
  const page = pageFor(name)
  page.setData({name: '新档案'})
  const fail = new Error('离线')
  store[method] = async () => { throw fail }
  await page.save()
  assert.strictEqual(page.data.saving, false, name + ' 保存失败应解锁重试')

  let writes = 0
  let accept
  store[method] = () => {
    writes++
    return new Promise(resolve => { accept = resolve })
  }
  const pending = page.save()
  const duplicate = page.save()
  assert.strictEqual(writes, 1, name + ' 请求途中连点只写一次')
  accept()
  await Promise.all([pending, duplicate])
  page.save()
  assert.strictEqual(writes, 1, name + ' 成功到返回前连点只写一次')
}

async function checkCustomerDraft() {
  let key = '主店/账一'
  let customer = {id: 'c', name: '张姐', phone: '123', address: '旧地址', remark: ''}
  store.getShopId = () => '主店'
  store.getBookKey = () => key
  store.getCustomer = () => customer
  store.isReady = () => true
  store.ready = async () => true
  store.readyOrFailure = async () => null
  let writes = 0
  store.saveCustomer = async payload => { writes++; return payload }
  const page = pageFor('customer-edit')
  page.onLoad({id: 'c'})
  await page.onShow()
  input(page, 'phone', '')
  input(page, 'address', '未保存的地址')
  customer = Object.assign({}, customer, {name: '新称呼', account: {count: 1}})
  await page.onShow()
  assert.strictEqual(page.data.phone, '', '手动清空也是有效编辑')
  assert.strictEqual(page.data.address, '未保存的地址')
  assert.strictEqual(page.data.name, '新称呼', '未动的字段刷新到最新值')
  assert.strictEqual(page.data.canDelete, false)
  key = '主店/账二'
  await page.onShow()
  assert.strictEqual(page.data.address, '')
  input(page, 'name', '过期页面')
  await page.save()
  assert.strictEqual(writes, 0, '换账后原表单不能修改同ID的客户')

  const removed = pageFor('customer-edit')
  removed.onLoad({id: 'c'})
  await removed.onShow()
  input(removed, 'remark', '未提交')
  customer = null
  await removed.onShow()
  assert.strictEqual(removed.data.remark, '')
  assert.strictEqual(removed.data.canSave, false)
  await removed.save()
  assert.strictEqual(writes, 0)

  const added = pageFor('customer-edit')
  added.onLoad({})
  await added.onShow()
  input(added, 'name', '新客户')
  await added.onShow()
  assert.strictEqual(added.data.name, '新客户')
  key = '主店/账三'
  await added.onShow()
  assert.strictEqual(added.data.name, '')
  await added.save()
  assert.strictEqual(writes, 0)

  const fresh = pageFor('customer-edit')
  fresh.onLoad({})
  await fresh.onShow()
  input(fresh, 'name', '新客户')
  await fresh.save()
  await fresh.save()
  assert.strictEqual(writes, 1, '新客户成功后连点不会再保存')
}

function checkReturnAfterSave() {
  const page = {route: 'senior/category-edit/category-edit'}
  const replacement = {route: 'senior/shop/shop'}
  let current = [page]
  let callback
  let backCount = 0
  let list = ''
  const timer = global.setTimeout
  global.setTimeout = fn => { callback = fn }
  global.getCurrentPages = () => current
  global.wx.navigateBack = options => { backCount++; options.fail() }
  global.wx.reLaunch = options => { list = options.url }
  try {
    navigation.returnAfterSave(page, '/pages/categories/categories')
    current = [replacement]
    callback()
    assert.strictEqual(backCount, 0, '手动离开的页面不能再退一页')
    current = [page]
    navigation.returnAfterSave(page, '/pages/categories/categories')
    callback()
    assert.strictEqual(backCount, 1)
    assert.strictEqual(list, '/senior/categories/categories', '直达编辑页没有上一页时返回本版列表')
  } finally {
    global.setTimeout = timer
    global.getCurrentPages = () => []
  }
}

async function main() {
  global.wx = {setNavigationBarTitle() {}, showToast() {}, navigateBack() {}}
  global.getCurrentPages = () => []
  await checkDuplicateSave('product-edit', 'saveProduct')
  await checkDuplicateSave('category-edit', 'saveCategory')
  await checkCustomerDraft()
  checkReturnAfterSave()
  console.log('catalog-editors tests passed')
}
main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
