// 客户端账本缓存（utils/store.js）和四个页面的 node 测试。
//
// 为什么要有这个文件：2b-2b 之后，「分页」的全部客户端逻辑都落在 utils/store.js
// 和四个页面上 —— 游标累积、在飞响应的丢弃、触底连发的锁、dataVersion 脏标记、
// 「算不出当时欠款就不开单」。这些 **npm run test:ui 跑不了**（要开发者工具），
// 所以这里是它们**唯一**的落点：用 wx 存根把真实的 utils/store.js 和真实的
// Page({...}) 跑起来，云端换成 tests/memory-db.js + 真实的 ledger-core.dispatch，
// 走的是真实的整条链路，不是替身。
//
// 覆盖（方案 §六 的 T-B5，11 组）：
//    1 分页累积不重不漏
//    2 正好整页倍数：空页 cursor='' 不许把游标冲回开头（F6/F7）
//    3 切类型重置列表
//    4 在飞的旧响应必须丢弃（没写 reqToken 保护时必挂）
//    5 onReachBottom 连发只发一次（实例级锁，不能用 data.loading）；
//      手动「加载更多」（onLoadMore / onLoadMoreLedger）连点走同一套锁
//    6 dataVersion 语义：读不涨、记账涨、页面据此决定要不要重来
//    7 记账之后不再重拉整本（recordDelta / refillRecords 都已删）
//    8 customer-detail：明细取不到时金额仍是服务端权威值（2b-1a 的 B1 回归）
//    9 record-edit：算不出当时欠款就不开单
//   10 打开一张不在任何已加载页里的单
//   11 内存模式一整节（memoryRecordStore.page / getRecord / getSlip / today）
//   12 换账套之后，上一本账的 recent / today 必须当场清掉
//   13 聚合漂移哨兵（aggregatesStale）和 latestClear 的客户端落点
//   14 本机账本分片上传一整节（planShards 原子组切法 / 分片 vs 一次性逐项相等 /
//      混代语料上传载荷不被归并回填污染 / 中途失败本机原件不删 / 小账本和孤儿
//      退货退回一次性上传 / planShards 单元含 firstChars）
//   15 送货单导出样式按客户记忆（多店隔离 / 散客 no-op / 非法值兜底 / 写读往返）
// 外加原有的：settleResponse 绝不抛、ready() 的语义。
const assert = require('assert')
const core = require('../cloudfunctions/ledger/ledger-core')
const apply = require('../utils/ledger-apply')
const inventory = require('../utils/inventory')
const util = require('../utils/util')
const messages = require('../utils/messages')
const shard = require('../utils/ledger-shard')
const memory = require('./memory-db')

const MemoryDb = memory.MemoryDb

const STORE_PATH = require.resolve('../utils/store')
// B9：欠款卡与往来明细搬到了客户详情页；customer-edit 收缩成纯表单，本文件不再测它。
const CUSTOMER_DETAIL_PATH = require.resolve('../pages/customer-detail/customer-detail')
const RECORDS_PATH = require.resolve('../pages/records/records')
const RECORD_EDIT_PATH = require.resolve('../pages/record-edit/record-edit')
const INDEX_PATH = require.resolve('../pages/index/index')

// 流水页一页 20 条，和 pages/records/records.js 的 PAGE_SIZE 一致
const PAGE_SIZE = 20

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
}

function idFactory(prefix) {
  let n = 0
  return function () {
    n += 1
    return (prefix || 'id') + '-' + n
  }
}

// 把控制权交回事件循环，让在飞的 promise 走到下一个 await
function tick(times) {
  let p = Promise.resolve()
  for (let i = 0; i < (times || 3); i++) {
    p = p.then(function () {})
  }
  return p
}

// ---------------------------------------------------------------------------
// wx 存根 + 假云端
// ---------------------------------------------------------------------------

function newHarness(options) {
  options = options || {}
  const h = {
    db: options.db || new MemoryDb(),
    openid: options.openid || 'owner-openid',
    makeId: options.ids || idFactory('c'),
    // **用真实时钟**：客户端给的 dayStart 是 startOfDay(Date.now())，而服务端的
    // isValidDayStart 会拿它和 now 比。夹具用从 1000 起步的合成时钟时，任何真实
    // 的 dayStart 都会被判成「远超今天」，today 恒为 null —— 那样今日三项这条
    // 线根本演示不出来。需要「很久以前的流水」时显式给 createdAt。
    clock: options.clock || Date.now(),
    storage: {},
    toasts: [],
    calls: [],
    // wx.showModal 收到的参数（utils/maintenance.js 的维护弹窗在这里落地）
    modals: [],
    // { [action]: { times, message } }，times 次之内直接拒绝，模拟网络抖动
    failures: {},
    // 落盘全部失败（storage 满 / 单 key 超 1 MB）
    storageThrows: false,
    // 改写服务端回包，用来模拟畸形回包
    rewrite: null,
    // 返回一个 promise 就把这次回包按住，直到它 resolve（造在飞的旧响应）
    gate: null,
    // wx.showModal 同步抛错（15f 用）
    modalThrows: false,
    // wx.showModal 回 fail（屏上已经有一个弹窗时微信就是这么回的，15g 用）
    modalFails: false
  }

  h.wx = {
    getStorageSync: function (key) {
      return Object.prototype.hasOwnProperty.call(h.storage, key) ? clone(h.storage[key]) : ''
    },
    setStorageSync: function (key, value) {
      if (h.storageThrows) throw new Error('存储空间已满')
      h.storage[key] = clone(value)
    },
    removeStorageSync: function (key) {
      delete h.storage[key]
    },
    showLoading: function () {},
    hideLoading: function () {},
    showToast: function (o) { h.toasts.push(o) },
    // **必须调 complete**：utils/maintenance.js 的 showing 靠它复位，
    // 不调的话第二个弹窗永远被「在屏上」挡掉。
    // modalThrows 造「wx.showModal 同步抛错」：弹窗绝不能有本事把一次
    // 已经成功的记账报成失败（见下面 15f）。
    showModal: function (o) {
      h.modals.push(o)
      if (h.modalThrows) throw new Error('showModal 炸了')
      // 微信的顺序是先 fail 后 complete
      if (h.modalFails && o && o.fail) o.fail({ errMsg: 'showModal:fail' })
      if (o && o.complete) o.complete({})
    },
    setNavigationBarTitle: function () {},
    navigateTo: function () {},
    cloud: {
      // 和 cloudfunctions/ledger/index.js 的 exports.main 同形状：
      // 成功回 { ok: true, ...result }，失败回 { ok: false, error }
      callFunction: function (args) {
        const data = (args && args.data) || {}
        h.calls.push(clone(data))
        const fail = h.failures[data.action]
        if (fail && fail.times > 0) {
          fail.times -= 1
          return Promise.reject(new Error(fail.message || '网络抖动'))
        }
        h.clock += 10
        const held = h.gate ? h.gate(data) : null
        return core.dispatch({
          db: h.db,
          makeId: h.makeId,
          openid: h.openid,
          action: data.action,
          shopId: data.shopId,
          apiVersion: data.apiVersion,
          payload: data.payload || {},
          now: h.clock
        }).then(function (result) {
          const shaped = h.rewrite ? h.rewrite(data, result, h) : result
          const packed = { result: Object.assign({ ok: true }, shaped) }
          return held ? held.then(function () { return packed }) : packed
        }, function (error) {
          // 和 cloudfunctions/ledger/index.js 的 exports.main 同形状：
          // 失败分支也要把 error.maintenance 抬进回包（维护开着时写被拒，
          // 客户端靠这个字段弹维护窗，而不是把维护当普通记账失败）
          const packed = { result: { ok: false, error: (error && error.message) || '记账失败' } }
          if (error && error.maintenance) packed.result.maintenance = error.maintenance
          return held ? held.then(function () { return packed }) : packed
        })
      }
    }
  }
  return h
}

// 服务端直连：模拟「另一台设备」，客户端缓存对它完全不感知
function serverCall(h, action, payload) {
  h.clock += 10
  return core.dispatch({
    db: h.db,
    makeId: h.makeId,
    openid: h.openid,
    action: action,
    shopId: h.shopId,
    apiVersion: core.API_VERSION,
    payload: payload || {},
    now: h.clock
  })
}

function countCalls(h, action) {
  return h.calls.filter(function (item) {
    return item.action === action
  }).length
}

// 集合里当前账套的全部流水，按 sortKey 倒序。**不经过任何查询层** ——
// 直接读 MemoryDb 的文档袋，所以它是分页结果的独立参照物。
function serverRecords(h) {
  const ledger = h.db.ledgers[h.shopId]
  const bookId = ledger && ledger.bookId
  const docs = Object.keys(h.db.records).map(function (key) {
    return h.db.records[key]
  }).filter(function (doc) {
    return doc.bookId === bookId
  })
  docs.sort(function (a, b) {
    if (a.sortKey === b.sortKey) return 0
    return a.sortKey > b.sortKey ? -1 : 1
  })
  return docs.map(apply.fromRecordDoc)
}

// 直接往集合里灌流水：图的是能自由控制条数（整页倍数）、type 分布和 createdAt，
// 比走一遍业务动作快得多，也更好控制边界。
function seedRecords(h, count, options) {
  options = options || {}
  const ledger = h.db.ledgers[h.shopId]
  const bookId = ledger.bookId
  const types = options.types || ['opening']
  const made = []
  for (let i = 0; i < count; i++) {
    const type = types[i % types.length]
    const withCustomer = !!options.customerId && (type === 'opening' || type === 'out')
    made.push({
      id: (options.prefix || 'seed') + '-' + i,
      type: type,
      amount: 1,
      profit: 0,
      remark: '',
      customerId: withCustomer ? options.customerId : '',
      customerName: withCustomer ? '播种客户' : '',
      customerPhone: '',
      customerAddress: '',
      payType: 'cash',
      // 很久以前：不能落进「今天」，否则今日三项那几条断言会被它污染
      createdAt: 1000000 + i,
      lines: []
    })
  }
  made.forEach(function (record) {
    const doc = apply.toRecordDoc(record, bookId, h.shopId)
    h.db.records[doc._id] = doc
  })
  h.db.ledgers[h.shopId] = Object.assign({}, ledger, {
    customers: options.customerId
      ? [{ id: options.customerId, name: '播种客户', phone: '', address: '' }]
      : ledger.customers,
    accounts: inventory.foldAccountTerms(made),
    aggregate: inventory.foldTotalTerms(made)
  })
  return made
}

// 每个场景都要一份全新的 store：模块级 cache 是单例，不重载会串场
function loadStore(h) {
  global.wx = h.wx
  delete require.cache[STORE_PATH]
  // require 只吃字面量（变量传入会被安全扫描按命令注入拦）；
  // '../utils/store' 与 STORE_PATH 解析到同一个文件，缓存键一致。
  return require('../utils/store')
}

// 开一家店并把客户端指向它。createShop 走服务端直连，省掉一轮客户端建店流程。
async function openShop(h, name) {
  const res = await serverCall(h, 'createShop', { name: name || '测试店' })
  h.shopId = res.shop.id
  h.storage['inv_shop_id'] = h.shopId
  h.storage['inv_shop_name'] = res.shop.name
  return h.shopId
}

// store.js 的降级路径全靠 console.warn 记一笔。收下来既是断言材料，
// 也免得把 npm test 的输出淹掉 —— 这些异常都是用例自己造的。
const warns = []
console.warn = function () {
  warns.push(Array.prototype.slice.call(arguments).join(' '))
}

function takeWarns(re) {
  const hit = warns.filter(function (line) { return re.test(line) })
  warns.length = 0
  return hit
}

async function rejects(fn, re) {
  try {
    await fn()
  } catch (error) {
    assert.ok(re.test(error.message), '错误信息对不上: ' + error.message)
    return error
  }
  assert.fail('本该抛错: ' + re)
}

// ---------------------------------------------------------------------------
// 被测页面：Page({...}) 的 options 抓出来，配一个最小的 setData
// ---------------------------------------------------------------------------

// require 只吃字面量（变量传入会被安全扫描按命令注入拦）。缓存清理仍用
// require.resolve 出来的绝对路径常量（那不是 require 调用，不拦）；真正的
// 加载走这张表。新页面进了测试就先在这里登记一行，loadPage 会点名报错。
const PAGE_LOADERS = {
  [RECORDS_PATH]: function () { return require('../pages/records/records') },
  [RECORD_EDIT_PATH]: function () { return require('../pages/record-edit/record-edit') },
  [CUSTOMER_DETAIL_PATH]: function () { return require('../pages/customer-detail/customer-detail') },
  [INDEX_PATH]: function () { return require('../pages/index/index') }
}

function loadPage(modulePath) {
  let captured = null
  global.Page = function (options) { captured = options }
  delete require.cache[modulePath]
  const load = PAGE_LOADERS[modulePath]
  assert.ok(load, 'loadPage 没登记这个页面，先在 PAGE_LOADERS 里加一行: ' + modulePath)
  load()
  assert.ok(captured, '页面没有调用 Page()')
  return captured
}

function mountPage(options, initialData) {
  const inst = Object.assign({}, options)
  inst.data = Object.assign(clone(options.data) || {}, initialData || {})
  inst.setData = function (patch, cb) {
    Object.assign(inst.data, patch)
    if (cb) cb()
  }
  return inst
}

function tapType(type) {
  return { currentTarget: { dataset: { type: type } } }
}

// 云模式测试只需要「环境 ID 已配置」这个前提，不该和真实的部署配置绑在一起：
// 按 docs/cloud-ledger.md，CLOUD_ENV_ID 空着是合法状态，那时不该让单测变红。
require('../utils/cloud-config')
require.cache[require.resolve('../utils/cloud-config')].exports = {
  CLOUD_ENV_ID: 'test-env',
  getCloudEnvId: function () { return 'test-env' },
  isConfigured: function () { return true },
  missingMessage: function () { return '未配置云环境 ID，无法记账。' }
}

