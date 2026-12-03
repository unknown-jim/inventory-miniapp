const path = require('path')
const env = require('./wxcloud-env')
const wxload = require('./wxcloud-load-cli')

const root = path.join(__dirname, '..')
const COLLECTION = 'ledger_records'

// 与 cloudfunctions/ledger/ledger-records.js 顶部注释、docs/cloud-ledger.md 必须一致。
// direction 用字符串 '1' / '-1'（升序 / 降序），这是 FlexDB UpdateTable 的合法值。
const INDEXES = [
  {
    indexName: 'bookId_sortKey',
    keys: [
      { name: 'bookId', direction: '1' },
      { name: 'sortKey', direction: '-1' }
    ]
  },
  {
    indexName: 'bookId_customerId_sortKey',
    keys: [
      { name: 'bookId', direction: '1' },
      { name: 'customerId', direction: '1' },
      { name: 'sortKey', direction: '-1' }
    ]
  },
  {
    indexName: 'bookId_type_sortKey',
    keys: [
      { name: 'bookId', direction: '1' },
      { name: 'type', direction: '1' },
      { name: 'sortKey', direction: '-1' }
    ]
  },
  {
    indexName: 'bookId_saleOrderId_sortKey',
    keys: [
      { name: 'bookId', direction: '1' },
      { name: 'saleOrderId', direction: '1' },
      { name: 'sortKey', direction: '1' }
    ]
  },
  {
    indexName: 'bookId_type_productId_skuId_sortKey',
    keys: [
      { name: 'bookId', direction: '1' },
      { name: 'type', direction: '1' },
      { name: 'productId', direction: '1' },
      { name: 'skuId', direction: '1' },
      { name: 'sortKey', direction: '-1' }
    ]
  },
  {
    indexName: 'shopId',
    keys: [{ name: 'shopId', direction: '1' }]
  },
  {
    indexName: 'bookId_stockKeys_sortKey',
    keys: [
      { name: 'bookId', direction: '1' },
      { name: 'stockKeys', direction: '1' },
      { name: 'sortKey', direction: '-1' }
    ]
  }
]

function keysSignature(keys) {
  return (keys || [])
    .map(function (key) {
      return String(key.name) + ':' + String(key.direction)
    })
    .join(',')
}

function missingIndexes(existing, wanted) {
  const have = {}
  ;(existing || []).forEach(function (idx) {
    have[keysSignature(idx.keys)] = true
  })
  return (wanted || []).filter(function (item) {
    return !have[keysSignature(item.keys)]
  })
}

async function ensureLogin(wx) {
  try {
    const state = await wx.readLoginState()
    if (state && state.appid) return state
  } catch (error) {
    /* not logged in */
  }
  const { spawnSync } = require('child_process')
  const login = spawnSync(process.execPath, [path.join(__dirname, 'wxcloud-login.js')], {
    stdio: 'inherit'
  })
  if (login.status) process.exit(login.status)
  return wx.readLoginState()
}

async function resolveDb(wx) {
  const ENV_ID = env.readEnvId(root)
  const { envList } = await wx.api.tcbGetEnvironments({})
  const currentEnv = envList.find(function (item) {
    return item.envId === ENV_ID
  })
  if (!currentEnv) {
    throw new Error(
      '环境不在该 AppID 下: ' +
        ENV_ID +
        ' / ' +
        envList
          .map(function (item) {
            return item.envId
          })
          .join(',')
    )
  }
  const region = currentEnv.functions[0].region
  const db = currentEnv.databases && currentEnv.databases[0]
  const tag = (db && db.instanceId) || ENV_ID
  return { envId: ENV_ID, region: region, tag: tag }
}

async function beforeDeadline(promise, deadline) {
  let timer
  try {
    return await Promise.race([promise, new Promise(function (resolve, reject) {
      timer = setTimeout(function () { reject(new Error('库存索引就绪检查超时')) }, Math.max(0, deadline - Date.now()))
    })])
  } finally {
    clearTimeout(timer)
  }
}

async function ensureIndexes(api, opts) {
  const region = opts.region
  const tag = opts.tag
  const tableName = opts.tableName || COLLECTION
  const wanted = opts.indexes || INDEXES
  const described = await api.flexdbDescribeTable({
    region: region,
    tag: tag,
    tableName: tableName
  })
  const existing = described.indexes || []
  const missing = missingIndexes(existing, wanted)
  for (let i = 0; i < missing.length; i++) {
    const item = missing[i]
    await api.flexdbUpdateTable({
      region: region,
      tag: tag,
      tableName: tableName,
      createIndexes: [
        {
          indexName: item.indexName,
          mgoKeySchema: {
            mgoIndexKeys: item.keys,
            mgoIsUnique: false
          }
        }
      ]
    })
    console.log('requested index', tableName, item.indexName, keysSignature(item.keys))
  }
  // UpdateTable 返回只表示接单。Describe 没有 ready 字段，先看键签名，再走线上同形查询。
  const deadline = Date.now() + (opts.timeoutMs == null ? 120000 : opts.timeoutMs)
  for (;;) {
    try {
      const state = await beforeDeadline(api.flexdbDescribeTable({
        region: region, tag: tag, tableName: tableName
      }), deadline)
      const pending = missingIndexes(state.indexes, wanted)
      if (pending.length) throw new Error('索引未就绪：' + pending.map(function (item) { return item.indexName }).join(', '))
      if (wanted.some(function (index) { return index.indexName === 'bookId_stockKeys_sortKey' })) {
        const probe = await beforeDeadline(api.flexdbQuery({
          region: region, tag: tag, tableName: tableName, mgoLimit: 1,
          mgoQuery: JSON.stringify({
            bookId: '__index_readiness_probe__', stockKeys: { $in: ['__unused_key__'] }, sortKey: { $lt: 'z' }
          }),
          mgoSort: JSON.stringify([{ key: 'sortKey', direction: -1 }])
        }), deadline)
        if (!probe || !Array.isArray(probe.data)) throw new Error('库存索引查询未返回结果')
      }
      console.log('indexes ready', tableName, wanted.length)
      return { created: missing, skipped: wanted.length - missing.length, existing: state.indexes }
    } catch (error) {
      if (Date.now() >= deadline) throw error
      const delay = Math.min(opts.intervalMs == null ? 1500 : opts.intervalMs, deadline - Date.now())
      await new Promise(function (resolve) { setTimeout(resolve, delay) })
    }
  }
}

async function main() {
  env.loadDotEnv(root)
  env.requirePrivateKey()
  const wx = wxload.loadWxcloud()
  const state = await ensureLogin(wx)
  wx.initCloudAPI(state.appid)
  const db = await resolveDb(wx)
  console.log('env', db.envId, 'region', db.region, 'tag', db.tag)
  await ensureIndexes(wx.api, db)
}

module.exports = {
  COLLECTION: COLLECTION,
  INDEXES: INDEXES,
  keysSignature: keysSignature,
  missingIndexes: missingIndexes,
  ensureIndexes: ensureIndexes,
  resolveDb: resolveDb
}

if (require.main === module) {
  main().catch(function (error) {
    console.error(error.message || error)
    process.exit(1)
  })
}
