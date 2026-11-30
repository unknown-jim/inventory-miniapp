const assert = require('assert')
const fs = require('fs')
const path = require('path')
const core = require('../cloudfunctions/ledger/ledger-core')
const memory = require('./memory-db')
const MemoryDb = memory.MemoryDb

const root = path.join(__dirname, '..')

function read(rel) {
  return fs.readFileSync(path.join(root, rel), 'utf8')
}

assert.strictEqual(
  read('utils/inventory.js'),
  read('cloudfunctions/ledger/inventory.js'),
  'cloudfunctions/ledger/inventory.js 与 utils/inventory.js 不一致，请运行 npm run sync:ledger-inventory'
)
assert.strictEqual(
  read('utils/ledger-apply.js'),
  read('cloudfunctions/ledger/ledger-apply.js'),
  'cloudfunctions/ledger/ledger-apply.js 与 utils/ledger-apply.js 不一致，请运行 npm run sync:ledger-inventory'
)

function idFactory() {
  let n = 0
  return function () {
    n += 1
    return 'id-' + n
  }
}


// 小程序从 2b-1 起必须带 apiVersion，服务端对会回传账本的 action 设了版本门。
// 版本门本身在 tests/ledger-records.test.js 里单独测。
async function call(db, makeId, openid, action, shopId, payload, now) {
  return core.dispatch({
    db: db,
    makeId: makeId,
    openid: openid,
    action: action,
    shopId: shopId,
    apiVersion: core.API_VERSION,
    payload: payload || {},
    now: now || 1000
  })
}

// 2b-2b：getLedger 不再回传整本流水（含未迁移的店），流水一律走 listRecords
// 分页取。老断言要的是「整本」，所以这里翻完全本。
async function allRecords(db, makeId, openid, shopId) {
  const out = []
  let cursor = ''
  for (let page = 0; page < 1000; page++) {
    const res = await call(db, makeId, openid, 'listRecords', shopId, { cursor: cursor, limit: 100 })
    res.records.forEach(function (item) { out.push(item) })
    if (!res.hasMore) break
    // 空页时服务端回 ''，直接赋值会把游标冲回开头
    cursor = res.cursor || cursor
  }
  return out
}

async function rejects(promise, re) {
  try {
    await promise
  } catch (error) {
    assert.ok(re.test(error.message), 'unexpected error: ' + error.message)
    return
  }
  assert.fail('expected to reject ' + re)
}

