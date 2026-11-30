const assert = require('assert')

// 单据通过界面创建和撤销。仅从开发者工具注入的内存账读取原值以核对结果。
module.exports = async function runStockExtensions(mp, h) {
  async function readBook() {
    const result = await mp.evaluate(function () {
      return { memory: wx.getStorageSync('inv_test_memory_ledger'), shop: wx.getStorageSync('inv_shop_id'),
        products: wx.getStorageSync('inv_products'), skus: wx.getStorageSync('inv_skus') }
    })
    assert.strictEqual(result.memory, true, '库存专项只在内存账运行')
    assert.strictEqual(result.shop, 'ui-test-shop', '只在专项测试店写入')
    result.records = await h.readRecords(mp)
    return result
  }

  async function element(host, selector) {
    await h.waitFor(host, async function () { return !!(await host.$(selector)) }, '出现 ' + selector)
    return host.$(selector)
  }
  async function tapAt(page, host, selector, index) {
    await h.waitFor(page, async function () { return (await host.$$(selector)).length > index }, '出现 ' + selector + ' 第 ' + (index + 1) + ' 行')
    await (await host.$$(selector))[index].tap()
  }
  async function addLine(page, panel, product, target, qty, price) {
    await h.tapInSheet(panel, '.js-batch-pick')
    await h.typeInSheet(panel, '.js-batch-search', product.sku, '按货号查找商品', 'keyword')
    await h.waitFor(page, async function () { const d = await panel.data(); return d.choices.length === 1 && d.choices[0].id === product.id }, '准确匹配货号')
    await h.tapInSheet(panel, '.choice')
    await h.waitFor(page, async function () { return (await panel.data()).productId === product.id }, '选中商品')
    if (target) {
      const index = (await panel.data()).options.findIndex(function (x) { return x.key === target })
      assert.ok(index >= 0, '待加工商品必须能选择成品格')
      await tapAt(page, panel, '.js-batch-target', index)
    }
    await h.typeInSheet(panel, '.js-batch-qty', qty, '输入件数', 'qty')
    await h.typeInSheet(panel, '.js-batch-price', price, '输入进价', 'unitPrice')
    await h.tapInSheet(panel, '.js-batch-add')
    await h.waitFor(page, async function () { return !(await panel.data()).productId }, '明细进入清单')
  }
  async function removeTestRecord(id) {
    const page = await h.goto(mp, 'navigateTo', '/pages/record-edit/record-edit?id=' + encodeURIComponent(id), '撤销专项测试单')
    await element(page, '.js-remove')
    await h.tap(page, '.js-remove')
    await h.tapConfirmOk(page, '确认撤销专项测试单')
    await h.waitFor(page, async function () { return !(await readBook()).records.some(function (r) { return r.id === id }) }, '测试单已撤销')
    await h.waitForPage(mp, 'pages/index/index', '撤销后回到标准首页')
  }

  const before = await readBook()
  const plain = before.products.find(function (p) { return p.sku === 'MK-001' })
  const hoodie = before.products.find(function (p) { return p.sku === 'HD-006' })
  assert.ok(plain && hoodie, '需要内存种子商品')
  const cells = before.skus.filter(function (s) { return s.productId === hoodie.id })
  const blank = cells.find(function (s) { return s.isBlank })
  const finished = cells.find(function (s) { return !s.isBlank })
  assert.ok(blank && finished)

  const purchase = await h.goto(mp, 'reLaunch', '/pages/purchase/purchase', '标准进货入口')
  await h.waitPageReady(purchase)
  await element(purchase, '.js-purchase-batch')
  await h.tap(purchase, '.js-purchase-batch')
  const panel = await element(purchase, '#purchase-lines')
  await addLine(purchase, panel, plain, '', '1', '3')
  await addLine(purchase, panel, hoodie, finished.id, '2', '47')
  await h.tapInSheet(panel, '.js-batch-review')
  await h.waitFor(purchase, async function () { return (await panel.data()).stage === 'review' }, '整单核对')
  assert.strictEqual((await panel.data()).totalAmount, '97.00')
  await h.tapInSheet(panel, '.js-batch-confirm')
  await h.waitFor(purchase, async function () { return (await panel.data()).stage === 'done' }, '多行进货已入库')
  const purchaseId = (await panel.data()).recordId
  await h.tapInSheet(panel, '.js-batch-open-record')
  const detail = await h.waitForPage(mp, 'pages/record-edit/record-edit', '标准进货流水')
  await h.waitFor(detail, async function () { return (await detail.$$('.line-title')).length === 2 }, '进货详情显示两行商品')
  const names = await detail.$$('.line-title')
  assert.deepStrictEqual(await Promise.all(names.map(function (name) { return name.text() })), [plain.name, hoodie.name])
  await h.tap(detail, '.js-edit')
  await h.waitFor(detail, async function () { return (await detail.$$('.js-line-qty')).length === 2 }, '进货编辑显示两行数量输入框')
  const qtyInputs = await detail.$$('.js-line-qty')
  const quantities = await Promise.all(qtyInputs.map(function (input) { return input.value() }))
  assert.deepStrictEqual(quantities.map(Number), [1, 2], '两个数量输入框显示原进货件数')
  await qtyInputs[1].input('3')
  await h.waitFor(detail, async function () {
    const total = await detail.$('.form-card .total')
    return total && (await total.text()) === '本单进货金额 ¥144.00'
  }, '修改第二行数量后显示重算的进货金额')
  await h.tap(detail, '.js-save')
  await h.waitForPage(mp, 'pages/purchase/purchase', '保存修改')
  const changed = (await readBook()).records.find(function (r) { return r.id === purchaseId })
  assert.ok(changed, '当前账套保留修改后的进货单')
  assert.strictEqual(changed.amount, 144)
  assert.deepStrictEqual(changed.lines.map(function (l) { return l.qty }), [1, 3])

  const seniorPurchase = await h.goto(mp, 'reLaunch', '/senior/purchase/purchase', '大字进货入口')
  await element(seniorPurchase, '#purchase-lines')
  const product = await h.goto(mp, 'navigateTo', '/senior/product-detail/product-detail?id=' + encodeURIComponent(hoodie.id), '大字商品详情')
  await element(product, '.js-detail-process')
  await h.tap(product, '.js-detail-process')
  const processPage = await h.waitForPage(mp, 'senior/convert/convert', '大字提前加工')
  await h.waitFor(processPage, async function () { return (await processPage.data()).fromSkuId === blank.id }, '待加工库存已选中')
  const toIndex = (await processPage.data()).toOptions.findIndex(function (o) { return o.id === finished.id })
  assert.ok(toIndex >= 0)
  await tapAt(processPage, processPage, '.js-convert-to', toIndex)
  await h.typeInto(processPage, '.js-convert-qty', '1', '加工数量', 'qty')
  await h.tap(processPage, '.js-convert-submit')
  const review = await element(processPage, '#book-review')
  await h.waitFor(processPage, async function () { return (await review.data()).state === 'review' }, '加工前核对')
  await h.tapInSheet(review, '.primary')
  await h.waitFor(processPage, async function () { return (await review.data()).state === 'done' }, '加工完成')
  const processId = (await review.data()).recordIds[0]
  const after = await readBook()
  const processRecord = after.records.find(function (r) { return r.id === processId })
  assert.ok(processRecord, '当前账套含有刚刚完成的加工单')
  assert.strictEqual(processRecord.convertKind, 'process')
  assert.strictEqual(after.skus.find(function (s) { return s.id === blank.id }).stock, blank.stock - 1)
  assert.strictEqual(after.skus.find(function (s) { return s.id === finished.id }).stock, finished.stock + 4)

  await h.goto(mp, 'reLaunch', '/pages/index/index', '还原标准首页')
  await removeTestRecord(processId)
  await removeTestRecord(purchaseId)
  const restored = await readBook()
  assert.strictEqual(restored.records.length, before.records.length)
  const restoredPlain = restored.products.find(function (p) { return p.id === plain.id })
  assert.strictEqual(restoredPlain.stock, plain.stock)
  assert.strictEqual(restoredPlain.costPrice, plain.costPrice)
  cells.forEach(function (old) {
    const now = restored.skus.find(function (s) { return s.id === old.id })
    assert.strictEqual(now.stock, old.stock)
    assert.strictEqual(now.costPrice, old.costPrice)
  })
}