;(async function () {

  // -------------------------------------------------------------------------
  // 0) 基本形态：ready() 之后有四张表 + 权威 totals，但**没有**流水全集。
  //    每一次调用都必须带 apiVersion，否则服务端版本门会把新客户端也挡了。
  // -------------------------------------------------------------------------
  {
    const h = newHarness({ ids: idFactory('a') })
    await openShop(h)
    const store = loadStore(h)

    assert.strictEqual(await store.ready(), true, 'getLedger 正常时 ready() 必须是 true')
    assert.strictEqual(store.isReady(), true)
    assert.strictEqual(typeof store.getRecords, 'undefined', 'getRecords 已删')
    assert.strictEqual(typeof store.recordsForMoney, 'undefined', 'recordsForMoney 已删')
    assert.deepStrictEqual(store.getRecentRecords(), [], '空账本的 recent 是空列表')

    const customer = await store.saveCustomer({ name: '甲' })
    await store.addOpening({ customerId: customer.id, amount: 1000, remark: '上线前欠款' })
    assert.strictEqual(store.getCustomer(customer.id).account.receivable, 1000)
    assert.strictEqual(store.getTotals().receivable, 1000)
    assert.strictEqual(store.getTotals().count, 1)

    h.calls.forEach(function (item) {
      assert.strictEqual(item.apiVersion, 3, '支持多行库存和回执的客户端须声明版本 3')
    })
    // getLedger 的入参必须带 dayStart / recentLimit，否则今日三项永远算不出来
    const ledgerCall = h.calls.filter(function (item) { return item.action === 'getLedger' })[0]
    assert.ok(ledgerCall.payload.dayStart > 0, 'getLedger 必须带 dayStart')
    assert.strictEqual(ledgerCall.payload.dayStart, inventory.startOfDay(ledgerCall.payload.dayStart))
    assert.ok(ledgerCall.payload.recentLimit > 0, 'getLedger 必须带 recentLimit')
  }

  // -------------------------------------------------------------------------
  // 7) 记账之后**不再重拉整本**。
  //    2b-2b 删掉了 recordDelta / mergeRecordDelta / refillRecords，记账回传
  //    只有四张表 + 聚合投影。所以一笔记账 = 一次往返，一次都不能多。
  // -------------------------------------------------------------------------
  {
    const h = newHarness({ ids: idFactory('b') })
    await openShop(h)
    const store = loadStore(h)
    await store.ready()
    const customer = await store.saveCustomer({ name: '乙' })

    const getLedgerBefore = countCalls(h, 'getLedger')
    const listBefore = countCalls(h, 'listRecords')
    const versionBefore = store.dataVersion()
    const record = await store.addPayment({ customerId: customer.id, amount: 0 })
      .catch(function () { return null })
    // 上面这笔会被业务规则拒（没有欠款），换一笔合法的
    assert.strictEqual(record, null)
    await store.addOpening({ customerId: customer.id, amount: 500 })
    await store.addPayment({ customerId: customer.id, amount: 100 })

    assert.strictEqual(countCalls(h, 'getLedger'), getLedgerBefore,
      '记账之后不该再拉一次 getLedger —— 提交之后再发一次可能失败的请求，'
      + '就又回到「账记上了却报失败」')
    assert.strictEqual(countCalls(h, 'listRecords'), listBefore,
      '记账之后也不该顺手去翻流水')
    // 6) dataVersion：记账涨、纯读不涨
    assert.strictEqual(store.dataVersion(), versionBefore + 2,
      '每一笔记成的账让 dataVersion 涨 1（被拒的那笔不算）')
    const versionAfter = store.dataVersion()
    await store.listRecords({ limit: 5 })
    await store.ready()
    assert.strictEqual(store.dataVersion(), versionAfter, '纯读不许改 dataVersion')
    // 钱一律读服务端投影
    assert.strictEqual(store.getCustomer(customer.id).account.receivable, 400)
  }

  // -------------------------------------------------------------------------
  //  1 + 2) 分页累积不重不漏；正好整页倍数时空页的 cursor 不许把游标冲回开头。
  //
  //  语料条数刻意取 PAGE_SIZE 的整数倍：那时最后一页是 0 条 + hasMore:false，
  //  服务端回的 cursor 是 ''。客户端要是写成 `cursor: res.cursor` 而不是
  //  `res.cursor || 手上那个`，下一次触底就会从第一页重来（列表里出现重复）。
  // -------------------------------------------------------------------------
  {
    const h = newHarness({ ids: idFactory('p') })
    await openShop(h)
    const seeded = seedRecords(h, PAGE_SIZE * 2, { prefix: 'pg' })
    const store = loadStore(h)
    await store.ready()

    // 本节测的是分页机制本身，跟时间段筛选无关；seedRecords 的种子文档时间戳
    // 刻意打在很久以前（见上面 seedRecords 的注释：不能落进「今天」），落在
    // 7a 新加的默认「本月」窗口之外，所以挂载时直接把 windowKey 定成「全部」
    // ——onShow 首次加载就带着它走，不会像先 onShow() 再 applyWindow() 那样
    // 多打一轮「本月」空请求。
    const page = mountPage(loadPage(RECORDS_PATH), { windowKey: 'all', windowLabel: '全部' })
    await page.onShow()
    assert.strictEqual(page.data.list.length, PAGE_SIZE, '第一页正好一整页')
    assert.strictEqual(page.data.hasMore, true, '整页倍数时第一页 hasMore 必须为真')
    const cursorAfterFirst = page.data.cursor
    assert.ok(cursorAfterFirst, '第一页要给出游标')

    await page.onReachBottom()
    assert.strictEqual(page.data.list.length, PAGE_SIZE * 2)
    assert.strictEqual(page.data.hasMore, true, '第二页也是整页，hasMore 仍为真')
    const cursorAfterSecond = page.data.cursor
    assert.notStrictEqual(cursorAfterSecond, cursorAfterFirst)

    // 第三页是空页：cursor 回 ''，客户端必须**保住**手上那个游标
    await page.onReachBottom()
    assert.strictEqual(page.data.list.length, PAGE_SIZE * 2, '空页不该往列表里加东西')
    assert.strictEqual(page.data.hasMore, false)
    assert.strictEqual(page.data.cursor, cursorAfterSecond,
      '空页的 cursor 是 ——，直接赋值会把游标冲回开头，下一次触底就从第一页重来')

    // 不重不漏：逐条等于集合
    assert.deepStrictEqual(
      page.data.list.map(function (item) { return item.id }),
      serverRecords(h).map(function (item) { return item.id }),
      '翻完的列表必须逐条、逐顺序等于集合'
    )
    assert.strictEqual(
      new Set(page.data.list.map(function (item) { return item.id })).size,
      seeded.length,
      '不许有重复'
    )

    // 「全部 N」汇总数字条和内联欠款显示都被 7a 稿裁掉了（欠款是存量，不在
    // 本页重复；见 spec-7a §5.2），page.data 上已经没有 count / receivable
    // 这两个字段，删掉断言，不是找替代字段。

    // 到底了之后再触底：一次请求都不许发
    const before = countCalls(h, 'listRecords')
    await page.onReachBottom()
    assert.strictEqual(countCalls(h, 'listRecords'), before, '没有更多了就不该再发请求')
  }

  // -------------------------------------------------------------------------
  // 3) 切类型重置列表：不能把上一个筛选的结果留在列表里
  // -------------------------------------------------------------------------
  {
    const h = newHarness({ ids: idFactory('t') })
    await openShop(h)
    seedRecords(h, 30, { prefix: 'ty', types: ['out', 'in', 'convert'] })
    const store = loadStore(h)
    await store.ready()

    // 同上：种子文档落在默认「本月」窗口之外，挂载时直接定「全部」（切类型
    // 不动 windowKey，后面几次 setType 仍在「全部」档里）。
    const page = mountPage(loadPage(RECORDS_PATH), { windowKey: 'all', windowLabel: '全部' })
    await page.onShow()
    assert.strictEqual(page.data.list.length, PAGE_SIZE)

    await page.setType(tapType('in'))
    assert.strictEqual(page.data.type, 'in')
    assert.strictEqual(page.data.list.length, 10, '30 条里 10 条 in')
    page.data.list.forEach(function (item) {
      assert.strictEqual(item.type, 'in', '切类型之后列表里不许留别的类型')
    })
    assert.strictEqual(page.data.hasMore, false)

    await page.setType(tapType('all'))
    assert.strictEqual(page.data.list.length, PAGE_SIZE, '切回全部要从第一页重来，不是接着拼')
    assert.strictEqual(page.data.hasMore, true)
  }

  // -------------------------------------------------------------------------
  // 4) 在飞的旧响应必须丢弃。**没写 reqToken 保护时这条必挂。**
  //
  //    场景：进页面发出「全部」第一页 -> 还没回来，用户点了「销售」->
  //    「销售」先回来渲染上 -> 「全部」这才回来。没有 token 保护的话，
  //    「全部」那 20 条会被 concat 进「销售」的列表里。
  // -------------------------------------------------------------------------
  {
    const h = newHarness({ ids: idFactory('f') })
    await openShop(h)
    seedRecords(h, 30, { prefix: 'fl', types: ['out', 'in', 'convert'] })
    const store = loadStore(h)
    await store.ready()

    let releaseFirst = null
    const firstHeld = new Promise(function (resolve) { releaseFirst = resolve })
    let seen = 0
    h.gate = function (data) {
      if (data.action !== 'listRecords') return null
      seen += 1
      return seen === 1 ? firstHeld : null
    }

    // 挂载时直接定「全部」（而不是先 onShow() 再 applyWindow('all')）：
    // 后者会先撞一次「本月」空请求，被上面这道 gate 逮住当成「第一次」，
    // 把这条用例真正要测的「onShow 那次在飞请求」这个第一次让掉。
    const page = mountPage(loadPage(RECORDS_PATH), { windowKey: 'all', windowLabel: '全部' })
    const first = page.onShow()
    await tick(6)
    assert.strictEqual(page.data.list.length, 0, '第一页还按在路上')

    await page.setType(tapType('out'))
    assert.strictEqual(page.data.list.length, 10, '「销售」这一页先回来了')
    page.data.list.forEach(function (item) {
      assert.strictEqual(item.type, 'out')
    })

    releaseFirst()
    await first
    await tick(6)
    assert.strictEqual(page.data.list.length, 10,
      '在飞的旧响应必须整份丢弃：它拼进来就是 30 条里混着别的类型')
    page.data.list.forEach(function (item) {
      assert.strictEqual(item.type, 'out', '旧响应污染了新列表')
    })
    assert.strictEqual(page.data.type, 'out')
    h.gate = null
  }

  // -------------------------------------------------------------------------
  // 5) onReachBottom 连发只发一次。
  //    锁必须是**实例级**的：setData 是异步的，用 data.loading 当锁时第二次
  //    读到的还是旧值，同一页会被请求两遍、列表里出现重复。
  // -------------------------------------------------------------------------
  {
    const h = newHarness({ ids: idFactory('l') })
    await openShop(h)
    seedRecords(h, PAGE_SIZE * 3, { prefix: 'lk' })
    const store = loadStore(h)
    await store.ready()

    // 同上：种子文档落在默认「本月」窗口之外，挂载时直接定「全部」。
    const page = mountPage(loadPage(RECORDS_PATH), { windowKey: 'all', windowLabel: '全部' })
    await page.onShow()
    const before = countCalls(h, 'listRecords')

    // 连发三次，中间一次 await 都不给
    const burst = [page.onReachBottom(), page.onReachBottom(), page.onReachBottom()]
    await Promise.all(burst)
    assert.strictEqual(countCalls(h, 'listRecords'), before + 1,
      '触底连发只该发一次请求，实际 ' + (countCalls(h, 'listRecords') - before) + ' 次')
    assert.strictEqual(page.data.list.length, PAGE_SIZE * 2)
    assert.strictEqual(
      new Set(page.data.list.map(function (item) { return item.id })).size,
      PAGE_SIZE * 2,
      '连发之后列表里不许有重复'
    )
  }

  // -------------------------------------------------------------------------
  // 5b) 手动「加载更多」按钮（onLoadMore）。触底在真机上到底会不会触发没实测
  //     过，这个按钮是列表翻页的兜底出路，连点行为必须和触底同一套：
  //     只发一次请求、列表不重、游标不回退。锁在 loadPage 里，这里钉的是它
  //     对手动按钮同样成立。
  // -------------------------------------------------------------------------
  {
    const h = newHarness({ ids: idFactory('m') })
    await openShop(h)
    seedRecords(h, PAGE_SIZE * 3, { prefix: 'ml' })
    const store = loadStore(h)
    await store.ready()

    // 同上：种子文档落在默认「本月」窗口之外，挂载时直接定「全部」。
    const page = mountPage(loadPage(RECORDS_PATH), { windowKey: 'all', windowLabel: '全部' })
    await page.onShow()
    const before = countCalls(h, 'listRecords')

    // 连点三次「加载更多」，中间一次 await 都不给
    const burst = [page.onLoadMore(), page.onLoadMore(), page.onLoadMore()]
    await Promise.all(burst)
    assert.strictEqual(countCalls(h, 'listRecords'), before + 1,
      '手动加载连点三次只该发一次请求，实际 ' + (countCalls(h, 'listRecords') - before) + ' 次')
    assert.strictEqual(page.data.list.length, PAGE_SIZE * 2, '连点只翻一页')
    assert.strictEqual(
      new Set(page.data.list.map(function (item) { return item.id })).size,
      PAGE_SIZE * 2,
      '连点之后列表里不许有重复'
    )

    // 翻满第三整页，再一次点到空页：游标必须保住、不许再发请求
    await page.onLoadMore()
    assert.strictEqual(page.data.list.length, PAGE_SIZE * 3)
    assert.strictEqual(page.data.hasMore, true, '第三页也是整页，hasMore 仍为真')
    const cursorAfterThird = page.data.cursor
    await page.onLoadMore()
    assert.strictEqual(page.data.list.length, PAGE_SIZE * 3, '空页不该往列表里加东西')
    assert.strictEqual(page.data.hasMore, false)
    assert.strictEqual(page.data.cursor, cursorAfterThird,
      '空页回 cursor 空串，直接赋值会把游标冲回开头、从第一页重来')
    const beforeEnd = countCalls(h, 'listRecords')
    await page.onLoadMore()
    assert.strictEqual(countCalls(h, 'listRecords'), beforeEnd, '没有更多了就不该再发请求')
  }

  // -------------------------------------------------------------------------
  // 6) dataVersion 在页面这一层的语义：
  //    翻到第 3 页 -> 点进详情 -> 返回（onShow），列表**不该**被清回第 1 页；
  //    但改过账之后 onShow **必须**重来 —— 删掉的那条不能还留在列表里。
  // -------------------------------------------------------------------------
  {
    const h = newHarness({ ids: idFactory('v') })
    await openShop(h)
    seedRecords(h, PAGE_SIZE * 3 + 5, { prefix: 'dv' })
    const store = loadStore(h)
    await store.ready()

    // 同上：种子文档落在默认「本月」窗口之外，挂载时直接定「全部」（后面
    // 两次 onShow 走的都是同一个 page 实例，windowKey 保持「全部」不用重设）。
    const page = mountPage(loadPage(RECORDS_PATH), { windowKey: 'all', windowLabel: '全部' })
    await page.onShow()
    await page.onReachBottom()
    await page.onReachBottom()
    assert.strictEqual(page.data.list.length, PAGE_SIZE * 3)

    // 返回：没改过账，列表原样留着
    const before = countCalls(h, 'listRecords')
    await page.onShow()
    assert.strictEqual(page.data.list.length, PAGE_SIZE * 3,
      '没改过账就不该把用户翻到第 3 页的列表清回第 1 页')
    assert.strictEqual(countCalls(h, 'listRecords'), before, '也不该重新请求')

    // 记一笔账（另一条路径：直接走 store），再回来必须重来
    await store.saveCustomer({ name: '丙' })
    await page.onShow()
    assert.strictEqual(page.data.list.length, PAGE_SIZE,
      '改过账之后必须从第 1 页重来，否则删掉的那条会还留在列表里')
    assert.ok(countCalls(h, 'listRecords') > before)
  }

  // -------------------------------------------------------------------------
  // 9b) records local search (ardot searchbar 7:73): filter loaded list only.
  //     list stays the pagination source; visibleList is the display surface.
  // -------------------------------------------------------------------------
  {
    const h = newHarness({ ids: idFactory('sr') })
    await openShop(h)
    seedRecords(h, PAGE_SIZE * 2, { prefix: 'srch', types: ['out', 'in'] })
    const store = loadStore(h)
    await store.ready()

    const page = mountPage(loadPage(RECORDS_PATH), { windowKey: 'all', windowLabel: '全部' })
    await page.onShow()
    assert.strictEqual(page.data.list.length, PAGE_SIZE)
    assert.strictEqual(page.data.visibleList.length, PAGE_SIZE,
      'empty keyword => visibleList equals loaded list')
    assert.strictEqual(countCalls(h, 'listRecords'), 1)

    const before = countCalls(h, 'listRecords')
    page.onSearch({ detail: { value: 'srch-3' } })
    assert.strictEqual(countCalls(h, 'listRecords'), before,
      'local search must not call listRecords')
    assert.ok(page.data.visibleList.length >= 1, 'id keyword hits at least one')
    page.data.visibleList.forEach(function (item) {
      assert.ok(String(item.id).indexOf('srch-3') >= 0, 'hit row id contains keyword')
    })
    assert.strictEqual(page.data.list.length, PAGE_SIZE)

    page.onSearch({ detail: { value: 'zzz-no-match-zzz' } })
    assert.strictEqual(page.data.visibleList.length, 0, 'miss => visibleList empty')
    assert.strictEqual(page.data.list.length, PAGE_SIZE, 'source list intact')

    page.onSearch({ detail: { value: '' } })
    assert.strictEqual(page.data.visibleList.length, PAGE_SIZE, 'clear search restores display')

    page.onSearch({ detail: { value: 'srch-2' } })
    const hitBefore = page.data.visibleList.length
    await page.onReachBottom()
    assert.strictEqual(page.data.list.length, PAGE_SIZE * 2, 'pagination still appends to list')
    assert.ok(page.data.visibleList.length >= hitBefore,
      'after load-more, keyword refilter must not shrink hits')
  }

  // -------------------------------------------------------------------------
  // 10) 打开一张**不在任何已加载页里**的单。
  //     分页之后 store 缓存里必然没有它（recent 只有一页），所以 record-edit
  //     必须按 id 去服务端取。缓存里找就是随机报「流水不存在」。
  // -------------------------------------------------------------------------
  {
    const h = newHarness({ ids: idFactory('o') })
    await openShop(h)
    const seeded = seedRecords(h, 200, { prefix: 'far', customerId: 'far-cust' })
    const store = loadStore(h)
    await store.ready()

    const oldest = seeded[0]          // createdAt 最小，排在最后一页
    assert.ok(!store.getRecentRecords().some(function (item) {
      return item.id === oldest.id
    }), 'recent 只有一页，这条必须不在里面 —— 否则用例没有意义')

    const page = mountPage(loadPage(RECORD_EDIT_PATH))
    await page.loadRecord(oldest.id)
    assert.strictEqual(page.data.id, oldest.id, '不在缓存里的单也要打得开')
    assert.strictEqual(page.data.isOpening, true)
    assert.strictEqual(page.data.amountText, '1.00')

    // 取不到的 id：报错，不给一个空壳页面
    const missing = mountPage(loadPage(RECORD_EDIT_PATH))
    h.toasts.length = 0
    await missing.loadRecord('definitely-not-exist')
    assert.strictEqual(missing.data.id, '')
    assert.ok(h.toasts.length, '取不到要给用户一句话')
  }

  // -------------------------------------------------------------------------
  // 9) record-edit：**算不出当时欠款就不开单**。
  //    宁可打不出单，也不能在客户手上的单据上印一个错数。
  // -------------------------------------------------------------------------
  {
    const h = newHarness({ ids: idFactory('s') })
    await openShop(h)
    const store = loadStore(h)
    await store.ready()
    const customer = await store.saveCustomer({ name: '丁' })
    await store.saveProduct({ name: '米', costPrice: 3, salePrice: 5, stock: 100, alertQty: 1 })
    const productId = store.getProducts()[0].id
    await store.addOpening({ customerId: customer.id, amount: 60 })
    const order = await store.addSale({
      customerId: customer.id,
      customerName: '丁',
      payType: 'credit',
      items: [{ productId: productId, qty: 4, unitPrice: 5 }]
    })

    async function openDetail(id) {
      const instance = mountPage(loadPage(RECORD_EDIT_PATH))
      await instance.loadRecord(id)
      return instance
    }
    const page = await openDetail(order.id)

    // a) 服务端算得出来：正常开单，前欠 / 本次 / 合计都来自服务端那一个数
    await page.openSlip()
    assert.strictEqual(page.data.showSlip, true)
    assert.strictEqual(page.data.slip.receivableText, '80.00')
    assert.strictEqual(page.data.slip.prevDebtText, '60.00')
    assert.strictEqual(page.data.slip.thisDebtText, '20.00')

    // b) getSlip 失败：不开单
    const closed = await openDetail(order.id)
    h.failures.getSlip = { times: 99, message: '流水太多，暂时算不出当时欠款' }
    h.toasts.length = 0
    await closed.openSlip()
    assert.strictEqual(closed.data.showSlip, false, '算不出当时欠款就不许开单')
    assert.strictEqual(closed.data.slip, null)
    assert.ok(h.toasts.length, '不开单要给用户一句话')
    h.failures.getSlip = { times: 0 }

    // c) 回包里没有 receivable：同样不开单，**绝不能默认成 0** ——
    //    0.00 的前欠会被当成「这个客户不欠钱」印在单据上
    const holey = await openDetail(order.id)
    h.rewrite = function (data, result) {
      if (data.action !== 'getSlip') return result
      const copy = Object.assign({}, result)
      delete copy.receivable
      return copy
    }
    h.toasts.length = 0
    await holey.openSlip()
    assert.strictEqual(holey.data.showSlip, false, '回包缺 receivable 时不许开单')
    assert.ok(h.toasts.length)
    h.rewrite = null

    // d) store.getSlip 这一层也要直接抛，不给调用方一个 0
    await rejects(function () {
      h.rewrite = function (data, result) {
        if (data.action !== 'getSlip') return result
        return Object.assign({}, result, { receivable: null })
      }
      return store.getSlip(order.id)
    }, /算不出/)
    h.rewrite = null

    // e) 散客单：服务端显式回 0，这是**算出来的 0**，允许开单
    const cashOrder = await store.addSale({
      payType: 'cash',
      items: [{ productId: productId, qty: 1, unitPrice: 5 }]
    })
    const cashPage = await openDetail(cashOrder.id)
    await cashPage.openSlip()
    assert.strictEqual(cashPage.data.showSlip, true, '散客单的 0 是算出来的，允许开单')
    assert.strictEqual(cashPage.data.slip.receivableText, '0.00')
  }

  // -------------------------------------------------------------------------
  // 8) customer-detail：明细取不到时金额仍是服务端权威值（2b-1a 的 B1 回归）。
  //
  //    submitPay / submitOpening 记完账直接调 fillCustomer，**不经过
  //    store.ready() 的门**。金额三项必须当场就对。
  // -------------------------------------------------------------------------
  {
    const h = newHarness({ ids: idFactory('g') })
    await openShop(h)
    const store = loadStore(h)
    await store.ready()
    const customer = await store.saveCustomer({ name: '甲' })
    await store.saveProduct({ name: '普通货', costPrice: 2, salePrice: 5, stock: 200, alertQty: 5 })
    await store.addOpening({ customerId: customer.id, amount: 1000, remark: '上线前欠款' })
    const productId = store.getProducts()[0].id

    // 另一台设备：赊两笔各 400。客户端对它完全不感知。
    for (let i = 0; i < 2; i += 1) {
      await serverCall(h, 'addSale', {
        customerId: customer.id,
        customerName: '甲',
        payType: 'credit',
        items: [{ productId: productId, qty: 80, unitPrice: 5 }]
      })
    }
    await store.addPayment({ customerId: customer.id, amount: 100 })

    // 服务端权威值：期初 1000 + 赊 800 − 收 100
    const account = store.getCustomer(customer.id).account
    assert.strictEqual(account.receivable, 1700)
    assert.strictEqual(account.count, 2)
    assert.strictEqual(account.amount, 800)

    // 明细取不到（网络抖动）：金额三项照样是权威值，明细明确标成不可用
    h.failures.listRecords = { times: 99, message: '网络抖动' }
    const page = mountPage(loadPage(CUSTOMER_DETAIL_PATH), { id: customer.id })
    const pending = page.fillCustomer(customer.id)
    // fillCustomer 是同步的：金额当场就对，**不等明细**（下面才 await）
    assert.strictEqual(page.data.receivable, 1700, '客户页的欠款必须等于服务端权威值')
    assert.strictEqual(page.data.receivableText, '1700.00')
    assert.strictEqual(page.data.saleCount, 2)
    assert.strictEqual(page.data.saleAmountText, '800.00')
    assert.strictEqual(page.data.hasDebt, true)
    await pending
    assert.strictEqual(page.data.ledgerUnavailable, true,
      '明细拿不到就必须标成不可用，不能装成「还没有往来记录」')
    assert.deepStrictEqual(page.data.ledger, [])
    assert.strictEqual(page.data.receivable, 1700, '明细失败不许把金额也带崩')

    // 恢复网络：重试按钮把明细拉回来，金额一点不动
    h.failures.listRecords = { times: 0 }
    await page.retryLedger()
    assert.strictEqual(page.data.ledgerUnavailable, false)
    assert.strictEqual(page.data.receivable, 1700)

    // 口径：明细必须逐条等于 summarizeCustomerAccount(...).ledger
    const expected = inventory.summarizeCustomerAccount(serverRecords(h), customer.id).ledger
    assert.strictEqual(page.data.ledger.length, expected.length)
    assert.deepStrictEqual(
      page.data.ledger.map(function (item) { return item.id }),
      expected.map(function (item) { return item.id }),
      'customer-detail 的往来明细必须和 summarizeCustomerAccount 口径一致'
    )
  }

  // -------------------------------------------------------------------------
  // 8b) customer-detail 的明细也会触底加载：条数超过一页时翻得下去
  // -------------------------------------------------------------------------
  {
    const h = newHarness({ ids: idFactory('cl') })
    await openShop(h)
    const seeded = seedRecords(h, 45, { prefix: 'cust', customerId: 'cust-1' })
    const store = loadStore(h)
    await store.ready()

    const page = mountPage(loadPage(CUSTOMER_DETAIL_PATH), { id: 'cust-1' })
    await page.fillCustomer('cust-1')
    assert.strictEqual(page.data.ledger.length, 20, '明细第一页 20 条')
    assert.strictEqual(page.data.ledgerHasMore, true)
    await page.onReachBottom()
    await page.onReachBottom()
    assert.strictEqual(page.data.ledger.length, 45, '触底翻得完')
    assert.strictEqual(page.data.ledgerHasMore, false)
    assert.strictEqual(
      new Set(page.data.ledger.map(function (item) { return item.id })).size, 45,
      '明细也不许有重复'
    )
    assert.deepStrictEqual(
      page.data.ledger.map(function (item) { return item.id }),
      seeded.slice().reverse().map(function (item) { return item.id }),
      '明细按 sortKey 倒序'
    )
  }

  // -------------------------------------------------------------------------
  // 8c) customer-detail 的手动「加载更多」（onLoadMoreLedger）：连点走和触底
  //     同一套锁，不重复加载；翻到部分页之后游标不回退、不再发请求。
  // -------------------------------------------------------------------------
  {
    const h = newHarness({ ids: idFactory('cm') })
    await openShop(h)
    seedRecords(h, 45, { prefix: 'cmr', customerId: 'cm-1' })
    const store = loadStore(h)
    await store.ready()

    const page = mountPage(loadPage(CUSTOMER_DETAIL_PATH), { id: 'cm-1' })
    await page.fillCustomer('cm-1')
    assert.strictEqual(page.data.ledger.length, 20, '明细第一页 20 条')
    const before = countCalls(h, 'listRecords')

    // 连点两次，中间一次 await 都不给
    const burst = [page.onLoadMoreLedger(), page.onLoadMoreLedger()]
    await Promise.all(burst)
    assert.strictEqual(countCalls(h, 'listRecords'), before + 1,
      '手动加载连点只该发一次请求，实际 ' + (countCalls(h, 'listRecords') - before) + ' 次')
    assert.strictEqual(page.data.ledger.length, 40, '连点只翻一页')
    assert.strictEqual(
      new Set(page.data.ledger.map(function (item) { return item.id })).size, 40,
      '连点之后明细里不许有重复'
    )

    // 第三页只剩 5 条：翻完 hasMore 落 false，游标停在最后一个 sortKey 上不回退
    await page.onLoadMoreLedger()
    assert.strictEqual(page.data.ledger.length, 45, '翻完全部')
    assert.strictEqual(page.data.ledgerHasMore, false)
    assert.ok(page.data.ledgerCursor, '部分页的服务端游标非空，客户端要原样保住')
    const beforeEnd = countCalls(h, 'listRecords')
    await page.onLoadMoreLedger()
    assert.strictEqual(countCalls(h, 'listRecords'), beforeEnd, '没有更多了就不该再发请求')
  }

  // -------------------------------------------------------------------------
  // 1a) settleResponse 绝不抛：落盘失败
  //     账已经记上了，报「记账失败」店员会再点一次，账就记两遍。
  // -------------------------------------------------------------------------
  {
    const h = newHarness({ ids: idFactory('e') })
    await openShop(h)
    const store = loadStore(h)
    await store.ready()
    const customer = await store.saveCustomer({ name: '丙' })
    await store.addOpening({ customerId: customer.id, amount: 300 })

    h.rewrite = function (data, result) {
      if (data.action === 'addPayment') h.storageThrows = true
      return result
    }
    const record = await store.addPayment({ customerId: customer.id, amount: 50 })
    assert.ok(record && record.id, '落盘失败不能把已经记成的账变成记账失败')
    h.storageThrows = false
    h.rewrite = null
    assert.strictEqual(takeWarns(/落盘失败/).length, 1, '落盘失败要留一行 warn')
    assert.strictEqual(store.isReady(), true, '落盘只是缓存，失败不该作废 ready')
    assert.strictEqual(store.getCustomer(customer.id).account.receivable, 250)
  }

  // -------------------------------------------------------------------------
  // 1b) settleResponse 绝不抛：回写本身抛异常（畸形账本）
  //     这条是给变异测试用的 —— 删掉 settleResponse 的 try/catch 它必挂。
  // -------------------------------------------------------------------------
  {
    const h = newHarness({ ids: idFactory('m') })
    await openShop(h)
    const store = loadStore(h)
    await store.ready()
    const customer = await store.saveCustomer({ name: '丁' })
    await store.addOpening({ customerId: customer.id, amount: 400 })

    h.rewrite = function (data, result) {
      if (!result || !result.ledger) return result
      // products 不是数组：apply.listsOf 里的 .map 会直接抛 TypeError
      return Object.assign({}, result, {
        ledger: Object.assign({}, result.ledger, { products: 7 })
      })
    }
    h.failures.getLedger = { times: 99, message: '网络抖动' }

    const record = await store.addPayment({ customerId: customer.id, amount: 40 })
    assert.ok(record && record.id, '回写抛异常也不能把已经记成的账变成记账失败')
    assert.strictEqual(takeWarns(/回写本地缓存失败/).length, 1, '回写异常要被 settleResponse 吞成 warn')
    assert.strictEqual(store.isReady(), false, '回写失败要作废 ready，下次 onShow 自愈')
    // 账真的记上了（期初 1 条 + 收款 1 条；saveCustomer 不产生流水）
    assert.strictEqual(serverRecords(h).length, 2)
    h.rewrite = null
  }

  // -------------------------------------------------------------------------
  // 5') ready() 的语义：2b-2b 起它蕴含的是「四张表 + 聚合投影到手」，
  //     不再是「流水完整」（客户端根本没有流水全集了）。
  //     回包里连 ledger 都没有 -> 不猜，ready() 必须失败，否则页面的 onShow
  //     门就白设了：进了门却拿到一份空账本，欠款显示成 0。
  // -------------------------------------------------------------------------
  {
    const h = newHarness({ ids: idFactory('d') })
    await openShop(h)
    const store = loadStore(h)
    h.rewrite = function (data, result) {
      if (data.action !== 'getLedger') return result
      const copy = Object.assign({}, result)
      delete copy.ledger
      return copy
    }
    assert.strictEqual(await store.ready(), false, '账本没取到时 ready() 必须是 false')
    assert.strictEqual(store.isReady(), false)
    await rejects(function () { return store.ensureReady() }, /账本没取到/)
    assert.ok(h.toasts.length, 'ready() 失败要给用户一句话')
    h.rewrite = null
  }

  // -------------------------------------------------------------------------
  // 5'') readyOrFailure()：把 ready() 那个 false 分成两类（G322）。
  //
  //      页面只拿得到 false 时，屏上只能一律写「检查网络后重试」—— 对
  //      「没选店」「被移出店铺」那一类**是错的诊断**，而且还摆一枚点了不会好的
  //      重试按钮。三条各自真跑：MemoryDb + 真的 ledger-core.dispatch，
  //      没有一条是靠替身摆出来的。
  // -------------------------------------------------------------------------
  {
    // (a) 网络 / 服务端那一类 —— 可重试，文案取稿 state/error 3:759 的 title 与 sub
    const h = newHarness({ ids: idFactory('ra') })
    await openShop(h)
    const store = loadStore(h)
    h.rewrite = function (data, result) {
      if (data.action !== 'getLedger') return result
      const copy = Object.assign({}, result)
      delete copy.ledger
      return copy
    }
    const netFail = await store.readyOrFailure()
    assert.ok(netFail, '账本没取到时 readyOrFailure() 必须给出失败描述，不能是 null')
    assert.strictEqual(netFail.retryable, true,
      '网络 / 服务端那一类点重试是有用的，必须给重试按钮')
    assert.strictEqual(netFail.title, '加载失败', '稿 state/error 3:759 的 title 逐字')
    assert.strictEqual(netFail.text, '网络异常，请检查网络后重试',
      '稿 state/error 3:759 的 sub 逐字。**不要换成 forStaff(error)** ——'
      + '那句是「请退出这个页面重新进来试一次」，和屏上这枚重试按钮打架')
    assert.ok(h.toasts.length, 'readyOrFailure() 也要像 ready() 那样报一次')

    // **屏上给了「重试」，再点一次就必须真的再去要一次账本。**
    // 从前不是这样：失败的那个 promise 会留在 readyState 上，后面每一次
    // ensureReady 都改去 await 它，一个请求都不发 —— 一次失败把这家店锁到进程结束，
    // 而 sale-return / customer-detail 屏上那枚重试按钮点几次都只是复读同一个错误。
    const before = countCalls(h, 'getLedger')
    await store.readyOrFailure()
    assert.ok(countCalls(h, 'getLedger') > before,
      '重试必须真的重发一次 getLedger —— 不发的话那枚「重试」按钮是个摆设')

    // 恢复之后必须回 null：一切正常时页面不能留着一张错误卡
    h.rewrite = null
    assert.strictEqual(await store.readyOrFailure(), null,
      '就绪时必须回 null —— 回一个真值的话每一页都会常驻错误卡')
    assert.strictEqual(await store.ready(), true,
      'ready() 还是那个 ready()：20 多处 `if (!(await store.ready())) return` 不许被改坏')
  }
  {
    // (b) 没选店 —— 不可重试。这一类从 getStatus().canBookkeep 那道门回来。
    const h = newHarness({ ids: idFactory('rb') })
    const store = loadStore(h)
    assert.strictEqual(store.getStatus().canBookkeep, false, '前置条件：没选店')
    const failure = await store.readyOrFailure()
    assert.ok(failure, '没选店时 readyOrFailure() 不能回 null')
    assert.strictEqual(failure.retryable, false,
      '没选店点几次重试都不会好 —— 给了按钮就是骗人')
    assert.strictEqual(failure.title, '还没有选店',
      '标题与看板阻断卡同源（utils/messages.js 的 BLOCKING，稿 4:1110）')
    assert.strictEqual(failure.text, messages.forStaff(store.getStatus().message).text,
      '正文逐字等于话术层那一句，仓库里不许存第二份文案')
    assert.notStrictEqual(failure.text.indexOf('创建一家店'), -1,
      '而且那一句真的在说该怎么办，不是「检查网络」')
  }
  {
    // (c) 被移出店铺 —— 不可重试，**而且它不从 canBookkeep 那道门回来**。
    //     老板把我移出去之后，本机的 inv_shop_id 还在，状态门一无所知；
    //     真正拦住我的是 getLedger 自己的 requireMember
    //     （cloudfunctions/ledger/ledger-core.js:956）。
    //     这条是 G322 的头号场景，也正是「只看 canBookkeep」会漏掉的那一条。
    const h = newHarness({ ids: idFactory('rc') })
    await openShop(h)
    h.openid = 'kicked-out-openid'
    const store = loadStore(h)
    assert.strictEqual(store.getStatus().canBookkeep, true,
      '前置条件：被移出之后本机状态门看不出任何异常')
    const failure = await store.readyOrFailure()
    assert.ok(failure, '被移出店铺时 readyOrFailure() 不能回 null')
    assert.strictEqual(failure.retryable, false,
      '被移出店铺点几次重试都不会好 —— 只看 canBookkeep 的实现会在这里判成可重试')
    assert.strictEqual(failure.text, messages.forStaff('不是该店成员').text,
      '正文走话术层，不是服务端那五个字')
    assert.notStrictEqual(failure.text.indexOf('店主'), -1,
      '而且要说清找谁：光说「不是该店成员」店员不知道下一步做什么')
  }

  // -------------------------------------------------------------------------
  // 首页：今日三项来自服务端投影；算不出来显示「—」而不是 0；
  //       记过账之后 refreshIfStale 会重取，而且**失败也不抛**。
  // -------------------------------------------------------------------------
  {
    const h = newHarness({ ids: idFactory('i') })
    await openShop(h)
    const store = loadStore(h)
    await store.ready()
    await store.saveProduct({ name: '米', costPrice: 3, salePrice: 5, stock: 100, alertQty: 1 })
    const productId = store.getProducts()[0].id
    await store.addSale({
      payType: 'cash', items: [{ productId: productId, qty: 4, unitPrice: 5 }]
    })

    const page = mountPage(loadPage(INDEX_PATH))
    const getLedgerBefore = countCalls(h, 'getLedger')
    await page.onShow()
    assert.ok(countCalls(h, 'getLedger') > getLedgerBefore,
      '记过账之后首页 onShow 必须重取今日三项（dataVersion 脏标记）')
    assert.strictEqual(page.data.todayAvailable, true)
    assert.strictEqual(page.data.todaySalesAmount, '20.00')
    assert.strictEqual(page.data.todayProfit, '8.00')
    assert.strictEqual(page.data.recent.length, 1)

    // 没改过账就不该再重取
    const stable = countCalls(h, 'getLedger')
    await page.onShow()
    assert.strictEqual(countCalls(h, 'getLedger'), stable, '没改过账不该反复重取')

    // 服务端算不出今日（dayStart 被判非法）：显示「—」，**不是 0**
    h.rewrite = function (data, result) {
      if (data.action !== 'getLedger' || !result.ledger) return result
      return Object.assign({}, result, {
        ledger: Object.assign({}, result.ledger, { today: null, todayComplete: false })
      })
    }
    await store.saveCustomer({ name: '戊' })   // 标脏，逼一次重取
    await page.onShow()
    assert.strictEqual(page.data.todayAvailable, false)
    assert.strictEqual(page.data.todaySalesAmount, '—', '算不出来要显示「—」，0 是会被当真的错数')
    assert.strictEqual(page.data.todayProfit, '—')
    h.rewrite = null

    // refreshIfStale 失败也不抛：显示旧数据好过白屏
    await store.saveCustomer({ name: '己' })
    h.failures.getLedger = { times: 99, message: '网络抖动' }
    assert.strictEqual(await store.refreshIfStale(), false, 'refreshIfStale 失败要返回 false，不抛')
    assert.strictEqual(takeWarns(/刷新今日看板失败/).length, 1)
    h.failures.getLedger = { times: 0 }
  }

  // -------------------------------------------------------------------------
  // 11) 内存模式一整节。
  //
  //     这一节是 2b-2b 新增的：内存模式那段代码（memoryRecordStore /
  //     memoryCall）原来只有 npm run test:ui 走得到，而它要开发者工具才能跑 ——
  //     等于没有测试。现在用 node 驱动**真实的 utils/store.js**，
  //     分页 / getRecord / getSlip / 今日三项全部走一遍。
  // -------------------------------------------------------------------------
  {
    const h = newHarness({ ids: idFactory('mem') })
    h.storage['inv_test_memory_ledger'] = true
    const store = loadStore(h)

    assert.strictEqual(store.getStatus().mode, 'memory')
    assert.strictEqual(await store.ready(), true)
    // 内存模式一次云调用都不该发
    assert.strictEqual(h.calls.length, 0, '内存模式不许调云函数')

    await store.loadSeed()
    const seedCount = store.getTotals().count
    assert.ok(seedCount > 0, '种子账本要有流水')

    // a) 分页翻完 == 全量，且不重不漏。
    //    memoryRecordStore.page 走的是 apply.pageRecords —— 和云上的集合查询、
    //    未迁移老账本的切片是同一份定义。
    const paged = []
    let cursor = ''
    for (let i = 0; i < 100; i++) {
      const res = await store.listRecords({ cursor: cursor, limit: 3 })
      res.records.forEach(function (item) { paged.push(item) })
      if (!res.hasMore) break
      cursor = res.cursor || cursor
    }
    assert.strictEqual(paged.length, seedCount, '内存模式分页要翻得完')
    assert.strictEqual(new Set(paged.map(function (item) { return item.id })).size, seedCount)
    for (let i = 1; i < paged.length; i++) {
      assert.ok(
        apply.makeSortKey(paged[i - 1].createdAt, paged[i - 1].id)
          > apply.makeSortKey(paged[i].createdAt, paged[i].id),
        '内存模式的分页也必须按 sortKey 严格倒序'
      )
    }

    // b) 按类型筛：口径和 filterRecords 一致
    const outPaged = []
    let outCursor = ''
    for (let i = 0; i < 100; i++) {
      const res = await store.listRecords({ type: 'out', cursor: outCursor, limit: 3 })
      res.records.forEach(function (item) { outPaged.push(item) })
      if (!res.hasMore) break
      outCursor = res.cursor || outCursor
    }
    assert.deepStrictEqual(
      outPaged.map(function (item) { return item.id }).sort(),
      inventory.filterRecords(paged, 'out').map(function (item) { return item.id }).sort()
    )
    // 同时按类型和客户筛：云上是一条无索引查询，内存模式也必须拒绝，
    // 别让它变成「开发者工具里好好的，一上线就超时」
    await rejects(function () {
      return store.listRecords({ type: 'out', customerId: 'x' })
    }, /不支持同时按类型和客户筛选/)

    // b2) 时间段 [from, to)（2b-4）：内存模式和云上同一份定义（apply.filterWindow /
    //     apply.pageRecords），非法入参也报同一条错。
    const memTimes = paged.map(function (item) { return item.createdAt })
    const memMin = Math.min.apply(null, memTimes)
    const memMax = Math.max.apply(null, memTimes)
    assert.ok(memMin < memMax, '种子账本的流水要跨多个时刻，否则窗口用例是空对空')
    const memMid = Math.floor((memMin + memMax) / 2) + 1
    const memWindows = [
      { from: memMin }, { to: memMax + 1 }, { from: memMin, to: memMid },
      { from: memMid, to: memMax + 1 }, { from: memMax + 1000, to: memMax + 2000 }
    ]
    for (let wi = 0; wi < memWindows.length; wi++) {
      const win = memWindows[wi]
      const wanted = apply.filterWindow(paged, win)
        .map(function (item) { return item.id }).sort()
      const gotIds = []
      let winCursor = ''
      for (let i = 0; i < 100; i++) {
        const res = await store.listRecords(Object.assign({}, win, { cursor: winCursor, limit: 3 }))
        res.records.forEach(function (item) { gotIds.push(item.id) })
        if (!res.hasMore) break
        winCursor = res.cursor || winCursor
      }
      assert.deepStrictEqual(gotIds.sort(), wanted,
        '内存模式的时间段筛选口径不符 window=' + JSON.stringify(win))

      // g) getRecordSummary：内存模式一次折完，complete 恒真，口径同 summarizeWindow
      const sum = await store.getRecordSummary(win)
      assert.strictEqual(sum.complete, true, '内存模式没有上界可撞')
      assert.deepStrictEqual(sum.totals,
        inventory.summarizeWindow(apply.filterWindow(paged, win)),
        '内存模式的窗口汇总口径不符 window=' + JSON.stringify(win))
      // 欠款是存量，窗口汇总里没有它
      assert.deepStrictEqual(Object.keys(sum.totals).sort(),
        ['count', 'profit', 'purchaseAmount', 'salesAmount'])
    }
    // 无界汇总要报错：全店累计读 getTotals()，不许扫一遍流水去重算
    await rejects(function () {
      return store.getRecordSummary({})
    }, /汇总必须给时间段/)
    // 非法时间段响亮失败，两条路径同一条错
    await rejects(function () {
      return store.listRecords({ from: 2000, to: 1000 })
    }, /时间段不合法/)
    await rejects(function () {
      return store.getRecordSummary({ from: -1 })
    }, /时间段不合法/)
    // 摘要条不跟类型 chip 走：内存模式也拒绝，别让它变成「开发者工具里好好的」
    await rejects(function () {
      return store.getRecordSummary({ from: 1, to: 9999999999999, type: 'in' })
    }, /窗口汇总不支持按类型筛选/)
    await rejects(function () {
      return store.getRecordSummary({ from: 1, to: 9999999999999, customerId: 'x' })
    }, /窗口汇总不支持按客户筛选/)
    // 盖住全部的窗口：流量三项必须等于服务端 totals 投影（内存模式的 totals 同样
    // 是增量累加器维护的），这一条把「现折」和「累加器」两条路钉在一起
    const memAll = await store.getRecordSummary({ from: 1, to: 9999999999999 })
    assert.strictEqual(memAll.totals.salesAmount, store.getTotals().salesAmount)
    assert.strictEqual(memAll.totals.purchaseAmount, store.getTotals().purchaseAmount)
    assert.strictEqual(memAll.totals.profit, store.getTotals().profit)
    assert.strictEqual(memAll.totals.count, store.getTotals().count)

    // c) getRecord：取得到、取不到就报错
    const target = paged[paged.length - 1]
    assert.deepStrictEqual(await store.fetchRecord(target.id), target)
    await rejects(function () { return store.fetchRecord('nope') }, /流水不存在/)

    // d) getSlip：内存模式**故意**用 receivableAt 全量现算，
    //    它是云上「当前欠款 − 后缀」那条等价性的另一端
    const creditSale = paged.find(function (item) {
      return item.type === 'out' && item.customerId && item.payType === 'credit'
    })
    if (creditSale) {
      const slip = await store.getSlip(creditSale.id)
      assert.strictEqual(slip.record.id, creditSale.id)
      assert.strictEqual(
        slip.receivable,
        inventory.receivableAt(paged, creditSale.customerId, creditSale.createdAt),
        '内存模式的 getSlip 必须等于 receivableAt'
      )
    }
    const cashSale = paged.find(function (item) {
      return item.type === 'out' && !item.customerId
    })
    if (cashSale) {
      assert.strictEqual((await store.getSlip(cashSale.id)).receivable, 0, '散客单没有欠款线')
    }

    // e) recent / today：由 memoryLedgerView 现算，形状和云上一致
    assert.ok(store.getRecentRecords().length > 0)
    assert.deepStrictEqual(
      store.getRecentRecords().map(function (item) { return item.id }),
      paged.slice(0, store.getRecentRecords().length).map(function (item) { return item.id }),
      'recent 就是分页的第一页'
    )
    const dash = store.dashboard()
    assert.strictEqual(dash.todayAvailable, true, '内存模式今天算得出来')
    assert.deepStrictEqual(
      {
        salesAmount: dash.todaySalesAmount,
        receivedAmount: dash.todayReceivedAmount,
        unreceivedAmount: dash.todayUnreceivedAmount,
        profit: dash.todayProfit,
        inAmount: dash.todayInAmount,
        inCount: dash.todayInCount
      },
      inventory.todayTotals(paged, inventory.startOfDay(Date.now())),
      '内存模式的今日五数必须等于 todayTotals 对全量的折叠'
    )
    assert.strictEqual(dash.totalReceivable, store.getTotals().receivable)

    // f) 记账之后：dataVersion 涨，重新 ready() 之后 recent / totals 跟着变
    const before = store.dataVersion()
    const memProduct = store.getProducts()[0]
    await store.addAdjust({
      productId: memProduct.id, direction: 'in', reason: 'surplus', qty: 1
    })
    assert.strictEqual(store.dataVersion(), before + 1)
    await store.ready()
    assert.strictEqual(store.getTotals().count, seedCount + 1)
    assert.strictEqual(store.getRecentRecords()[0].type, 'adjust_in',
      '刚记的那条要排在 recent 最前面')

    // g) 流水页在内存模式下也走同一条分页路径
    const page = mountPage(loadPage(RECORDS_PATH))
    await page.onShow()
    assert.ok(page.data.list.length > 0)
    // 「全部 N」汇总条被 7a 稿裁掉了，page.data 上已经没有 count 字段；
    // 两个不同的确认动作同时抵达内存账，也要串行完成库存、进价、流水和回执。
    const plain = store.getProducts().find(function (item) { return !inventory.productHasSpecs(item) })
    const concurrentReceipts = await Promise.all([2, 3].map(function (qty) {
      return store.addPurchase({ productId: plain.id, qty: qty, unitPrice: qty + 5 })
    }))
    assert.ok(concurrentReceipts[0].createdAt < concurrentReceipts[1].createdAt)
    assert.strictEqual(store.getProduct(plain.id).stock, plain.stock + 5)
    assert.strictEqual(store.getProduct(plain.id).costPrice, 8)
  }

  // -------------------------------------------------------------------------
  // 12) 换账套之后，上一本账的 recent / today 必须当场清掉
  //
  // recent / today 只在 getLedger 时更新，而记账后的 refreshIfStale 是**不抛**的。
  // 清空数据那一次恰好网络抖动，首页就会一边显示已归零的欠款（来自记账回包的
  // totals，是对的），一边显示清空前的今日销售和最近流水 —— 钱对、旁边那几个数
  // 是上一本账的，比空着更误导。
  // -------------------------------------------------------------------------
  {
    const h = newHarness()
    const store = loadStore(h)
    await openShop(h, '换账套店')
    await store.saveProduct({ name: '货', costPrice: 3, salePrice: 5, stock: 10, alertQty: 1 })
    const product = store.getProducts()[0]
    await store.addSale({
      payType: 'cash',
      items: [{ productId: product.id, qty: 2, unitPrice: 5 }]
    })
    // 记账回传里没有 recent / today（事务提交后零 IO），ready() 又会短路，
    // 所以要显式让它按脏标记重取一次 —— 这正是首页 onShow 走的那条路。
    await store.refreshIfStale()
    assert.ok(store.dashboard().todayAvailable, '前提：清空之前今日三项算得出来')
    assert.ok(store.getRecentRecords().length > 0, '前提：清空之前 recent 非空')
    const beforeSales = store.dashboard().todaySalesAmount
    assert.ok(beforeSales > 0)

    // clearAll 换账套，紧接着的 refreshIfStale 撞上网络抖动
    h.failures.getLedger = { times: 99, message: '网络抖动' }
    await store.clearAll()
    await store.refreshIfStale()
    h.failures.getLedger = { times: 0 }

    assert.deepStrictEqual(store.getRecentRecords(), [],
      '换账套后 recent 必须清空，不能留着上一本账的流水')
    const dash = store.dashboard()
    assert.strictEqual(dash.todayAvailable, false,
      '换账套后今日三项要显示「—」，不能显示上一本账的数')
    assert.strictEqual(dash.totalReceivable, 0, '欠款来自记账回包的 totals，本来就是对的')

    // 网络恢复后自愈：refreshIfStale 失败时没有更新 fetchedSeq，所以下一次
    // onShow 还会重试（这是首页走的那条路，不是 ready() —— ready() 会短路）。
    const healed = await store.refreshIfStale()
    assert.strictEqual(healed, true, '网络恢复后下一次 onShow 必须能自愈')
    const after = store.dashboard()
    assert.strictEqual(after.todayAvailable, true, '恢复后今日三项要能算出来')
    assert.strictEqual(after.todaySalesAmount, 0, '新账套里今天还没卖过东西')
    assert.deepStrictEqual(store.getRecentRecords(), [], '新账套里也确实没有流水')
  }

  // -------------------------------------------------------------------------
  // 13) 聚合漂移哨兵（aggregatesStale）和 latestClear 的客户端落点
  //
  //     attachRecent 的哨兵此前只落在云函数日志里，没人盯等于没有；latestClear
  //     是「恢复清空前数据」弹窗的依据。两条都要从 getLedger 回包落进 store
  //     缓存、被页面读得到，才算有消费者（阶段 4 的 B3 / B1）。
  //     recordCount 缺失回 null 的退化分支钉在 tests/ledger.test.js（latestClear）。
  // -------------------------------------------------------------------------
  {
    // a) 云模式：服务端报 aggregatesStale，store 要收下、首页/流水页要亮提示条；
    //    下一次干净的 getLedger 把它压回去
    const h = newHarness({ ids: idFactory('s13') })
    let drift = true
    h.rewrite = function (data, result) {
      if (data.action !== 'getLedger' || !result || !result.ledger) return result
      return Object.assign({}, result, {
        ledger: Object.assign({}, result.ledger, { aggregatesStale: drift })
      })
    }
    const store = loadStore(h)
    await openShop(h, '哨兵店')
    assert.strictEqual(store.getAggregatesStale(), false, '没拉过账本时哨兵是关的')
    // saveProduct 内部会走 ensureReady -> fetchLedger，那是第一次拉账本，
    // rewrite 从这一次起就把漂移塞进回包
    await store.saveProduct({ name: '货', costPrice: 3, salePrice: 5, stock: 10, alertQty: 1 })
    const product = store.getProducts()[0]
    await store.ready()
    assert.strictEqual(store.getAggregatesStale(), true, 'getLedger 报漂移，store 要收下')

    const home = mountPage(loadPage(INDEX_PATH))
    await home.onShow()
    assert.strictEqual(home.data.aggregatesStale, true, '首页要亮「账目正在核对中」提示条')
    const recordsPage = mountPage(loadPage(RECORDS_PATH))
    recordsPage.onLoad({})
    await recordsPage.onShow()
    assert.strictEqual(recordsPage.data.aggregatesStale, true, '流水页也要亮（汇总四项都来自 totals 投影）')

    drift = false
    await store.addSale({ payType: 'cash', items: [{ productId: product.id, qty: 1, unitPrice: 5 }] })
    const fetched = await store.refreshIfStale()
    assert.ok(fetched, '前提：记过账之后 refreshIfStale 真的重取了')
    assert.strictEqual(store.getAggregatesStale(), false, '下一次干净的 getLedger 要把哨兵压回去')
    await home.onShow()
    assert.strictEqual(home.data.aggregatesStale, false, '提示条要跟着消失')

    // b) 云模式：clearAll 之后 latestClear 带日期和条数（弹窗文案的依据）
    await store.clearAll()
    const latest = store.getLatestClear()
    assert.ok(latest && latest.savedAt > 0, 'latestClear 带快照时间')
    assert.strictEqual(latest.recordCount, 1, '清空前那本账有 1 条销售，条数要报得出')

    // c) 内存模式：memoryPublicLists 和云上的 publicListsOf 同源（latestClearView
    //    一份定义），清空/恢复之后弹窗照样拿得到
    const hm = newHarness({ ids: idFactory('s13m') })
    hm.storage['inv_test_memory_ledger'] = true
    const memStore = loadStore(hm)
    await memStore.ready()
    await memStore.loadSeed()
    const memCount = memStore.getTotals().count
    await memStore.clearAll()
    const memLatest = memStore.getLatestClear()
    assert.ok(memLatest && memLatest.savedAt > 0, '内存模式清空之后也有 latestClear')
    assert.strictEqual(memLatest.recordCount, memCount,
      '条数 = 清空前那本账的流水数（aggregate.count）')
    await memStore.restoreCleared()
    assert.strictEqual(memStore.getLatestClear().recordCount, memCount,
      '恢复之后 latestClear 还在（元数据不动）')
  }

  // -------------------------------------------------------------------------
  // 13b) 首页阻断位走话术层：ensureReady 抛技术原文时，blockedMessage 必须是
  //      utils/messages.js 的店员话术，不是把「流水升级」这种词端给店员。
  //      抛出去的 error 本身没被改（mapCloudError 原样放行），换的只是显示那层。
  // -------------------------------------------------------------------------
  {
    const h = newHarness({ ids: idFactory('m13') })
    await openShop(h, '话术店')
    h.failures.getLedger = { times: 99, message: '本店账本还没完成流水升级，暂时不能记账' }
    const store = loadStore(h)
    assert.strictEqual(await store.ready(), false, '前提：getLedger 失败，ready() 是 false')
    const page = mountPage(loadPage(INDEX_PATH))
    await page.onShow()
    assert.strictEqual(page.data.blocked, true, '首页要落到阻断位')
    assert.ok(
      page.data.blockedMessage.indexOf('流水升级') < 0,
      '阻断位不许把「流水升级」四个字端给店员，实际显示：' + page.data.blockedMessage
    )
    assert.strictEqual(
      page.data.blockedMessage,
      '本店的账目正在后台整理，整理期间不能记账。查账、查库存、翻流水都不受影响。请稍后再试；如果一直是这样，请联系店主。'
    )
    h.failures.getLedger = { times: 0 }
  }

  // -------------------------------------------------------------------------
  // 13c) 改店名（renameShop）。
  //
  //     云上：成功后只换 SHOP_NAME_KEY，shopId 原样；不换账套（不许触发
  //     invalidateReady / ensureReady 那一轮整本重拉）；失败时本地缓存必须
  //     原封不动，否则屏上会显示一个云端根本不存在的店名。
  //     内存模式：与云上同一份校验（inventory.normalizeShopName），成功后
  //     同样只换名字 —— 替身宽松一分，测试就假绿一分。
  // -------------------------------------------------------------------------
  {
    // 云上：S1-S3
    const h = newHarness({ ids: idFactory('rn') })
    await openShop(h, '改名前店')
    const store = loadStore(h)
    await store.ready()

    // S1：成功后 storage 换名，shopId 原封不动
    const shopIdBefore = h.storage['inv_shop_id']
    await store.renameShop('改名后的店')
    assert.strictEqual(h.storage['inv_shop_name'], '改名后的店')
    assert.strictEqual(h.storage['inv_shop_id'], shopIdBefore, '改名不许换 shopId')

    // S2：不换账套 —— 商品逐字相等、isReady 仍为 true、没有多发一次 getLedger
    const productsBefore = clone(store.getProducts())
    const getLedgerCallsBefore = countCalls(h, 'getLedger')
    await store.renameShop('再改一次')
    assert.deepStrictEqual(store.getProducts(), productsBefore)
    assert.strictEqual(store.isReady(), true, '改名不该把账套打成未就绪')
    assert.strictEqual(countCalls(h, 'getLedger'), getLedgerCallsBefore,
      '改名不许触发整本账重拉')

    // S3：失败（这里造网络失败；店员点会被服务端拒，同理）不动本地缓存
    h.failures.renameShop = { times: 1, message: '网络抖动' }
    await rejects(function () { return store.renameShop('失败也不许改缓存') }, /网络抖动/)
    h.failures.renameShop = { times: 0 }
    assert.strictEqual(h.storage['inv_shop_name'], '再改一次',
      '改名失败后本地缓存必须还是旧名')

    // S4：没选店 → 请选择店铺，且一次云调用都不发
    const hNoShop = newHarness({ ids: idFactory('rn0') })
    const storeNoShop = loadStore(hNoShop)
    await rejects(function () { return storeNoShop.renameShop('X') }, /请选择店铺/)
    assert.strictEqual(countCalls(hNoShop, 'renameShop'), 0,
      '没选店时不许发出 renameShop')

    // 内存模式：S5 与云上同一条校验；S6 成功只换名字
    const hm = newHarness({ ids: idFactory('rnm') })
    hm.storage['inv_test_memory_ledger'] = true
    hm.storage['inv_shop_id'] = 'mem-shop'
    hm.storage['inv_shop_name'] = '内存老店'
    const memStore = loadStore(hm)
    assert.strictEqual(await memStore.ready(), true)
    // S5
    await rejects(function () { return memStore.renameShop('字'.repeat(17)) },
      /店铺名称最多 16 个字/)
    await rejects(function () { return memStore.renameShop('   ') },
      /请填写店铺名称/)
    // S6
    await memStore.renameShop('内存新店')
    assert.strictEqual(hm.storage['inv_shop_name'], '内存新店')
    assert.strictEqual(hm.storage['inv_shop_id'], 'mem-shop', '内存模式改名也不许换 shopId')
  }

  // -------------------------------------------------------------------------
  // 14) 本机账本分片上传（2b-3）
  //
  //     切法本身会改钱：把退货单和它的被退销售单切到两片里，
  //     repairReturnSplits 会把那组份额一分都不重算（docs/cloud-ledger.md
  //     「不要做」里实测欠款翻倍那条）。这一节钉住：planShards 的切法不会
  //     拆开它们、分片上传的最终账和一次性上传逐项相等、中途失败本机原件
  //     不删、小账本 / 孤儿退货退回一次性上传（不带 token）。
  // -------------------------------------------------------------------------
  {
    // 一份**代 B 形状**（已经是 lines 数组）的本机账本，90 条：
    //   下标 39 = 销售单 s-hot：amount 100 / paidAmount 40（欠 60），
    //             lines[0] 带已退痕迹 returnedQty 3 / returnedAmount 30
    //   下标 41 = 退货单 r-hot：amount 30，**单头既没有 paidAmount 也没有
    //             payType**（代 B 的 B1 形状，会被 settledAmount 保守回推成
    //             「整笔退现金」），lines[0] 指回 s-hot / sl1
    //   其余 88 条 = type 'in' 的进货单（不挂客户、不影响 accounts），
    //             id 'f-<i>'、lineId 'fl-<i>'、amount 1、createdAt 递增
    // 同片上传时 repairReturnSplits 会把退货的 paidAmount 拨成 0（欠款 60 ≥
    // 退货 30），于是客户 c1 的欠款 = (100−40) − (30−0) = 30。切两片就是 60
    // （docs/cloud-ledger.md「不要做」里实测的那条）。
    function hotFixture() {
      const records = []
      for (let i = 0; i < 90; i++) {
        records.push({
          id: 'f-' + i, type: 'in', amount: 1, profit: 0, remark: '', createdAt: 100000 + i,
          lines: [{
            lineId: 'fl-' + i, productId: 'p1', productName: '散货', sku: '', skuId: '',
            color: '', size: '', qty: 1, unitPrice: 1, costPrice: 1, amount: 1, profit: 0
          }]
        })
      }
      records[39] = {
        id: 's-hot', type: 'out', amount: 100, profit: 40, remark: '', createdAt: 100039,
        paidAmount: 40, customerId: 'c1', customerName: '客一', customerPhone: '', customerAddress: '',
        lines: [{
          lineId: 'sl1', productId: 'p1', productName: '散货', sku: '', skuId: '',
          color: '', size: '', qty: 10, unitPrice: 10, costPrice: 6, amount: 100, profit: 40,
          allocations: [], returnedQty: 3, returnedAmount: 30
        }]
      }
      records[41] = {
        id: 'r-hot', type: 'return', amount: 30, profit: -18, remark: '', createdAt: 100041,
        customerId: 'c1', customerName: '客一', customerPhone: '', customerAddress: '',
        lines: [{
          lineId: 'rl1', productId: 'p1', productName: '散货', sku: '', skuId: '',
          color: '', size: '', qty: 3, unitPrice: 10, costPrice: 6, amount: 30, profit: -18,
          saleOrderId: 's-hot', saleLineId: 'sl1'
        }]
      }
      return records
    }

    function pendingLedgerOf(records) {
      return {
        products: [{ id: 'p1', name: '散货', costPrice: 1, salePrice: 10, stock: 100, alertQty: 1, colors: [], sizes: [] }],
        skus: [],
        customers: [{ id: 'c1', name: '客一', phone: '', address: '' }],
        categories: [],
        records: records
      }
    }

    // 照抄服务端 assertReturnsPaired 的判据：片里每张退货单的每一行 saleOrderId
    // 都能在**同一片**（归并后）里找到那张 out。片里装的是原始流水，先归并再判。
    function returnsPairedInShard(rawShard) {
      const merged = inventory.needsRecordMigration(rawShard)
        ? inventory.migrateRecordShape(rawShard)
        : rawShard
      const saleIds = {}
      merged.forEach(function (record) {
        if (record && record.type === 'out') saleIds[String(record.id || '')] = true
      })
      let paired = true
      merged.forEach(function (record) {
        if (!record || record.type !== 'return') return
        inventory.recordLines(record).forEach(function (line) {
          const saleId = String((line && line.saleOrderId) || '')
          if (!saleId || !saleIds[saleId]) paired = false
        })
      })
      return paired
    }

    // a) planShards 的切法不会把退货和销售切开
    const records = hotFixture()
    const plan = shard.planShards(records)
    assert.ok(plan.shards.length >= 2, '90 条默认上限 40，必须真的切了，切了 ' + plan.shards.length)
    assert.strictEqual(plan.mergedCount, 90)
    assert.strictEqual(plan.orphanReturns.length, 0)
    plan.shards.forEach(function (one, i) {
      assert.ok(returnsPairedInShard(one), '第 ' + i + ' 片里退货单必须找得到同片的销售单')
    })
    // s-hot 和 r-hot 必须落在同一片
    const hotShard = plan.shards.filter(function (one) {
      return one.some(function (r) { return r.id === 's-hot' })
    })
    assert.strictEqual(hotShard.length, 1)
    assert.ok(hotShard[0].some(function (r) { return r.id === 'r-hot' }), 's-hot 和 r-hot 必须同片')

    // 自检：这份语料真的会被朴素切法切开。朴素两片 slice(0,40)/slice(40) 把
    // s-hot（下标 39）和 r-hot（下标 41）分进两片——服务端必须拒：
    //   · 销售单那半片（seq 0 先发）先撞 V4：销售行记着 returnedQty、本片里
    //     却一条退货都没有（ledger-core.js 注释里实测的「哪一片先报错」）；
    //   · 退货单那半片按 seq 0 单独发（新店、新 token），撞的才是
    //     assertReturnsPaired 本尊——两个方向都拒，证明这份语料对切法真的
    //     敏感，上面那组断言不是「碰巧没切开」。
    const hn = newHarness({ ids: idFactory('n14') })
    await openShop(hn, '朴素切法销售侧店')
    await rejects(function () {
      return serverCall(hn, 'migrateLocal', {
        token: 'naive-0', seq: 0, ledger: pendingLedgerOf(records.slice(0, 40)), records: records.slice(0, 40)
      })
    }, /本机账本有问题，没有上传/)
    await openShop(hn, '朴素切法退货侧店')
    await rejects(function () {
      return serverCall(hn, 'migrateLocal', {
        token: 'naive-1', seq: 0, final: true, ledger: pendingLedgerOf([]), records: records.slice(40)
      })
    }, /退货单和它的销售单必须在同一片里上传/)

    // b) 分片上传的最终欠款和一次性上传逐项相等（判据的另一半）
    //    A 店走真实的 store.migrateLocal()（客户端分片），B 店直连发一次性上传
    const ha = newHarness({ ids: idFactory('a14') })
    const storeA = loadStore(ha)
    await openShop(ha, '分片上传店')
    ha.storage['inv_pending_migrate'] = pendingLedgerOf(records)
    const migrated = await storeA.migrateLocal()
    assert.ok(migrated, '分片上传最后必须回 ledger')

    const hb = newHarness({ ids: idFactory('b14') })
    await openShop(hb, '一次性上传参照店')
    await serverCall(hb, 'migrateLocal', { ledger: pendingLedgerOf(records) })

    const ledgerA = (await serverCall(ha, 'getLedger', {})).ledger
    const ledgerB = (await serverCall(hb, 'getLedger', {})).ledger
    assert.deepStrictEqual(ledgerA.accounts, ledgerB.accounts,
      '分片上传的 accounts 必须和一次性上传逐项相等')
    assert.deepStrictEqual(ledgerA.aggregate, ledgerB.aggregate,
      '分片上传的 aggregate 必须和一次性上传逐项相等')
    assert.strictEqual(inventory.accountOf(ledgerA.accounts.c1).receivable, 30,
      '同片重算份额：欠款 (100−40)−30 = 30，不是切坏后的 60')
    // 落库流水逐条相等（fromRecordDoc 已剥掉 bookId/shopId/sortKey 等单头派生物）
    const byId = function (a, b) { return a.id < b.id ? -1 : 1 }
    const docsA = serverRecords(ha).sort(byId)
    const docsB = serverRecords(hb).sort(byId)
    assert.deepStrictEqual(docsA, docsB, '两店落库的流水必须逐条相等')
    assert.strictEqual(docsA.length, plan.mergedCount)
    assert.strictEqual(docsB.length, plan.mergedCount)

    // 线协议：次数 = 片数、同一个 token、seq 连续、只有最后一片 final、只有第一片带 ledger
    const wireCalls = ha.calls.filter(function (item) { return item.action === 'migrateLocal' })
    assert.strictEqual(wireCalls.length, plan.shards.length, 'migrateLocal 调用次数 = 片数')
    const wireTokens = {}
    wireCalls.forEach(function (item, i) {
      assert.ok(item.payload.token, '第 ' + i + ' 片必须带 token')
      wireTokens[item.payload.token] = true
      assert.strictEqual(item.payload.seq, i, 'seq 必须从 0 连续递增')
      if (i === 0) {
        assert.ok(item.payload.ledger && item.payload.ledger.products, '只有第一片带四张表')
      } else {
        assert.ok(!item.payload.ledger, '第 ' + i + ' 片不该再带四张表')
      }
      if (i === wireCalls.length - 1) {
        assert.strictEqual(item.payload.final, true, '只有最后一片 final')
      } else {
        assert.ok(!item.payload.final, '第 ' + i + ' 片不该是 final')
      }
    })
    assert.strictEqual(Object.keys(wireTokens).length, 1, '全程同一个 token')
    assert.ok(!ha.storage['inv_pending_migrate'], '上传成功后本机 pending 必须删掉')
    assert.strictEqual(ha.storage['inv_local_migrated'], true)

    // b2) 混代语料回归（F1）：代 B 销售单（有 lines、returnedQty 0）+ 代 A 扁平
    //     退货行（saleRecordId 指向销售行的 lineId）。规划时的 backfillReturnedQty
    //     会把销售行的 returnedQty 就地回填成 3；曾几何时上传载荷用的就是这份
    //     probe，服务端逐片归并再回填一次变 6，V4 拒收「本机账本有问题」——
    //     每次重算都是同一个计划、同一个错，这本账永远传不上去，而同一份数据
    //     一次性上传却是过的。修好后载荷必须还是本机原件。
    function mixedFixture() {
      const records = []
      for (let i = 0; i < 90; i++) {
        records.push({
          id: 'f-' + i, type: 'in', amount: 1, profit: 0, remark: '', createdAt: 100000 + i,
          lines: [{
            lineId: 'fl-' + i, productId: 'p1', productName: '散货', sku: '', skuId: '',
            color: '', size: '', qty: 1, unitPrice: 1, costPrice: 1, amount: 1, profit: 0
          }]
        })
      }
      // 代 B：有 lines 数组。returnedQty / returnedAmount 必须是 0 —— 一次性上传的
      // V4 才是干净的，两店对照才有意义
      records[39] = {
        id: 's-hot', type: 'out', amount: 100, profit: 40, remark: '', createdAt: 100039,
        paidAmount: 40, customerId: 'c1', customerName: '客一', customerPhone: '', customerAddress: '',
        lines: [{
          lineId: 'sl1', productId: 'p1', productName: '散货', sku: '', skuId: '',
          color: '', size: '', qty: 10, unitPrice: 10, costPrice: 6, amount: 100, profit: 40,
          allocations: [], returnedQty: 0, returnedAmount: 0
        }]
      }
      // 代 A：扁平、没有 lines。saleRecordId 指向**销售行的 lineId**（代 A 老退货
      // 行就是这么接的，归并后接成 saleLineId，见 inventory.js 的 backfillReturnedQty）
      records[41] = {
        id: 'r-hot', type: 'return', saleRecordId: 'sl1', productId: 'p1', productName: '货',
        qty: 3, unitPrice: 10, costPrice: 5, amount: 30, profit: -15, payType: 'cash',
        customerId: 'c1', customerName: '客户一', createdAt: 100041
      }
      return records
    }

    const mixed = mixedFixture()
    // 纯函数级：片里那条 s-hot 必须还是本机原件（returnedQty 0），没被规划时
    // 喂给 migrateRecordShape 的那份回填波及；本机原件也不能被改
    const mixedPlan = shard.planShards(mixed, { limit: 40 })
    assert.ok(mixedPlan.shards.length >= 2, '混代语料 90 条上限 40，必须真的切了')
    const mixedSale = mixedPlan.shards.map(function (one) {
      return one.find(function (r) { return r.id === 's-hot' })
    }).filter(Boolean)
    assert.strictEqual(mixedSale.length, 1)
    assert.strictEqual(mixedSale[0].lines[0].returnedQty, 0,
      '上传载荷里的 s-hot.lines[0].returnedQty 必须等于本机原件的 0，不带客户端回填')
    assert.strictEqual(mixedSale[0].lines[0].returnedAmount, 0,
      'returnedAmount 同理')
    assert.strictEqual(mixed[39].lines[0].returnedQty, 0, '本机原件也不能被规划改掉')

    // A 店走真实 store.migrateLocal()（分片）；B 店直连一次性上传同一份数据
    const hMix = newHarness({ ids: idFactory('m14') })
    const storeMix = loadStore(hMix)
    await openShop(hMix, '混代分片店')
    hMix.storage['inv_pending_migrate'] = pendingLedgerOf(mixed)
    const mixedLedger = await storeMix.migrateLocal()
    assert.ok(mixedLedger, '混代语料分片上传必须成功（修复前这里撞「本机账本有问题，没有上传」）')
    assert.ok(
      hMix.calls.filter(function (item) { return item.action === 'migrateLocal' }).length >= 2,
      '混代语料必须真的走了分片路（≥ 2 片）')

    const hMixB = newHarness({ ids: idFactory('mb14') })
    await openShop(hMixB, '混代一次性店')
    await serverCall(hMixB, 'migrateLocal', { ledger: pendingLedgerOf(mixed) })

    const ledgerMix = (await serverCall(hMix, 'getLedger', {})).ledger
    const ledgerMixB = (await serverCall(hMixB, 'getLedger', {})).ledger
    assert.deepStrictEqual(ledgerMix.accounts, ledgerMixB.accounts,
      '混代语料：分片上传的 accounts 必须和一次性上传逐项相等')
    assert.deepStrictEqual(ledgerMix.aggregate, ledgerMixB.aggregate,
      '混代语料：分片上传的 aggregate 必须和一次性上传逐项相等')
    assert.strictEqual(inventory.accountOf(ledgerMix.accounts.c1).receivable, 30,
      '欠款 (100−40)−30 = 30：服务端归并回填恰一次，销售行和退货行对得上')
    const mixedDocsA = serverRecords(hMix).sort(byId)
    const mixedDocsB = serverRecords(hMixB).sort(byId)
    assert.deepStrictEqual(mixedDocsA, mixedDocsB, '混代语料：两店落库的流水必须逐条相等')

    // c) 分片中途失败：本机原件不能在整本落库确认之前被删
    const hc = newHarness({ ids: idFactory('c14') })
    const storeC = loadStore(hc)
    await openShop(hc, '中途断电店')
    hc.storage['inv_pending_migrate'] = pendingLedgerOf(records)
    hc.rewrite = function (data, result) {
      if (data.action === 'migrateLocal' && data.payload.seq === 1) {
        return { ok: false, error: '网络断了' }
      }
      return result
    }
    await rejects(function () { return storeC.migrateLocal() }, /网络断了/)
    assert.ok(hc.storage['inv_pending_migrate'], '中途失败后本机 pending 必须还在')
    assert.ok(!hc.storage['inv_local_migrated'], '中途失败后不许标记已迁移')
    // 店里完全看不见半成品：bookId 还指着空账套，四张表和流水都是 0
    const midLedger = (await serverCall(hc, 'getLedger', {})).ledger
    assert.strictEqual(midLedger.products.length, 0)
    assert.strictEqual(midLedger.aggregate.count, 0)

    // 清掉故障重传：新 token、新账套，最终账仍然和一次性上传参照逐项相等
    hc.rewrite = null
    const retried = await storeC.migrateLocal()
    assert.ok(retried, '重传必须成功')
    const retryCalls = hc.calls.filter(function (item) { return item.action === 'migrateLocal' })
    const allTokens = []
    retryCalls.forEach(function (item) {
      if (item.payload.token) allTokens.push(item.payload.token)
    })
    // 两次尝试各自从头到尾用同一个 token，两次之间必须换新 token
    const tokenSeq = allTokens.slice()
    let switched = 0
    for (let i = 1; i < tokenSeq.length; i++) {
      if (tokenSeq[i] !== tokenSeq[i - 1]) switched += 1
    }
    assert.strictEqual(switched, 1, '两次上传之间必须换过且只换一次 token')
    const ledgerC = (await serverCall(hc, 'getLedger', {})).ledger
    assert.deepStrictEqual(ledgerC.accounts, ledgerB.accounts,
      '重传成功后的 accounts 仍必须和一次性上传参照逐项相等')
    assert.deepStrictEqual(ledgerC.aggregate, ledgerB.aggregate)

    // d) 小账本仍走一次性上传（不带 token）——防回归
    const small = records.slice(0, 3)
    const hd = newHarness({ ids: idFactory('d14') })
    const storeD = loadStore(hd)
    await openShop(hd, '小账本店')
    hd.storage['inv_pending_migrate'] = pendingLedgerOf(small)
    const smallLedger = await storeD.migrateLocal()
    assert.ok(smallLedger)
    const smallCalls = hd.calls.filter(function (item) { return item.action === 'migrateLocal' })
    assert.strictEqual(smallCalls.length, 1, '3 条流水只发一次调用')
    assert.ok(smallCalls[0].payload.token === undefined, '一次性上传不带 token')
    assert.strictEqual(smallCalls[0].payload.ledger.records.length, 3, '走的是整本 ledger.records 协议')

    // e) 孤儿退货退回一次性上传。把 r-hot 指向整本账里都不存在的 's-missing'；
    //    同时把 s-hot 行上的已退痕迹清零——不然销售行记着 returnedQty 3、本片
    //    （整本）里却没有一张退货指向它，那是 V4 的「数据自相矛盾」，不是
    //    「孤儿退货」（孤儿是被退销售单**整本不在**：跨账套 / 已删，销售侧根本
    //    没有那张单）。清零后这份语料才是今天一次性上传放行的那种孤儿。
    const orphanRecords = hotFixture()
    orphanRecords[41].lines[0].saleOrderId = 's-missing'
    orphanRecords[39].lines[0].returnedQty = 0
    orphanRecords[39].lines[0].returnedAmount = 0
    const orphanPlan = shard.planShards(orphanRecords)
    assert.strictEqual(orphanPlan.orphanReturns.length, 1)
    assert.deepStrictEqual(orphanPlan.orphanReturns[0], { id: 'r-hot', saleOrderId: 's-missing' })

    const he = newHarness({ ids: idFactory('e14') })
    const storeE = loadStore(he)
    await openShop(he, '孤儿退货店')
    he.storage['inv_pending_migrate'] = pendingLedgerOf(orphanRecords)
    const orphanLedger = await storeE.migrateLocal()
    assert.ok(orphanLedger, '孤儿退货走一次性上传，必须和今天一样放行')
    const orphanCalls = he.calls.filter(function (item) { return item.action === 'migrateLocal' })
    assert.strictEqual(orphanCalls.length, 1, '退回一次性上传：只发一次调用')
    assert.ok(orphanCalls[0].payload.token === undefined, '不带 token')
    assert.ok(takeWarns(/只能一次性上传/).length >= 1, '要留一条 warn 说明为什么退回一次性上传')

    // f) planShards 单元用例：不走云端，直接调纯函数，给小上限
    //    同 id 的两条记录必须同片（limit: 1 也要同片）
    const dupPlan = shard.planShards([
      { id: 'dup', type: 'in', amount: 1, profit: 0, remark: '', createdAt: 1, lines: [{ lineId: 'd1' }] },
      { id: 'dup', type: 'pay', amount: 1, remark: '', createdAt: 2, lines: [] }
    ], { limit: 1 })
    assert.strictEqual(dupPlan.shards.length, 1, '同 id 必须同片，limit 1 也不拆')
    assert.strictEqual(dupPlan.shards[0].length, 2)

    // 代 A（扁平、无 lines）语料：退货行 saleRecordId → 归并后视图里接线成
    // saleOrderId，必须和销售单同片——证明「代 A 靠归并后视图接线」真的接上了
    const genAPlan = shard.planShards([
      { id: 'a1', type: 'out', orderId: 'ord', productId: 'p1', productName: '货', qty: 2, unitPrice: 10, costPrice: 6, amount: 20, profit: 8, payType: 'cash', createdAt: 10 },
      { id: 'a2', type: 'return', saleRecordId: 'a1', productId: 'p1', productName: '货', qty: 1, unitPrice: 10, costPrice: 6, amount: 10, profit: -4, createdAt: 11 }
    ], { limit: 1 })
    assert.strictEqual(genAPlan.shards.length, 1, '代 A 的退货靠归并后视图接线，必须和销售单同片')
    assert.strictEqual(genAPlan.mergedCount, 2)

    // 同一张销售单的多条原始行（同 orderId）永远同片，且归并后算**一条**（mergedCount）
    const saleRowsPlan = shard.planShards([
      { id: 'x1', type: 'out', orderId: 'so', productId: 'p1', productName: '货', qty: 1, unitPrice: 10, costPrice: 6, amount: 10, profit: 4, payType: 'cash', createdAt: 1 },
      { id: 'x2', type: 'out', orderId: 'so', productId: 'p1', productName: '货', qty: 2, unitPrice: 10, costPrice: 6, amount: 20, profit: 8, payType: 'cash', createdAt: 2 },
      { id: 'y1', type: 'in', amount: 1, profit: 0, remark: '', createdAt: 3, lines: [{ lineId: 'y1l' }] }
    ], { limit: 1 })
    const xShard = saleRowsPlan.shards.find(function (one) {
      return one.some(function (r) { return r.id === 'x1' })
    })
    assert.ok(xShard.some(function (r) { return r.id === 'x2' }), '同一张销售单的多条原始行永远同片')
    assert.strictEqual(saleRowsPlan.mergedCount, 2, 'so 两条原始行归并后只算一条，加 y1 共两条')

    // 单个原子组自己就超限时自成一片，并且出现在 oversized 里。
    // 超限组**不在数组首位**（前面先放两个普通小组）：oversized 的采集曾经
    // 写在装箱循环的「当前片为空」分支里，只有排第一的原子组判得到——超限组
    // 放开头的旧夹具对那个 bug 恒绿。这条用例改好后必须先红一次再修实现。
    const fat = []
    fat.push({ id: 'solo-a', type: 'pay', amount: 1, remark: '', createdAt: 1, lines: [] })
    fat.push({ id: 'solo-b', type: 'pay', amount: 1, remark: '', createdAt: 2, lines: [] })
    for (let i = 0; i < 3; i++) {
      fat.push({ id: 'big', type: 'pay', amount: 1, remark: '', createdAt: i + 10, lines: [] })
    }
    const fatPlan = shard.planShards(fat, { limit: 2 })
    assert.strictEqual(fatPlan.oversized.length, 1, '不在首位的超限原子组也要进 oversized')
    assert.strictEqual(fatPlan.oversized[0].mergedCount, 3)
    assert.ok(fatPlan.shards.some(function (one) { return one.length === 3 }), '超限原子组自成一片')
    assert.strictEqual(fatPlan.shards.length, 2, '两个普通小组一片 + 超限组自成一片')

    // 两个超限原子组、都不在首位：每一个都要被记进 oversized——钉住「对每个
    // 原子组判一次」，而不只是「不再漏掉非首位的那一个」
    const fat2 = []
    fat2.push({ id: 'head', type: 'pay', amount: 1, remark: '', createdAt: 1, lines: [] })
    for (let i = 0; i < 3; i++) {
      fat2.push({ id: 'big1', type: 'pay', amount: 1, remark: '', createdAt: i + 10, lines: [] })
    }
    for (let i = 0; i < 3; i++) {
      fat2.push({ id: 'big2', type: 'pay', amount: 1, remark: '', createdAt: i + 20, lines: [] })
    }
    const fat2Plan = shard.planShards(fat2, { limit: 2 })
    assert.strictEqual(fat2Plan.oversized.length, 2, '两个非首位的超限原子组都要进 oversized')
    assert.strictEqual(fat2Plan.oversized[0].mergedCount, 3)
    assert.strictEqual(fat2Plan.oversized[1].mergedCount, 3)
    assert.strictEqual(fat2Plan.shards.length, 3, '普通组一片，两个超限组各自成一片')
    assert.ok(fat2Plan.shards.some(function (one) {
      return one.length === 3 && one[0].id === 'big1'
    }), '第一个超限组自成一片')
    assert.ok(fat2Plan.shards.some(function (one) {
      return one.length === 3 && one[0].id === 'big2'
    }), '第二个超限组自成一片')

    // 超限原子组排在**首位**：上一条把夹具挪成非首位后，反方向没人管——预扫
    // 若被改成 atoms.slice(1)（只从第二个原子组判起），非首位的用例全绿、
    // 排第一的那个反而漏掉。首位和非首位两条并存，两个方向都钉住。
    const fatHead = []
    for (let i = 0; i < 3; i++) {
      fatHead.push({ id: 'big0', type: 'pay', amount: 1, remark: '', createdAt: i + 10, lines: [] })
    }
    fatHead.push({ id: 'solo-e', type: 'pay', amount: 1, remark: '', createdAt: 1, lines: [] })
    const fatHeadPlan = shard.planShards(fatHead, { limit: 2 })
    assert.strictEqual(fatHeadPlan.oversized.length, 1, '首位的超限原子组也要进 oversized')
    assert.strictEqual(fatHeadPlan.oversized[0].mergedCount, 3, '记的是该组的真实条数')
    assert.ok(fatHeadPlan.shards.some(function (one) {
      return one.length === 3 && one[0].id === 'big0'
    }), '首位的超限组也自成一片')

    // firstChars（F4a）：第 0 片驮着四张表时的字符预算要更小。limit / chars 都
    // 给足、只把 firstChars 压小——第一片必须被压小，后面的片仍按 chars 装满。
    // 压到**比一个原子组还小**：每个原子组都比 firstChars 大，但 chars 给足了，
    // 所以正确的 oversized 判据（charsLimit）下一个都不超限；预扫判据若被换成
    // firstChars，六个原子组全会进 oversized——旧参数（firstChars = 2 ×
    // oneAtomChars）下两种判据都得 0，那条断言配不上它的注释。
    const fc = []
    for (let i = 0; i < 6; i++) {
      fc.push({
        id: 'fc-' + i, type: 'in', amount: 1, profit: 0, remark: '', createdAt: 200 + i,
        lines: [{
          lineId: 'fcl-' + i, productId: 'p1', productName: '散货', sku: '', skuId: '',
          color: '', size: '', qty: 1, unitPrice: 1, costPrice: 1, amount: 1, profit: 0
        }]
      })
    }
    // 原子组的 chars 就是 JSON.stringify(atom.items).length（整个数组的序列化，
    // 不是单条记录），firstChars 按同口径算
    const oneAtomChars = JSON.stringify([fc[0]]).length
    assert.strictEqual(JSON.stringify([fc[5]]).length, oneAtomChars, '夹具自检：六个原子组要等大')
    const fcPlan = shard.planShards(fc, { limit: 1000, chars: 1000000, firstChars: oneAtomChars - 1 })
    assert.strictEqual(fcPlan.shards.length, 2, 'firstChars 压小后切成两片')
    assert.ok(fcPlan.shards[0].length < fcPlan.shards[1].length, '第一片必须比后面的片小')
    assert.strictEqual(fcPlan.shards[0].length, 1, '第 0 片的预算比一个原子组还小，只装无条件收下的第一个')
    assert.strictEqual(fcPlan.shards[1].length, 5, '第二片回到 chars 预算，装下剩下的五个')
    assert.strictEqual(fcPlan.oversized.length, 0, '每个原子组都比 firstChars 大也不进 oversized：判据是 charsLimit')

    // g) 整本只切出一片、但那片本身超限：store.migrateLocal 的 oversized 告警必须
    //    排在「一片 → 一次性上传」的 early return **之前**——挪到 return 之后这句
    //    就成了死代码，而「一片但超限」恰恰最需要这条线索（真撞事务上限时错误里
    //    只有 TransactionNotExist）。夹具：一张销售单挂 45 张退货单，46 条归并记录
    //    是不可切的原子组、超过 40 上限，于是整本只切出一片，走一次性上传。
    //    销售行 returnedQty / returnedAmount 预填成名下退货行之和（45 / 450），
    //    拆分不变量由落库时的 repairReturnSplits 重算。
    const fatOnce = []
    fatOnce.push({
      id: 's-fat', type: 'out', amount: 500, profit: 200, remark: '', createdAt: 200000,
      paidAmount: 0, customerId: 'c1', customerName: '客一', customerPhone: '', customerAddress: '',
      lines: [{
        lineId: 'sl-fat', productId: 'p1', productName: '散货', sku: '', skuId: '',
        color: '', size: '', qty: 50, unitPrice: 10, costPrice: 6, amount: 500, profit: 200,
        allocations: [], returnedQty: 45, returnedAmount: 450
      }]
    })
    for (let i = 0; i < 45; i++) {
      fatOnce.push({
        id: 'r-fat-' + i, type: 'return', amount: 10, profit: -4, remark: '', createdAt: 200001 + i,
        customerId: 'c1', customerName: '客一', customerPhone: '', customerAddress: '',
        lines: [{
          lineId: 'rl-fat-' + i, productId: 'p1', productName: '散货', sku: '', skuId: '',
          color: '', size: '', qty: 1, unitPrice: 10, costPrice: 6, amount: 10, profit: -4,
          saleOrderId: 's-fat', saleLineId: 'sl-fat'
        }]
      })
    }
    const fatOncePlan = shard.planShards(fatOnce)
    assert.strictEqual(fatOncePlan.shards.length, 1, '唯一的原子组自成一片，整本就是一片')
    assert.strictEqual(fatOncePlan.oversized.length, 1, '46 条的原子组超过 40 上限，要进 oversized')
    assert.strictEqual(fatOncePlan.oversized[0].mergedCount, 46)

    const hf = newHarness({ ids: idFactory('f15') })
    const storeF = loadStore(hf)
    await openShop(hf, '整片超限店')
    hf.storage['inv_pending_migrate'] = pendingLedgerOf(fatOnce)
    const fatLedger = await storeF.migrateLocal()
    assert.ok(fatLedger, '整片超限走一次性上传也必须成功')
    const fatOnceCalls = hf.calls.filter(function (item) { return item.action === 'migrateLocal' })
    assert.strictEqual(fatOnceCalls.length, 1, '只发一次调用')
    assert.ok(fatOnceCalls[0].payload.token === undefined, '不带 token：走的是一次性上传')
    assert.strictEqual(takeWarns(/超过单片上限/).length, 1,
      '整本只切出一片但那片超限，oversized 告警必须照打（它排在 early return 之前）')
  }

  // -------------------------------------------------------------------------
  // 15) 维护模式：客户端整条链路（回包携带 → 弹窗）。
  //
  //     服务端那半边钉在 tests/maintenance.test.js；这里钉的是
  //     utils/store.js 的 callCloud 收不收标志、utils/maintenance.js 的
  //     弹窗去重、以及 App.onShow 那一次 checkMaintenance。
  //     每一节开头 reset()：maintenance 是模块级状态，不重置会跨用例串。
  // -------------------------------------------------------------------------
  {
    // a) 回包携带 → 弹窗：维护开着时一次普通读就能把维护状态带回来
    require('../utils/maintenance').reset()
    const h = newHarness({ ids: idFactory('w1') })
    await openShop(h, '维护店一')
    h.db.maintenance = { _id: 'maintenance', on: true, message: '今晚 22:00-23:00 升级' }
    const store = loadStore(h)
    await store.ensureReady()   // getLedger 是放行的读，回包自带 maintenance
    const modal = h.modals.find(function (o) { return o.title === '后台维护中' })
    assert.ok(modal, '普通读的回包携带维护状态，客户端要弹「后台维护中」')
    assert.strictEqual(modal.content, '今晚 22:00-23:00 升级')
  }

  {
    // b) 去重：同一状态下连续多次请求只弹一次
    require('../utils/maintenance').reset()
    const h = newHarness({ ids: idFactory('w2') })
    await openShop(h, '维护店二')
    h.db.maintenance = { _id: 'maintenance', on: true, message: '同一条维护文案' }
    const store = loadStore(h)
    await store.ensureReady()
    for (let i = 0; i < 3; i++) {
      await store.listRecords({ limit: 5 })
    }
    assert.strictEqual(
      h.modals.filter(function (o) { return o.title === '后台维护中' }).length,
      1,
      '同一状态下连续多次请求只弹一次（shownKey 去重）'
    )
  }

  {
    // c) 关掉之后不再弹；再打开又能弹一次（关掉那次的回包把去重记忆清掉了）
    require('../utils/maintenance').reset()
    const h = newHarness({ ids: idFactory('w3') })
    await openShop(h, '维护店三')
    h.db.maintenance = { _id: 'maintenance', on: true, message: '同一条维护文案' }
    const store = loadStore(h)
    await store.ensureReady()
    assert.strictEqual(h.modals.length, 1, '前提：开着时弹过一次')
    h.db.maintenance.on = false
    await store.listRecords({ limit: 5 })
    assert.strictEqual(h.modals.length, 1, '维护关掉之后不再弹')
    h.db.maintenance.on = true
    await store.listRecords({ limit: 5 })
    assert.strictEqual(h.modals.length, 2,
      '同一条文案重新打开也要再弹——关掉那次的回包把 shownKey 清掉了')
    assert.strictEqual(h.modals[1].content, '同一条维护文案')
  }

  {
    // d) 写被拒时也弹：走的是失败回包那条路（callCloud 的 .then 在 throw 之前
    //    先 note）。先 reset 清掉去重记忆并清空 modals，保证这一屏里唯一可能的
    //    弹窗只能来自 saveProduct 的失败回包——ensureReady 已短路，不再发读请求。
    require('../utils/maintenance').reset()
    const h = newHarness({ ids: idFactory('w4') })
    await openShop(h, '维护店四')
    h.db.maintenance = { _id: 'maintenance', on: true, message: '维护中不许写' }
    const store = loadStore(h)
    await store.ensureReady()
    require('../utils/maintenance').reset()
    h.modals.length = 0
    await rejects(function () {
      return store.saveProduct({ name: '新货', costPrice: 1, salePrice: 2, stock: 1 })
    }, /维护中不许写/)
    assert.strictEqual(h.modals.length, 1, '写被拒的失败回包也要弹维护窗')
    assert.strictEqual(h.modals[0].title, '后台维护中')
    assert.strictEqual(h.modals[0].content, '维护中不许写')
  }

  {
    // e) store.checkMaintenance()：App.onShow 补的那一次。
    //    维护开着 → 返回 true 并弹窗；云调用失败 → 返回 false 且不弹（fail-open）。
    require('../utils/maintenance').reset()
    const h = newHarness({ ids: idFactory('w5') })
    await openShop(h, '维护店五')
    h.db.maintenance = { _id: 'maintenance', on: true, message: '切回前台也要弹' }
    const store = loadStore(h)
    assert.strictEqual(await store.checkMaintenance(), true, '维护开着时返回 true')
    assert.strictEqual(h.modals.length, 1, '并且弹窗')
    h.modals.length = 0
    h.failures.whoami = { times: 1, message: '网络抖动' }
    assert.strictEqual(await store.checkMaintenance(), false, '云调用失败时返回 false')
    assert.strictEqual(h.modals.length, 0, '断网时不弹任何东西（fail-open）')
    h.failures.whoami = { times: 0 }
  }

  {
    // f) 弹窗炸了不许否定一次成功的提交。
    //
    //    note() 处在每一次云调用成功路径的正中间。没有 try/catch 时，
    //    wx.showModal 同步抛错会穿到 callCloud 的 .catch(mapCloudError)，
    //    把一次**已经写进库**的记账报成失败——店员会再点一次，同一笔账落两遍。
    //    这是 ledger-core.js 事务段那条「提交之后不许再有可能失败的一步」
    //    要防的同一类事故，只不过换到了客户端这一侧。
    require('../utils/maintenance').reset()
    const h = newHarness({ ids: idFactory('w6') })
    await openShop(h, '维护店六')
    h.db.maintenance = { _id: 'maintenance', on: true, message: '弹窗会炸' }
    const store = loadStore(h)
    h.modalThrows = true
    // 读放行的 action：库里确实成功了，弹窗炸掉也不许把它报成失败
    await store.ensureReady()
    assert.strictEqual(h.modals.length, 1, '前提：确实试着弹了')
    assert.ok(store.isReady(), '弹窗抛错不许让一次成功的请求变成失败')
    h.modalThrows = false
  }

  {
    // g) 没弹出来就不算弹过。
    //
    //    微信在屏上已经有一个 modal 时（比如 app.js 的 onUpdateReady 那个更新
    //    提示），会对第二个 showModal 回 fail。若不在 fail 里把去重记忆清掉，
    //    这一版维护文案会被记成「弹过了」，此后同一版**再也不弹**——而维护
    //    窗口和更新提示恰恰是最容易撞在一起的两件事（升级窗口里两者都会出现）。
    require('../utils/maintenance').reset()
    const h = newHarness({ ids: idFactory('w7') })
    await openShop(h, '维护店七')
    h.db.maintenance = { _id: 'maintenance', on: true, message: '第一次会被挡掉' }
    const store = loadStore(h)
    h.modalFails = true
    await store.ensureReady()
    assert.strictEqual(h.modals.length, 1, '试着弹了一次，但被微信挡掉')
    h.modalFails = false
    await store.checkMaintenance()
    assert.strictEqual(h.modals.length, 2, '同一版文案必须还能再弹一次（没弹出来就不算弹过）')
    // 这次真弹出来了，再来一次就该被去重挡住
    await store.checkMaintenance()
    assert.strictEqual(h.modals.length, 2, '真弹出来之后照旧去重，不叠第三个')
  }

  {
    // 16) 云函数拆好的两句事务话术，客户端**原样放行**，不再改写一次。
    //
    //     走的是真实链路（callCloud → mapCloudError → 抛给页面），不是源码字符串
    //     断言：从前这里钉的是「utils/store.js 里含 TransactionNotExist」，
    //     而那个词现在只出现在注释里，等于在核对注释措辞。
    //
    //     为什么客户端不该再拆一次：服务端敢拆是因为它拿得到事务耗时；客户端
    //     拿不到，少了判据就不该判 —— 一次真跑满 30 秒的超时和一次写入量超限
    //     在这里长得一模一样，而两者该给的建议正相反。
    const core2 = require('../cloudfunctions/ledger/ledger-core')
    const staff = require('../utils/messages')
    const both = [core2.TX_TOO_BIG_MESSAGE, core2.TX_CONFLICT_MESSAGE]
    for (let i = 0; i < both.length; i++) {
      const text = both[i]
      // 一句一个夹具：失败会作废 readyState，同一个夹具跑第二轮时 ensureReady
      // 会先炸在上一轮的错误上，测的就不是这一轮那句话了
      const h = newHarness({ ids: idFactory('tx' + i) })
      await openShop(h, '事务话术店' + i)
      const store = loadStore(h)
      h.wx.cloud.callFunction = function () {
        return Promise.resolve({ result: { ok: false, error: text } })
      }
      let caught = null
      try {
        await store.saveProduct({ name: '事务话术', costPrice: 1, salePrice: 2, stock: 1 })
      } catch (error) {
        caught = error
      }
      assert.ok(caught, '前提：这次提交失败了')
      assert.strictEqual(caught.message, text, '客户端不许再改写云函数拆好的话术：' + text)
      assert.strictEqual(staff.forStaff(caught).matched, true,
        '拆好的话术必须有对应的店员话术规则：' + text)
    }
  }

  {
    // 17) 送货单导出样式的按客户记忆（getSlipExportStyle / setSlipExportStyle）。
    //
    //     PR #126 的主线功能，合进来时**整条链路一条断言都没有**：把 key 里的
    //     getShopId() 去掉（两家店互串）、把写入删掉（记不住）、把读取写死成
    //     'summary'（读不出来），三种改法 npm test 全绿。这一节钉住 store 这一端。
    //     链路的另外两端（slip-actions 的写回与回读、util.withSlipView 递出的
    //     customerId）钉在 tests/slip-actions.test.js 的第 5 节。
    //
    //     它是纯本地 UI 偏好，不走 ledger 云函数（key 前缀 inv_slip_export_style_，
    //     从不碰业务集合），所以不需要 openShop / ready()——一个能读写的 wx 存储
    //     和一个 shopId 就够。
    const h = newHarness({ ids: idFactory('ss') })
    h.storage['inv_shop_id'] = 'shop-A'
    const store = loadStore(h)

    // a) 正常写入能读回，改回去也能读回
    store.setSlipExportStyle('cust-1', 'detail')
    assert.strictEqual(store.getSlipExportStyle('cust-1'), 'detail',
      '写进去的导出样式必须读得回来')
    store.setSlipExportStyle('cust-1', 'summary')
    assert.strictEqual(store.getSlipExportStyle('cust-1'), 'summary',
      '改回汇总也必须读得回来')

    // b) 多店隔离：同一个 customerId、不同 shopId，写入互不可见。
    //    docs/cloud-ledger.md 的硬要求。key 里少了 shopId 那一段，两家店里
    //    同 id 的客户就会互相串样式，而屏上什么异常都看不出来。
    store.setSlipExportStyle('cust-1', 'detail')
    h.storage['inv_shop_id'] = 'shop-B'
    assert.strictEqual(store.getSlipExportStyle('cust-1'), 'summary',
      '换一家店之后，同一个 customerId 不许读到上一家店记下的样式'
      + '（key 里少了 shopId 就会串店）')
    store.setSlipExportStyle('cust-1', 'summary')
    h.storage['inv_shop_id'] = 'shop-A'
    assert.strictEqual(store.getSlipExportStyle('cust-1'), 'detail',
      'B 店把这个客户写成 summary，不许改掉 A 店记下的 detail')

    // c) 散客（customerId 为空）读写都是 no-op：不读记忆恒为 summary，
    //    也不许在存储里留下 key —— 否则所有散客共用一条记忆，互相覆盖。
    h.storage = { inv_shop_id: 'shop-A' }
    store.setSlipExportStyle('', 'detail')
    assert.deepStrictEqual(Object.keys(h.storage), ['inv_shop_id'],
      '散客不许在存储里留下任何导出样式的 key')
    assert.strictEqual(store.getSlipExportStyle(''), 'summary',
      '散客不读记忆，恒为 summary')

    // d) 存进去的非法值读出来要夹回 'summary'。
    //    key 的拼法不在这里抄一遍——让 setSlipExportStyle 自己造出来再改它的值，
    //    这样 key 换形状时本用例跟着走，不会变成核对字符串常量。
    h.storage = { inv_shop_id: 'shop-A' }
    store.setSlipExportStyle('cust-1', 'detail')
    const styleKeys = Object.keys(h.storage).filter(function (key) {
      return key !== 'inv_shop_id'
    })
    assert.strictEqual(styleKeys.length, 1, '前提：一次写入只落一个 key')
    const badValues = ['DETAIL', 'detail ', '', 0, null, { style: 'detail' }]
    for (let i = 0; i < badValues.length; i++) {
      h.storage[styleKeys[0]] = badValues[i]
      assert.strictEqual(store.getSlipExportStyle('cust-1'), 'summary',
        '存储里的非法值必须夹回 summary，实为：' + JSON.stringify(badValues[i]))
    }
    // 夹回不是「一律 summary」：合法的 detail 还得读得出来
    h.storage[styleKeys[0]] = 'detail'
    assert.strictEqual(store.getSlipExportStyle('cust-1'), 'detail',
      '兜底不能把合法的 detail 也夹掉')
  }

  {
    const h = newHarness()
    await openShop(h, '体验店')
    let store = loadStore(h)
    await store.ready()
    assert.strictEqual(store.canUseInventoryExtensions(), false)
    h.db.inventoryExtensionShops = [h.shopId]
    store = loadStore(h)
    await store.ready()
    assert.strictEqual(store.canUseInventoryExtensions(), true)
    await store.saveProduct({ name: '测试面料', stock: 0, costPrice: 5, salePrice: 9 })
    const id = store.getProducts()[0].id
    const payload = { productId: id, qty: 2, unitPrice: 6 }

    // The first call commits but its response never reaches the client.
    h.rewrite = function (data, result) {
      if (data.action === 'addPurchase') throw new Error('网络断开')
      return result
    }
    await assert.rejects(store.addPurchase(payload), /网络断开/)
    const request = h.calls.filter(function (entry) { return entry.action === 'addPurchase' })[0]
    h.rewrite = null
    store = loadStore(h)
    await store.ready()
    const retried = await Promise.all([store.addPurchase(payload), store.addPurchase(payload)])
    assert.strictEqual(retried[0].id, retried[1].id)
    assert.strictEqual(h.calls.filter(function (entry) { return entry.action === 'addPurchase' }).length, 2)
    assert.strictEqual(store.getProduct(id).stock, 2)
    assert.strictEqual(Object.keys(h.db.requests).length, 1)
    const next = await store.addPurchase(payload)
    assert.notStrictEqual(next.id, retried[0].id, '完成一笔后可以有意再记相同金额')

    const changed = Object.assign({}, request.payload, { qty: 5 })
    const activeBook = store.getBookKey()
    await assert.rejects(store.addPurchase(changed), /提交内容已改变/)
    await store.deleteRecord(retried[0].id)
    const delayed = await store.addPurchase(request.payload)
    assert.strictEqual(delayed.id, retried[0].id)
    assert.strictEqual(store.getProduct(id).stock, 2, '删单之后迟到的重试不能重建旧单')
    assert.strictEqual(store.getBookKey(), activeBook, '普通记账和撤销应保持同一账套')

    const originalDraft = store.createSubmission()
    await store.clearAll()
    const clearedBook = store.getBookKey()
    assert.notStrictEqual(clearedBook, activeBook)
    await assert.rejects(store.addPurchase(Object.assign({ submission: originalDraft }, payload)), /账套已变更/)
    await store.restoreCleared()
    assert.notStrictEqual(store.getBookKey(), activeBook, '恢复原账后也需要重新选择')
    assert.notStrictEqual(store.getBookKey(), clearedBook)
    await assert.rejects(store.addPurchase(Object.assign({ submission: originalDraft }, payload)), /账套已变更/)

    h.storageThrows = true
    const callsBefore = h.calls.length
    await assert.rejects(store.addPurchase(payload), /存储空间/)
    assert.strictEqual(h.calls.length, callsBefore, '保存请求号失败时不会把单据送进云函数')
  }

  console.log('store.test.js ok')
})().catch(function (error) {
  console.error(error && error.stack ? error.stack : error)
  process.exit(1)
})