;(async function () {
  const db = new MemoryDb()
  const ids = idFactory()

  const shopARes = await call(db, ids, 'user-a', 'createShop', '', { name: '甲店' })
  const shopBRes = await call(db, ids, 'user-b', 'createShop', '', { name: '乙店' })
  const shopA = shopARes.shop.id
  const shopB = shopBRes.shop.id
  const ownerDoc = Object.keys(db.members).map(function (key) {
    return db.members[key]
  }).find(function (item) {
    return item.shopId === shopA && item.openid === 'user-a'
  })
  assert.ok(ownerDoc)
  assert.ok(!Object.prototype.hasOwnProperty.call(ownerDoc, 'displayName'))

  await rejects(
    call(db, ids, 'user-b', 'getLedger', shopA),
    /不是该店成员/
  )
  await rejects(
    call(db, ids, 'user-b', 'addSale', shopA, {
      payType: 'cash',
      items: [{ productId: 'missing', qty: 1, unitPrice: 1 }]
    }),
    /不是该店成员/
  )

  await call(db, ids, 'user-a', 'saveProduct', shopA, {
    name: '铜轴',
    costPrice: 10,
    salePrice: 20,
    stock: 1
  })

  const ledgerB = await call(db, ids, 'user-b', 'getLedger', shopB)
  assert.strictEqual(ledgerB.ledger.products.length, 0, 'shop B should not see shop A products')

  const ledgerA = await call(db, ids, 'user-a', 'getLedger', shopA)
  assert.strictEqual(ledgerA.ledger.products.length, 1)
  const productId = ledgerA.ledger.products[0].id
  assert.strictEqual(ledgerA.ledger.products[0].stock, 1)

  await call(db, ids, 'user-a', 'addSale', shopA, {
    payType: 'cash',
    items: [{ productId: productId, qty: 1, unitPrice: 20 }]
  })
  await rejects(
    call(db, ids, 'user-a', 'addSale', shopA, {
      payType: 'cash',
      items: [{ productId: productId, qty: 1, unitPrice: 20 }]
    }),
    /库存不足/
  )

  const after = await call(db, ids, 'user-a', 'getLedger', shopA)
  assert.strictEqual(after.ledger.products[0].stock, 0)
  assert.strictEqual(after.ledger.records, undefined, 'getLedger 不许再回传整本流水')
  const afterRecords = await allRecords(db, ids, 'user-a', shopA)
  const firstOut = afterRecords.find(function (item) {
    return item.type === 'out'
  })
  assert.ok(firstOut)
  assert.strictEqual(firstOut.operatorOpenid, 'user-a')
  assert.strictEqual(firstOut.operatorName, '')
  assert.strictEqual(afterRecords.filter(function (item) {
    return item.type === 'out'
  }).length, 1)

  const who = await call(db, ids, 'user-a', 'whoami')
  assert.strictEqual(who.openid, 'user-a')

  const shops = await call(db, ids, 'user-a', 'listShops')
  assert.strictEqual(shops.shops.length, 1)
  assert.strictEqual(shops.shops[0].name, '甲店')

  await call(db, ids, 'user-a', 'addMember', shopA, { openid: 'staff-c' })
  const members = await call(db, ids, 'staff-c', 'listMembers', shopA)
  assert.strictEqual(members.members.length, 2)
  const listedOwner = members.members.find(function (item) {
    return item.openid === 'user-a'
  })
  const listedStaff = members.members.find(function (item) {
    return item.openid === 'staff-c'
  })
  assert.strictEqual(listedOwner.displayName, '')
  assert.strictEqual(listedStaff.displayName, '')
  await rejects(
    call(db, ids, 'staff-c', 'addMember', shopA, { openid: 'staff-d' }),
    /只有店主能改成员/
  )
  await rejects(
    call(db, ids, 'staff-c', 'updateMember', shopA, { openid: 'user-a', displayName: '老板' }),
    /只能改自己的称呼/
  )
  const selfNamed = await call(db, ids, 'staff-c', 'updateMember', shopA, { displayName: '小李' })
  assert.strictEqual(selfNamed.member.displayName, '小李')
  await call(db, ids, 'staff-c', 'updateMember', shopA, { openid: '', displayName: '店员小李' })
  await call(db, ids, 'user-a', 'updateMember', shopA, { openid: 'staff-c', displayName: '小李' })
  await call(db, ids, 'user-a', 'addMember', shopA, { openid: 'staff-d', displayName: '小李' })
  const namedMembers = await call(db, ids, 'user-a', 'listMembers', shopA)
  assert.strictEqual(namedMembers.members.filter(function (item) {
    return item.displayName === '小李'
  }).length, 2)
  await rejects(
    call(db, ids, 'user-a', 'updateMember', shopA, {
      displayName: '一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十甲乙丙'
    }),
    /称呼最多 32 个字/
  )
  await call(db, ids, 'user-a', 'saveProduct', shopA, {
    name: '经手人货',
    costPrice: 1,
    salePrice: 2,
    stock: 10
  })
  const opLedger = await call(db, ids, 'user-a', 'getLedger', shopA)
  const opProduct = opLedger.ledger.products.find(function (item) {
    return item.name === '经手人货'
  })
  await call(db, ids, 'user-a', 'updateMember', shopA, { displayName: '老板甲' })
  const stamped = await call(db, ids, 'user-a', 'addSale', shopA, {
    payType: 'cash',
    items: [{ productId: opProduct.id, qty: 1, unitPrice: 2 }]
  })
  assert.strictEqual(stamped.result.order.operatorOpenid, 'user-a')
  assert.strictEqual(stamped.result.order.operatorName, '老板甲')
  const namedSale = await call(db, ids, 'user-a', 'addSale', shopA, {
    payType: 'cash',
    operatorName: '临时工',
    items: [{ productId: opProduct.id, qty: 1, unitPrice: 2 }]
  })
  assert.strictEqual(namedSale.result.order.operatorOpenid, '')
  assert.strictEqual(namedSale.result.order.operatorName, '临时工')
  const memberSale = await call(db, ids, 'user-a', 'addSale', shopA, {
    payType: 'cash',
    operatorOpenid: 'staff-c',
    items: [{ productId: opProduct.id, qty: 1, unitPrice: 2 }]
  })
  assert.strictEqual(memberSale.result.order.operatorOpenid, 'staff-c')
  assert.strictEqual(memberSale.result.order.operatorName, '小李')
  const overrideSale = await call(db, ids, 'user-a', 'addSale', shopA, {
    payType: 'cash',
    operatorOpenid: 'staff-c',
    operatorName: '现场帮忙',
    items: [{ productId: opProduct.id, qty: 1, unitPrice: 2 }]
  })
  assert.strictEqual(overrideSale.result.order.operatorOpenid, 'staff-c')
  assert.strictEqual(overrideSale.result.order.operatorName, '现场帮忙')
  const leftSale = await call(db, ids, 'user-a', 'addSale', shopA, {
    payType: 'cash',
    operatorOpenid: 'gone-user',
    operatorName: '老王',
    items: [{ productId: opProduct.id, qty: 1, unitPrice: 2 }]
  })
  assert.strictEqual(leftSale.result.order.operatorOpenid, 'gone-user')
  assert.strictEqual(leftSale.result.order.operatorName, '老王')
  const stampId = stamped.result.order.id
  assert.strictEqual(stamped.result.order.lines.length, 1)
  await call(db, ids, 'user-a', 'updateMember', shopA, { displayName: '新老板' })
  const kept = await call(db, ids, 'user-a', 'updateRecord', shopA, {
    id: stampId,
    qty: 1,
    unitPrice: 2
  })
  assert.strictEqual(kept.result.record.operatorOpenid, 'user-a')
  assert.strictEqual(kept.result.record.operatorName, '老板甲')
  const rewritten = await call(db, ids, 'user-a', 'updateRecord', shopA, {
    id: stampId,
    qty: 1,
    unitPrice: 2,
    operatorOpenid: '',
    operatorName: ''
  })
  assert.strictEqual(rewritten.result.record.operatorOpenid, '')
  assert.strictEqual(rewritten.result.record.operatorName, '')

  const dbRetry = new MemoryDb()
  const retryIds = idFactory()
  const shopRetry = await call(dbRetry, retryIds, 'user-a', 'createShop', '', { name: '并发店' })
  const shopId = shopRetry.shop.id
  await call(dbRetry, retryIds, 'user-a', 'saveProduct', shopId, {
    name: '铜轴',
    costPrice: 10,
    salePrice: 20,
    stock: 5
  })
  const stockProduct = (await call(dbRetry, retryIds, 'user-a', 'getLedger', shopId)).ledger.products[0]

  let phase = 'wait-t1-read'
  let resumeT1
  const t1Paused = new Promise(function (resolve) {
    resumeT1 = resolve
  })
  let t1ReadStarted
  const t1Read = new Promise(function (resolve) {
    t1ReadStarted = resolve
  })
  dbRetry.hooks.afterGetLedger = async function () {
    if (phase === 'wait-t1-read') {
      phase = 't1-paused'
      t1ReadStarted()
      await t1Paused
    }
  }

  const salePayload = {
    payType: 'cash',
    items: [{ productId: stockProduct.id, qty: 2, unitPrice: 20 }]
  }
  const t1 = call(dbRetry, retryIds, 'user-a', 'addSale', shopId, salePayload, 2000)
  await t1Read
  await call(dbRetry, retryIds, 'user-a', 'addSale', shopId, salePayload, 3000)
  resumeT1()
  await t1

  const retryLedger = await call(dbRetry, retryIds, 'user-a', 'getLedger', shopId)
  assert.strictEqual(retryLedger.ledger.products[0].stock, 1)
  assert.strictEqual((await allRecords(dbRetry, retryIds, 'user-a', shopId)).filter(function (item) {
    return item.type === 'out'
  }).length, 2)

  const dbShort = new MemoryDb()
  const shortIds = idFactory()
  const shopShort = await call(dbShort, shortIds, 'user-a', 'createShop', '', { name: '抢货店' })
  await call(dbShort, shortIds, 'user-a', 'saveProduct', shopShort.shop.id, {
    name: '铜轴',
    costPrice: 10,
    salePrice: 20,
    stock: 1
  })
  const shortProduct = (await call(dbShort, shortIds, 'user-a', 'getLedger', shopShort.shop.id)).ledger.products[0]
  let shortPhase = 'wait-t1-read'
  let resumeShort
  const shortPaused = new Promise(function (resolve) {
    resumeShort = resolve
  })
  let shortReadStarted
  const shortRead = new Promise(function (resolve) {
    shortReadStarted = resolve
  })
  dbShort.hooks.afterGetLedger = async function () {
    if (shortPhase === 'wait-t1-read') {
      shortPhase = 't1-paused'
      shortReadStarted()
      await shortPaused
    }
  }
  const shortSale = {
    payType: 'cash',
    items: [{ productId: shortProduct.id, qty: 1, unitPrice: 20 }]
  }
  const shortT1 = call(dbShort, shortIds, 'user-a', 'addSale', shopShort.shop.id, shortSale, 4000)
  await shortRead
  await call(dbShort, shortIds, 'user-a', 'addSale', shopShort.shop.id, shortSale, 5000)
  resumeShort()
  await rejects(shortT1, /库存不足/)
  const shortLedger = await call(dbShort, shortIds, 'user-a', 'getLedger', shopShort.shop.id)
  assert.strictEqual(shortLedger.ledger.products[0].stock, 0)
  assert.strictEqual((await allRecords(dbShort, shortIds, 'user-a', shopShort.shop.id)).filter(function (item) {
    return item.type === 'out'
  }).length, 1)

  const dbUndo = new MemoryDb()
  const undoIds = idFactory()
  const shopUndo = await call(dbUndo, undoIds, 'user-a', 'createShop', '', { name: '恢复店' })
  const undoShop = shopUndo.shop.id
  await call(dbUndo, undoIds, 'user-a', 'saveProduct', undoShop, {
    name: '铜轴',
    costPrice: 10,
    salePrice: 20,
    stock: 3
  })
  const undoProduct = (await call(dbUndo, undoIds, 'user-a', 'getLedger', undoShop)).ledger.products[0]
  // 记一笔销售再清空：latestClear 要能告诉「恢复清空前数据」的弹窗恢复的是
  // 哪一天、多少条流水（pages/shop/shop.js 的弹窗文案）。
  await call(dbUndo, undoIds, 'user-a', 'addSale', undoShop, {
    payType: 'cash',
    items: [{ productId: undoProduct.id, qty: 1, unitPrice: 20 }]
  })
  await call(dbUndo, undoIds, 'user-a', 'clearAll', undoShop)
  const cleared = await call(dbUndo, undoIds, 'user-a', 'getLedger', undoShop)
  assert.strictEqual(cleared.ledger.products.length, 0)
  assert.strictEqual(cleared.ledger.hasClearedBackup, true)
  assert.strictEqual(cleared.ledger.archivedClearCount, 1)
  assert.ok(!cleared.ledger.clearedBackup, 'getLedger must not send backup payload')
  assert.ok(!cleared.ledger.clearSnapshots, 'getLedger must not send snapshot list')
  assert.deepStrictEqual(cleared.ledger.latestClear, { savedAt: 1000, recordCount: 1 },
    'latestClear 带快照日期和条数（清空前那本账有 1 条销售）')
  // 升级前的老元数据只有 {id, savedAt}：recordCount 回 null，弹窗退化成只带日期。
  // 转换（mode:"snapshots"）会把它回填成归并条数，见 tests/ledger-migrate.test.js 的 S1/S3。
  dbUndo.ledgers[undoShop].clearSnapshots = dbUndo.ledgers[undoShop].clearSnapshots.map(function (meta) {
    return { id: meta.id, savedAt: meta.savedAt }
  })
  const legacyMeta = await call(dbUndo, undoIds, 'user-a', 'getLedger', undoShop)
  assert.strictEqual(legacyMeta.ledger.latestClear.recordCount, null,
    '老元数据缺 recordCount 时回 null，不猜一个数')
  await call(dbUndo, undoIds, 'user-a', 'saveProduct', undoShop, {
    name: '清空后新货',
    costPrice: 1,
    salePrice: 2,
    stock: 9
  })
  await call(dbUndo, undoIds, 'user-a', 'clearAll', undoShop)
  assert.strictEqual(Object.keys(dbUndo.clears).length, 2)
  await call(dbUndo, undoIds, 'user-a', 'restoreCleared', undoShop)
  const restored = await call(dbUndo, undoIds, 'user-a', 'getLedger', undoShop)
  assert.strictEqual(restored.ledger.products.length, 1)
  assert.strictEqual(restored.ledger.products[0].name, '清空后新货')
  assert.strictEqual(restored.ledger.products[0].stock, 9)
  assert.strictEqual(restored.ledger.hasClearedBackup, false)
  assert.strictEqual(restored.ledger.archivedClearCount, 2)
  const archived = Object.keys(dbUndo.clears).map(function (id) {
    return dbUndo.clears[id]
  })
  const firstArchive = archived.find(function (item) {
    return item.products && item.products[0] && item.products[0].id === undoProduct.id
  })
  assert.ok(firstArchive, 'older clear snapshot must stay on server')
  // 3 − 1：上面为了给 latestClear 造出非零条数，清空前记了一笔卖 1 件的销售
  assert.strictEqual(firstArchive.products[0].stock, 2)
  await rejects(
    call(dbUndo, undoIds, 'user-a', 'restoreCleared', undoShop),
    /没有可恢复的数据/
  )
  await rejects(
    call(dbUndo, undoIds, 'user-b', 'restoreCleared', undoShop),
    /不是该店成员/
  )

  await call(db, ids, 'user-a', 'saveProduct', shopA, {
    name: '调整轴',
    costPrice: 8,
    salePrice: 16,
    stock: 4
  })
  const ledgerAdjust = await call(db, ids, 'user-a', 'getLedger', shopA)
  const adjustProduct = ledgerAdjust.ledger.products.find(function (item) {
    return item.name === '调整轴'
  })
  assert.ok(adjustProduct)
  await call(db, ids, 'user-a', 'addAdjust', shopA, {
    productId: adjustProduct.id,
    direction: 'in',
    reason: 'surplus',
    qty: 2
  })
  const afterAdjust = await call(db, ids, 'user-a', 'getLedger', shopA)
  const adjusted = afterAdjust.ledger.products.find(function (item) {
    return item.id === adjustProduct.id
  })
  assert.strictEqual(adjusted.stock, 6)
  assert.strictEqual(adjusted.costPrice, 8)
  assert.ok((await allRecords(db, ids, 'user-a', shopA)).some(function (item) {
    return item.type === 'adjust_in'
  }))
  assert.strictEqual((await allRecords(db, ids, 'user-b', shopB)).filter(function (item) {
    return item.type === 'adjust_in' || item.type === 'adjust_out'
  }).length, 0)
  await rejects(
    call(db, ids, 'user-b', 'addAdjust', shopA, {
      productId: adjustProduct.id,
      direction: 'out',
      reason: 'damage',
      qty: 1
    }),
    /不是该店成员/
  )

  await rejects(
    call(db, ids, 'staff-c', 'deleteShop', shopA),
    /只有店主能删除店铺/
  )
  await rejects(
    call(db, ids, 'user-b', 'deleteShop', shopA),
    /不是该店成员/
  )
  await rejects(
    call(db, ids, 'user-a', 'deleteShop', ''),
    /请选择店铺/
  )

  // 换账套的三个写操作要店主。在补这一闸之前它们只过 requireMember，
  // staff-c 直接调云函数就能清空整店账本 —— 客户端把按钮藏起来只是 UX。
  await rejects(
    call(db, ids, 'staff-c', 'clearAll', shopA),
    /只有店主能清空、恢复或重灌账本/
  )
  await rejects(
    call(db, ids, 'staff-c', 'restoreCleared', shopA),
    /只有店主能清空、恢复或重灌账本/
  )
  await rejects(
    call(db, ids, 'staff-c', 'loadSeed', shopA),
    /只有店主能清空、恢复或重灌账本/
  )
  // 闸只挡这三个，不能顺手把店员挡在日常记账之外。
  const staffStillWrites = await call(db, ids, 'staff-c', 'saveCustomer', shopA, { name: '店员记的客户' })
  assert.ok(staffStillWrites.result.customer.id, 'staff should still be able to record day-to-day')

  // -------------------------------------------------------------------------
  // renameShop：店主改店名。11 条断言见规格 §5.1；改完这一组 shopA 的名字必须
  // 还是「甲店」，下面 tempShop 那段（shopsAfterTemp.shops[0].name === '甲店'）
  // 才不会被它带红。
  // -------------------------------------------------------------------------
  {
    const shopDocBefore = db.shops[shopA]
    const ledgerBefore = await call(db, ids, 'user-a', 'getLedger', shopA)
    const recordsBefore = await allRecords(db, ids, 'user-a', shopA)

    // L1：owner 改名成功，listShops 跟着换
    const renamed = await call(db, ids, 'user-a', 'renameShop', shopA, { name: '甲店改名' })
    assert.strictEqual(renamed.shop.name, '甲店改名')
    assert.strictEqual((await call(db, ids, 'user-a', 'listShops')).shops[0].name, '甲店改名')

    // L2：**本规格最重要的一条**。tx.setShop 是全文档 set，写 { _id, name } 会把
    // ownerOpenid / createdAt 一起抹掉 —— 店从此判不出谁是店主。
    assert.strictEqual(db.shops[shopA].ownerOpenid, 'user-a',
      '改名之后 ownerOpenid 没了：tx.setShop 是全文档 set，必须整份文档读回来再改一个字段')
    assert.strictEqual(db.shops[shopA].createdAt, shopDocBefore.createdAt,
      '改名之后 createdAt 变了：全文档 set 少带了字段')

    // L7：同名再改一次（不同的 now）不写库 —— renamedAt 不动
    const renamedAtFirst = db.shops[shopA].renamedAt
    await call(db, ids, 'user-a', 'renameShop', shopA, { name: '甲店改名' }, 2000)
    assert.strictEqual(db.shops[shopA].renamedAt, renamedAtFirst,
      '同名改名不该再写一次库（renamedAt 变了说明短路分支被拆了）')

    // L6：两侧边界 —— 16 个字通过，17 个字被拒
    await call(db, ids, 'user-a', 'renameShop', shopA, { name: '字'.repeat(16) })
    await rejects(
      call(db, ids, 'user-a', 'renameShop', shopA, { name: '字'.repeat(17) }),
      /店铺名称最多 16 个字/
    )

    // 收尾：把店名改回去，本组开头的 L8 断言要在「账本没动」的店上比
    await call(db, ids, 'user-a', 'renameShop', shopA, { name: '甲店' })

    // L8：改名不动账本 —— products / customers 逐字相等，流水条数不变
    const ledgerAfter = await call(db, ids, 'user-a', 'getLedger', shopA)
    assert.deepStrictEqual(ledgerAfter.ledger.products, ledgerBefore.ledger.products)
    assert.deepStrictEqual(ledgerAfter.ledger.customers, ledgerBefore.ledger.customers)
    assert.strictEqual((await allRecords(db, ids, 'user-a', shopA)).length, recordsBefore.length)

    // L3：店员改名被拒
    await rejects(
      call(db, ids, 'staff-c', 'renameShop', shopA, { name: '店员改的名' }),
      /只有店主能改店名/
    )
    // L4：非成员改名被拒
    await rejects(
      call(db, ids, 'user-b', 'renameShop', shopA, { name: '外人改的名' }),
      /不是该店成员/
    )
    // L5：空名与全空格都被拒
    await rejects(call(db, ids, 'user-a', 'renameShop', shopA, { name: '' }), /请填写店铺名称/)
    await rejects(call(db, ids, 'user-a', 'renameShop', shopA, { name: '   ' }), /请填写店铺名称/)

    // L9：建店同样受 16 字限制（同一份校验）
    await rejects(
      call(db, ids, 'user-a', 'createShop', '', { name: '字'.repeat(17) }),
      /店铺名称最多 16 个字/
    )

    // L11：店铺文档不存在 → 店铺不存在。单独一个 db：真把 shopA 从文档袋里删掉
    // 会弄坏下面 listShops 那几条断言。
    {
      const dbGone = new MemoryDb()
      const idsGone = idFactory()
      const shopGone = (await call(dbGone, idsGone, 'user-a', 'createShop', '', { name: '短命店' })).shop.id
      delete dbGone.shops[shopGone]
      await rejects(
        call(dbGone, idsGone, 'user-a', 'renameShop', shopGone, { name: '改不成的名' }),
        /店铺不存在/
      )
    }

    // L10：不进版本门。renameShop 用 apiVersion 1（老客户端）也能过，而
    // deleteShop 用同样的 apiVersion 1 照样被版本门挡住。
    await core.dispatch({
      db: db, makeId: ids, openid: 'user-a', action: 'renameShop', shopId: shopA,
      apiVersion: 1, payload: { name: '甲店' }, now: 1000
    })
    await rejects(
      core.dispatch({
        db: db, makeId: ids, openid: 'user-a', action: 'deleteShop', shopId: shopA,
        apiVersion: 1, payload: {}, now: 1000
      }),
      /请更新小程序到最新版本/
    )
  }

  const tempShop = await call(db, ids, 'user-a', 'createShop', '', { name: '临时店' })
  await call(db, ids, 'user-a', 'deleteShop', tempShop.shop.id)
  const shopsAfterTemp = await call(db, ids, 'user-a', 'listShops')
  assert.strictEqual(shopsAfterTemp.shops.filter(function (item) {
    return item.id === tempShop.shop.id
  }).length, 0)
  assert.strictEqual(shopsAfterTemp.shops.length, 1)
  assert.strictEqual(shopsAfterTemp.shops[0].name, '甲店')

  await call(db, ids, 'user-a', 'clearAll', shopA)
  assert.ok(Object.keys(db.clears).some(function (id) {
    return db.clears[id].shopId === shopA
  }))
  const deleted = await call(db, ids, 'user-a', 'deleteShop', shopA)
  assert.strictEqual(deleted.deleted, true)
  assert.strictEqual(db.shops[shopA], undefined)
  assert.strictEqual(db.ledgers[shopA], undefined)
  assert.strictEqual(Object.keys(db.members).filter(function (key) {
    return db.members[key].shopId === shopA
  }).length, 0)
  assert.strictEqual(Object.keys(db.clears).filter(function (id) {
    return db.clears[id].shopId === shopA
  }).length, 0)
  await rejects(
    call(db, ids, 'user-a', 'getLedger', shopA),
    /不是该店成员/
  )
  const shopsAfterDelete = await call(db, ids, 'user-a', 'listShops')
  assert.strictEqual(shopsAfterDelete.shops.length, 0)
  const staffShops = await call(db, ids, 'staff-c', 'listShops')
  assert.strictEqual(staffShops.shops.length, 0)
  const shopsB = await call(db, ids, 'user-b', 'listShops')
  assert.strictEqual(shopsB.shops.length, 1)
  assert.strictEqual(shopsB.shops[0].name, '乙店')
  const ledgerBStill = await call(db, ids, 'user-b', 'getLedger', shopB)
  assert.strictEqual(ledgerBStill.ledger.products.length, 0)

  // -------------------------------------------------------------------------
  // 商品图：image 走 saveProduct 入库；换图 / 删商品 / 恢复清空把作废 fileID 报进
  // result.obsoleteImages，服务端在事务提交后 best-effort 删文件（storage 注入）。
  // -------------------------------------------------------------------------
  {
    const dbImg = new MemoryDb()
    const imgIds = idFactory()
    const imgShop = (await call(dbImg, imgIds, 'user-a', 'createShop', '', { name: '图店' })).shop.id
    const imgA = 'cloud://env-1.bucket-2/shops/' + imgShop + '/products/a.jpg'
    const imgB = 'cloud://env-1.bucket-2/shops/' + imgShop + '/products/b.jpg'

    // a) 新建带合法 image
    const imgCreated = await call(dbImg, imgIds, 'user-a', 'saveProduct', imgShop, {
      name: '带图轴', costPrice: 1, salePrice: 2, stock: 1, image: imgA
    })
    assert.strictEqual(imgCreated.result.product.image, imgA)
    assert.deepStrictEqual(imgCreated.result.obsoleteImages, [], '新建不产生作废图')
    const imgProductId = imgCreated.result.product.id

    // b) 同 id 换图 → 旧图作废
    const imgSwapped = await call(dbImg, imgIds, 'user-a', 'saveProduct', imgShop, {
      id: imgProductId, name: '带图轴', costPrice: 1, salePrice: 2, image: imgB
    })
    assert.deepStrictEqual(imgSwapped.result.obsoleteImages, [imgA])

    // c) image 传 '' 清除 → 旧图同样作废
    const imgCleared = await call(dbImg, imgIds, 'user-a', 'saveProduct', imgShop, {
      id: imgProductId, name: '带图轴', costPrice: 1, salePrice: 2, image: ''
    })
    assert.deepStrictEqual(imgCleared.result.obsoleteImages, [imgB])

    // d) deleteProduct：带图的报图，不带图的报空数组
    await call(dbImg, imgIds, 'user-a', 'saveProduct', imgShop, {
      id: imgProductId, name: '带图轴', costPrice: 1, salePrice: 2, image: imgA
    })
    const imgNoProduct = (await call(dbImg, imgIds, 'user-a', 'saveProduct', imgShop, {
      name: '无图轴', costPrice: 1, salePrice: 2, stock: 1
    })).result.product
    assert.deepStrictEqual(
      (await call(dbImg, imgIds, 'user-a', 'deleteProduct', imgShop, { id: imgProductId })).result.obsoleteImages,
      [imgA])
    assert.deepStrictEqual(
      (await call(dbImg, imgIds, 'user-a', 'deleteProduct', imgShop, { id: imgNoProduct.id })).result.obsoleteImages,
      [])

    // e) image 前缀不是本店 / 不是 cloud:// → 事务都不开，直接拒绝
    await rejects(
      call(dbImg, imgIds, 'user-a', 'saveProduct', imgShop, {
        name: '挂别店图', costPrice: 1, salePrice: 2, stock: 1,
        image: 'cloud://env-1.bucket-2/shops/other-shop/products/x.jpg'
      }),
      /商品图地址不合法/
    )
    await rejects(
      call(dbImg, imgIds, 'user-a', 'saveProduct', imgShop, {
        name: '挂外链图', costPrice: 1, salePrice: 2, stock: 1,
        image: 'https://cdn.example.com/a.jpg'
      }),
      /商品图地址不合法/
    )

    // f) 注入记录型假 storage：作废 fileID 才会进 deleteFiles；
    //    不注入 storage（上面 a–e 全都）也不炸。
    const deletedFiles = []
    async function callWithStorage(action, payload) {
      return core.dispatch({
        db: dbImg,
        makeId: imgIds,
        openid: 'user-a',
        action: action,
        shopId: imgShop,
        apiVersion: core.API_VERSION,
        payload: payload,
        now: 1000,
        storage: {
          deleteFiles: async function (fileIds) {
            deletedFiles.push(fileIds)
          }
        }
      })
    }
    const stored = (await callWithStorage('saveProduct', {
      name: '存储轴', costPrice: 1, salePrice: 2, stock: 1, image: imgA
    })).result.product
    assert.deepStrictEqual(deletedFiles, [], '新建不动文件')
    await callWithStorage('saveProduct', {
      id: stored.id, name: '存储轴', costPrice: 1, salePrice: 2, image: imgB
    })
    assert.deepStrictEqual(deletedFiles, [[imgA]], '换图删旧图')
    // 服务端状态里混进一个非法 fileID（正常进不去，防御性过滤）：不许交给 deleteFiles
    const ledgerDoc = dbImg.ledgers[imgShop]
    const storedIdx = ledgerDoc.products.findIndex(function (item) {
      return item.id === stored.id
    })
    ledgerDoc.products[storedIdx].image = 'cloud://env-1.bucket-2/shops/other-shop/products/evil.jpg'
    await callWithStorage('deleteProduct', { id: stored.id })
    assert.deepStrictEqual(deletedFiles, [[imgA]], '非法 fileID 在提交后被过滤，不进 deleteFiles')

    // g) restoreCleared：清空后新记的带图商品在恢复时永久消失，图作废；
    //    快照带回来的商品的图保留（文件一直存在，恢复后继续指向它）。
    const dbRestore = new MemoryDb()
    const restoreIds = idFactory()
    const restoreShop = (await call(dbRestore, restoreIds, 'user-a', 'createShop', '', { name: '恢复图店' })).shop.id
    const restoreOldImage = 'cloud://env-1.bucket-2/shops/' + restoreShop + '/products/old.jpg'
    const restoreNewImage = 'cloud://env-1.bucket-2/shops/' + restoreShop + '/products/new.jpg'
    await call(dbRestore, restoreIds, 'user-a', 'saveProduct', restoreShop, {
      name: '清空前老货', costPrice: 1, salePrice: 2, stock: 5, image: restoreOldImage
    })
    const clearRes = await call(dbRestore, restoreIds, 'user-a', 'clearAll', restoreShop)
    assert.strictEqual(clearRes.result.obsoleteImages, undefined, 'clearAll 不发 obsoleteImages：商品都在快照里，还要留恢复路')
    await call(dbRestore, restoreIds, 'user-a', 'saveProduct', restoreShop, {
      name: '清空后新货', costPrice: 1, salePrice: 2, stock: 9, image: restoreNewImage
    })
    const restoreRes = await call(dbRestore, restoreIds, 'user-a', 'restoreCleared', restoreShop)
    assert.deepStrictEqual(restoreRes.result.obsoleteImages, [restoreNewImage],
      '清空后新记的商品恢复时永久消失，图作废')
    const restoredImgLedger = await call(dbRestore, restoreIds, 'user-a', 'getLedger', restoreShop)
    assert.strictEqual(restoredImgLedger.ledger.products[0].name, '清空前老货')
    assert.strictEqual(restoredImgLedger.ledger.products[0].image, restoreOldImage,
      '快照带回来的商品继续用原来的图')
  }

  {
    const trial = new MemoryDb()
    const makeId = idFactory()
    const callTrial = function (openid, shopId, action, payload, apiVersion) {
      return core.dispatch({ db: trial, openid: openid, shopId: shopId, makeId: makeId,
        action: action, payload: payload || {}, apiVersion: apiVersion || 3, now: 2000 })
    }
    const storeA = (await callTrial('owner', '', 'createShop', { name: '体验店' })).shop.id
    const storeB = (await callTrial('owner', '', 'createShop', { name: '其他店' })).shop.id
    await callTrial('owner', storeA, 'saveProduct', { name: '白布', stock: 10, salePrice: 10 })
    const productId = trial.ledgers[storeA].products[0].id
    const request = { id: 'request-01', shopId: storeA, bookId: storeA, generation: 0 }
    const purchase = { items: [{ lineId: 'cloth', productId: productId, target: 'product', qty: 2, unitPrice: 5 }],
      submission: request }
    await assert.rejects(callTrial('owner', storeA, 'addPurchase', purchase), /尚未开放/)
    await assert.rejects(callTrial('owner', storeB, 'addPurchase', purchase), /账套已变更/)
    trial.inventoryExtensionShops = [storeA]
    assert.strictEqual((await callTrial('owner', storeB, 'getLedger')).ledger.inventoryExtensions, false)
    await assert.rejects(callTrial('other', storeA, 'addPurchase', purchase), /不是该店成员/)
    await assert.rejects(callTrial('owner', storeA, 'addPurchase', purchase, 2), /更新小程序/)
    const made = await Promise.all([callTrial('owner', storeA, 'addPurchase', purchase),
      callTrial('owner', storeA, 'addPurchase', purchase)])
    const recordId = made[0].result.record.id
    assert.strictEqual(recordId, made[1].result.record.id)
    assert.strictEqual(trial.ledgers[storeA].products[0].stock, 12)
    await assert.rejects(callTrial('owner', storeA, 'updateRecord', { id: recordId, qty: 1 }, 2), /更新小程序/)
    await assert.rejects(callTrial('owner', storeA, 'deleteRecord', { id: recordId }, 2), /更新小程序/)
    trial.inventoryExtensionShops = []
    const replay = await callTrial('owner', storeA, 'addPurchase', purchase)
    assert.strictEqual(replay.result.record.id, recordId, '回执只读，关入口后仍能知道先前提交的结果')
    assert.strictEqual((await callTrial('owner', storeA, 'getRecord', { recordId: recordId }, 2)).record.id, recordId)
    await assert.rejects(callTrial('owner', storeA, 'addPurchase', Object.assign({}, purchase, {
      submission: Object.assign({}, request, { id: 'request-02' }) })), /尚未开放/)
    // 关闭新增入口后，现用正式版仍能照原接口记普通进货。
    await callTrial('owner', storeA, 'addPurchase', { productId: productId, qty: 1, unitPrice: 5 }, 2)
    assert.strictEqual(trial.ledgers[storeA].products[0].stock, 13)
    await callTrial('owner', storeA, 'deleteShop')
    assert.strictEqual(Object.keys(trial.requests).length, 0, '删店连同回执清理')
  }

  console.log('ledger tests passed')
})().catch(function (error) {
  console.error(error && error.stack ? error.stack : error)
  process.exit(1)
})
