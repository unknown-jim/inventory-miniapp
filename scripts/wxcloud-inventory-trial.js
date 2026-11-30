const path = require('path')
const env = require('./wxcloud-env')
const indexes = require('./wxcloud-ensure-indexes')
const wxload = require('./wxcloud-load-cli')

const FLAG = 'inventory-extensions'

async function readDocument(api, db, table, id) {
  const res = await api.flexdbQuery({ region: db.region, tag: db.tag, tableName: table,
    mgoQuery: JSON.stringify({ _id: id }), mgoLimit: 1 })
  if (!res || !Array.isArray(res.data)) throw new Error('未能读取 ' + table)
  const doc = res.data[0]
  return typeof doc === 'string' ? JSON.parse(doc) : doc || null
}

async function configure(api, db, action, shopId) {
  if (['--status', '--enable', '--disable'].indexOf(action) < 0 ||
      (action !== '--status' && !/^[a-zA-Z0-9_-]{1,80}$/.test(shopId || ''))) {
    throw new Error('用法：node scripts/wxcloud-inventory-trial.js --status 或 --enable/--disable <测试店ID>')
  }
  const current = await readDocument(api, db, 'platform_config', FLAG)
  if (current && !Array.isArray(current.shopIds)) throw new Error('现有试用配置格式不正确')
  const ids = current ? current.shopIds : []
  if (action === '--status') return ids
  if (ids.some(function (id) { return id !== shopId })) {
    throw new Error('现有白名单包含其他店铺，请先核对')
  }
  const desired = action === '--enable' ? [shopId] : []
  if (desired.length && !await readDocument(api, db, 'shops', shopId)) {
    throw new Error('指定环境查不到测试店，请核对环境')
  }
  if (JSON.stringify(desired) === JSON.stringify(ids)) return ids
  const doc = { _id: FLAG, shopIds: desired, updatedAt: Date.now() }
  await api.flexdbPutItem({ region: db.region, tag: db.tag, tableName: 'platform_config',
    mgoDocs: [JSON.stringify(doc)] })
  const saved = await readDocument(api, db, 'platform_config', FLAG)
  if (!saved || JSON.stringify(saved.shopIds) !== JSON.stringify(desired)) {
    throw new Error('库存功能试用开关回读校验失败')
  }
  return saved.shopIds
}

async function main() {
  const root = path.join(__dirname, '..')
  env.loadDotEnv(root)
  const wx = wxload.loadWxcloud()
  const state = await wx.readLoginState()
  if (!state || state.appid !== env.readAppId(root)) {
    throw new Error('请先用本项目的 AppID 执行 node scripts/wxcloud-login.js')
  }
  wx.initCloudAPI(state.appid)
  const db = await indexes.resolveDb(wx)
  const shops = await configure(wx.api, db, process.argv[2] || '--status', process.argv[3])
  console.log('云环境', db.envId, '库存试用店', JSON.stringify(shops))
}

module.exports = { configure: configure }

if (require.main === module) main().catch(function (error) {
  console.error(error.message || error)
  process.exitCode = 1
})
