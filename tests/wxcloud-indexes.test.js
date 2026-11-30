const assert = require('assert')
const fs = require('fs')
const path = require('path')
const indexes = require('../scripts/wxcloud-ensure-indexes')

const wanted = indexes.INDEXES.map(function (item) {
  return indexes.keysSignature(item.keys)
})

assert.deepStrictEqual(wanted, [
  'bookId:1,sortKey:-1',
  'bookId:1,customerId:1,sortKey:-1',
  'bookId:1,type:1,sortKey:-1',
  'bookId:1,saleOrderId:1,sortKey:1',
  'bookId:1,type:1,productId:1,skuId:1,sortKey:-1',
  'shopId:1',
  'bookId:1,stockKeys:1,sortKey:-1'
])

assert.strictEqual(indexes.COLLECTION, 'ledger_records')
assert.strictEqual(indexes.INDEXES.length, 7)

const existing = [
  { name: '_id_', keys: [{ name: '_id', direction: '1' }] },
  { name: 'bookId_sortKey', keys: indexes.INDEXES[0].keys }
]
const missing = indexes.missingIndexes(existing, indexes.INDEXES)
assert.deepStrictEqual(
  missing.map(function (item) {
    return item.indexName
  }),
  [
    'bookId_customerId_sortKey',
    'bookId_type_sortKey',
    'bookId_saleOrderId_sortKey',
    'bookId_type_productId_skuId_sortKey',
    'shopId',
    'bookId_stockKeys_sortKey'
  ]
)
assert.deepStrictEqual(indexes.missingIndexes(existing.concat(indexes.INDEXES), indexes.INDEXES), [])

const comment = fs.readFileSync(
  path.join(__dirname, '../cloudfunctions/ledger/ledger-records.js'),
  'utf8'
)
assert.ok(comment.indexOf('wxcloud-ensure-indexes.js') >= 0)
assert.ok(comment.indexOf('bookId ASC, sortKey DESC') >= 0)
assert.ok(comment.indexOf('bookId ASC, saleOrderId ASC, sortKey ASC') >= 0)
// #6 从 2b-3 起不再是「预留」索引：注释里必须写清它服务的是哪一条查询，
// 不然下一个人看见「当前无查询使用」会以为它可以删。
assert.ok(comment.indexOf('shopId ASC') >= 0)
assert.ok(comment.indexOf('purgeByShop') >= 0)

async function verifyReadiness() {
  const calls = []
  let described = 0
  let probes = 0
  const api = {
    async flexdbDescribeTable() {
      described++
      return { indexes: described < 3 ? indexes.INDEXES.slice(0, -1) : indexes.INDEXES }
    },
    async flexdbUpdateTable() { calls.push('create') },
    async flexdbQuery(options) {
      probes++
      assert.deepStrictEqual(JSON.parse(options.mgoSort), [{ key: 'sortKey', direction: -1 }])
      assert.deepStrictEqual(JSON.parse(options.mgoQuery), {
        bookId: '__index_readiness_probe__', stockKeys: { $in: ['__unused_key__'] }, sortKey: { $lt: 'z' }
      })
      assert.strictEqual(options.mgoLimit, 1)
      if (probes === 1) throw Error('index is building')
      return { data: [] }
    }
  }
  const settings = { region: 'test', tag: 'db', intervalMs: 0, timeoutMs: 1000 }
  await indexes.ensureIndexes(api, settings)
  assert.deepStrictEqual(calls, ['create'])
  assert.ok(described >= 3)
  assert.strictEqual(probes, 2)
  api.flexdbQuery = async function () { throw Error('query unavailable') }
  await assert.rejects(indexes.ensureIndexes(api, Object.assign({}, settings, { timeoutMs: 0 })), /query unavailable/)
  api.flexdbQuery = function () { return new Promise(function () {}) }
  await assert.rejects(indexes.ensureIndexes(api, Object.assign({}, settings, { timeoutMs: 10 })), /超时/)
  api.flexdbDescribeTable = async function () { return { indexes: [] } }
  await assert.rejects(indexes.ensureIndexes(api, Object.assign({}, settings, { timeoutMs: 0 })), /索引未就绪/)
}

verifyReadiness().then(function () { console.log('wxcloud-indexes: ok') }).catch(function (error) {
  console.error(error)
  process.exitCode = 1
})
