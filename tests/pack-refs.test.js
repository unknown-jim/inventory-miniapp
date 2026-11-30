const assert = require('assert')
const fs = require('fs')
const path = require('path')

const root = path.join(__dirname, '..')

function readJson(rel) {
  return JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'))
}

function walkDir(dir, out) {
  fs.readdirSync(dir, { withFileTypes: true }).forEach(function (entry) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      walkDir(full, out)
      return
    }
    out.push(full)
  })
}

function collectSources() {
  const files = []
  ;['pages', 'senior', 'utils', 'styles', 'components'].forEach(function (dir) {
    const full = path.join(root, dir)
    if (fs.existsSync(full)) walkDir(full, files)
  })
  ;['app.js', 'app.wxss', 'app.json'].forEach(function (name) {
    const full = path.join(root, name)
    if (fs.existsSync(full)) files.push(full)
  })
  return files
}

function normalizeRel(rel) {
  return String(rel || '').replace(/\\/g, '/').replace(/^\.\//, '')
}

function toProjectRel(absPath) {
  return normalizeRel(path.relative(root, absPath))
}

function includeSet(packOptions) {
  const include = (packOptions && packOptions.include) || []
  const set = {}
  include.forEach(function (item) {
    const value = typeof item === 'string' ? item : item.value
    set[normalizeRel(value)] = true
  })
  return set
}

function appPageJsSet(appJson) {
  const set = {}
  ;(appJson.pages || []).forEach(function (page) {
    set[normalizeRel(page + '.js')] = true
  })
  const tabList = appJson.tabBar && appJson.tabBar.list ? appJson.tabBar.list : []
  tabList.forEach(function (item) {
    if (item.pagePath) set[normalizeRel(item.pagePath + '.js')] = true
  })
  return set
}

function isRelativeRequire(spec) {
  return spec.indexOf('./') === 0 || spec.indexOf('../') === 0
}

function resolveRequire(fromFile, spec) {
  const target = path.resolve(path.dirname(fromFile), spec)
  if (fs.existsSync(target) && fs.statSync(target).isFile()) return target
  if (!path.extname(target) && fs.existsSync(target + '.js')) return target + '.js'
  return target
}

function resolveAsset(fromFile, spec) {
  const trimmed = String(spec || '').trim()
  if (!trimmed) return null
  if (trimmed.charAt(0) === '/') return path.join(root, trimmed.slice(1))
  return path.resolve(path.dirname(fromFile), trimmed)
}

function extractQuoted(src, re) {
  const out = []
  let match
  while ((match = re.exec(src))) out.push(match[2])
  return out
}

function mustPackInclude(rel) {
  return (
    rel.indexOf('utils/') === 0 ||
    rel.indexOf('pages/') === 0 ||
    rel.indexOf('styles/') === 0 ||
    rel.indexOf('components/') === 0
  )
}

function listImmediateDirs(rel) {
  const full = path.join(root, rel)
  if (!fs.existsSync(full)) return []
  return fs.readdirSync(full, { withFileTypes: true })
    .filter(function (entry) {
      return entry.isDirectory()
    })
    .map(function (entry) {
      return entry.name
    })
}

function resolveComponentBase(fromFile, spec) {
  const trimmed = String(spec || '').trim()
  if (!trimmed) return null
  if (trimmed.charAt(0) === '/') return path.join(root, trimmed.slice(1))
  return path.resolve(path.dirname(fromFile), trimmed)
}

const project = readJson('project.config.json')
const appJson = readJson('app.json')
const included = includeSet(project.packOptions)
const appPages = appPageJsSet(appJson)
const missingFiles = []
const missingInclude = []

collectSources().forEach(function (file) {
  const ext = path.extname(file)
  const src = fs.readFileSync(file, 'utf8')
  const fromRel = toProjectRel(file)
  const refs = []

  if (ext === '.js') {
    extractQuoted(src, /require\s*\(\s*(['"])([^'"]+)\1\s*\)/g).forEach(function (spec) {
      if (!isRelativeRequire(spec)) return
      refs.push({ kind: 'require', spec: spec, abs: resolveRequire(file, spec) })
    })
  } else if (ext === '.wxss') {
    extractQuoted(src, /@import\s+(['"])([^'"]+)\1\s*;/g).forEach(function (spec) {
      refs.push({ kind: 'import', spec: spec, abs: resolveAsset(file, spec) })
    })
  } else if (ext === '.wxml') {
    const wxmlRe = /<(include|import)\s+[^>]*src\s*=\s*(['"])([^'"]+)\2/g
    let match
    while ((match = wxmlRe.exec(src))) {
      refs.push({ kind: 'wxml', spec: match[3], abs: resolveAsset(file, match[3]) })
    }
  }

  refs.forEach(function (ref) {
    if (!ref.abs || !fs.existsSync(ref.abs) || !fs.statSync(ref.abs).isFile()) {
      missingFiles.push(fromRel + ' -> ' + ref.spec)
      return
    }
    const rel = toProjectRel(ref.abs)
    if (ref.kind === 'require') {
      if (!mustPackInclude(rel)) return
      if (appPages[rel]) return
    }
    if (!included[rel]) missingInclude.push(fromRel + ' -> ' + rel)
  })
})

assert.strictEqual(missingFiles.length, 0, 'referenced file missing on disk:\n' + missingFiles.join('\n'))
assert.strictEqual(missingInclude.length, 0, 'referenced file not in packOptions.include:\n' + missingInclude.join('\n'))

const tabList = appJson.tabBar && appJson.tabBar.list ? appJson.tabBar.list : []
assert.strictEqual(tabList.length, 4, 'tabBar should have 4 items')
assert.deepStrictEqual(
  tabList.map(function (item) { return item.text }),
  ['看板', '商品', '流水', '客户']
)
assert.deepStrictEqual(
  tabList.map(function (item) { return item.pagePath }),
  [
    'pages/index/index',
    'pages/products/products',
    'pages/records/records',
    'pages/customers/customers'
  ]
)
tabList.forEach(function (item) {
  assert.ok(item.iconPath && fs.existsSync(path.join(root, item.iconPath)), 'missing tab icon: ' + item.iconPath)
  assert.ok(
    item.selectedIconPath && fs.existsSync(path.join(root, item.selectedIconPath)),
    'missing selected tab icon: ' + item.selectedIconPath
  )
})

// --- 原生外壳的颜色 -------------------------------------------------------
// 这一组守的是 WXSS 够不着的地方：导航栏、tabBar 的文字色、以及 tabBar 图标
// **像素本身**。它们只在 app.json 和 PNG 里，A1（主题绑 token）当时把整个
// app.json 划出了范围，A3（tabBar 5→4）沿用旧图标画法并登记为「不足」，于是
// 13 个批次逐个把它标成「原生外壳，实现侧不动」跳过——直到真机上看见「顶部
// 还是绿的、tab 图标还是绿的」才发现。没有断言守着，它就会再漏一次。
const BRAND_TEAL = [0x0F, 0x76, 0x6E]     // 旧品牌青绿，主行动改黑后全站不该再有
// 图标是从稿的矢量导出后按 alpha 蒙版整体上色的，所以**每一个非透明像素都应当是同一个 RGB**。
// 这一条比「主色对不对」严格得多，而且必须严格：上一轮只查主色，结果 people 那两张
// 带抗锯齿的图里 111 种残留色（#0F756E 等青绿边缘）绿着通过了——按精确颜色做替换时，
// 边缘过渡像素一个都不会被命中。「主色对」不等于「没有旧色残留」。
// 稿的裁定：**图标与它同态的标签同色**。所以这里不写第二遍字面量，直接从 app.json 解出来——
// 写两遍就会各自漂移：以后有人改了 tabBar.color 并顺手改掉那一条断言，图标这条不会红。
//
// 这里原来断言 #A3A3A3，还注着「是稿自己就分开的：图标比标签浅一档」——那是把稿的现状当成了
// 稿的意图。真相是稿的 off 标签早已迁到 text/muted，off 图标被漏在 neutral/400 上没跟着走，
// 于是真机上未选中的图标比它正下方的自家标签浅一档。判据正是 on 态：on 图标 #171717 与
// selectedColor #171717 分毫不差，可见规则本就是「图标 == 标签」，off 态只是漏了。
// 2026-09-02 已把稿上四个 off 图标改绑 text/muted（并给该变量补 STROKE scope）后同步此处。
// 教训：看见两个值不一样时，先问「稿是这么想的，还是稿漏了」，别急着把差异写成依据。
function rgbOfHex(hex, what) {
  assert.ok(/^#[0-9A-Fa-f]{6}$/.test(hex),
    what + ' 必须是 6 位十六进制（实为 ' + JSON.stringify(hex) + '）——'
      + 'tab 图标的期望色由它推导，写法变了这里就该红，不要静默放过')
  return [1, 3, 5].map(function (i) { return parseInt(hex.slice(i, i + 2), 16) })
}
const TAB_ICON_ON = rgbOfHex(appJson.tabBar.selectedColor, 'tabBar.selectedColor')
const TAB_ICON_OFF = rgbOfHex(appJson.tabBar.color, 'tabBar.color')

assert.strictEqual(appJson.window.navigationBarBackgroundColor, '#FFFFFF',
  '导航栏底色要跟稿的 navbar/自定义（4:69 绑 3:13 = 白）一致，不要回退成品牌青绿')
assert.strictEqual(appJson.window.navigationBarTextStyle, 'black',
  '白底导航栏的标题必须是 black；留成 white 会得到白底白字')
assert.strictEqual(appJson.tabBar.selectedColor, '#171717',
  'tabBar 选中态跟稿 3:23 一致。裁定「tabBar 不上品牌色」见 docs/design-file.md')
assert.strictEqual(appJson.tabBar.color, '#6F6F6F',
  'tabBar 未选中态是 text/muted 在白底上的合成值')

// 只认 8 位 RGBA、非隔行、单/多 IDAT —— 本仓库四组 tab 图标都是这个形状。
// 形状变了就抛，不要静默跳过：静默跳过的颜色检查等于没有检查。
function colorsOf(rel) {
  const buf = fs.readFileSync(path.join(root, rel))
  assert.strictEqual(buf[24], 8, rel + ' 不是 8 位深，颜色检查失效')
  assert.strictEqual(buf[25], 6, rel + ' 不是 RGBA（colorType 6），颜色检查失效')
  assert.strictEqual(buf[28], 0, rel + ' 是隔行 PNG，本解码器不支持')
  const width = buf.readUInt32BE(16)
  const height = buf.readUInt32BE(20)
  const parts = []
  let off = 8
  while (off < buf.length) {
    const len = buf.readUInt32BE(off)
    if (buf.toString('ascii', off + 4, off + 8) === 'IDAT') parts.push(buf.slice(off + 8, off + 8 + len))
    off += 12 + len
  }
  const raw = require('zlib').inflateSync(Buffer.concat(parts))
  const bpp = 4
  const stride = width * bpp
  const out = Buffer.alloc(height * stride)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    const line = raw.slice(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride)
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[y * stride + x - bpp] : 0
      const b = y > 0 ? out[(y - 1) * stride + x] : 0
      const c = (x >= bpp && y > 0) ? out[(y - 1) * stride + x - bpp] : 0
      let v = line[x]
      if (filter === 1) v += a
      else if (filter === 2) v += b
      else if (filter === 3) v += (a + b) >> 1
      else if (filter === 4) {
        const p = a + b - c
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
        v += (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c)
      } else if (filter !== 0) throw new Error(rel + ' 未知 PNG filter ' + filter)
      out[y * stride + x] = v & 0xFF
    }
  }
  // 返回**全部**非透明 RGB 及其像素数，不是只返回主色 —— 判断留给调用方。
  const tally = new Map()
  for (let i = 0; i < out.length; i += bpp) {
    if (out[i + 3] === 0) continue
    const key = out[i] + ',' + out[i + 1] + ',' + out[i + 2]
    tally.set(key, (tally.get(key) || 0) + 1)
  }
  return tally
}

tabList.forEach(function (item) {
  ;[[item.selectedIconPath, TAB_ICON_ON, '选中'], [item.iconPath, TAB_ICON_OFF, '未选中']].forEach(function (pair) {
    const tally = colorsOf(pair[0])
    const seen = Array.from(tally.keys())
    const want = pair[1].join(',')
    // 严格：**每一个非透明像素**都必须是这一个 RGB。抗锯齿由 alpha 承担，不由颜色承担。
    assert.deepStrictEqual(seen, [want],
      pair[0] + '（' + pair[2] + '态）应当只含 rgb(' + pair[1] + ') 一种颜色（抗锯齿走 alpha），'
        + '实测 ' + seen.length + ' 种：' + seen.slice(0, 6).join(' | '))
    assert.ok(seen.indexOf(BRAND_TEAL.join(',')) < 0, pair[0] + ' 还残留旧的品牌青绿')
  })
})

// tabBar 5→4（A3 批）：进货、销售撤出一级导航，改由看板「记一笔」+ 流水页 FAB 承载。
// 它们**不再是 tab 页**，但**必须仍在 pages 数组里**（AGENTS.md：不要顺手挪进分包）。
// 这两条一起钉：只钉前者，有人把页面删了不会红；只钉后者，有人把 tab 加回来不会红。
;['pages/purchase/purchase', 'pages/sale/sale'].forEach(function (page) {
  assert.ok(
    (appJson.pages || []).indexOf(page) >= 0,
    page + ' 必须留在 app.json 的 pages 数组里（撤出 tabBar 不等于挪出主包）'
  )
  assert.ok(
    !tabList.some(function (item) { return item.pagePath === page }),
    page + ' 已在 A3 批撤出 tabBar，不要加回 tabBar.list'
  )
})

listImmediateDirs('pages').forEach(function (name) {
  const registered = (appJson.pages || []).some(function (page) {
    return page === 'pages/' + name + '/' + name || page.indexOf('pages/' + name + '/') === 0
  })
  assert.ok(registered, 'pages/' + name + ' is not in app.json; code quality flags unused page files')
})

assert.ok(!fs.existsSync(path.join(root, 'pages/common')), 'do not keep include fragments in pages/common')
assert.ok(!fs.existsSync(path.join(root, 'styles/slip.wxss')), 'slip overlay styles belong in components/slip-overlay')
assert.ok(!included['styles/slip.wxss'], 'packOptions.include should not list styles/slip.wxss')
assert.ok(!included['pages/common/slip-overlay.wxml'], 'packOptions.include should not list slip-overlay.wxml')
assert.ok(!included['pages/common/page-loading.wxml'], 'packOptions.include should not list page-loading.wxml')

const includeHits = []
const unusedDecls = []
const missingComponentFiles = []
const usedComponents = {}
const pageJsonFiles = []
walkDir(path.join(root, 'pages'), pageJsonFiles)
walkDir(path.join(root, 'senior'), pageJsonFiles)
pageJsonFiles.forEach(function (file) {
  if (path.extname(file) !== '.json') return
  const json = JSON.parse(fs.readFileSync(file, 'utf8'))
  const wxmlPath = file.replace(/\.json$/, '.wxml')
  const wxml = fs.existsSync(wxmlPath) ? fs.readFileSync(wxmlPath, 'utf8') : ''
  if (/<(include|import)\b/.test(wxml)) includeHits.push(toProjectRel(wxmlPath))
  const placeholders = json.componentPlaceholder || {}
  assert.ok(!placeholders['page-loading'], toProjectRel(file) + ' should not placeholder first-screen page-loading')
  const comps = json.usingComponents || {}
  Object.keys(comps).forEach(function (tag) {
    if (wxml.indexOf('<' + tag) < 0) {
      unusedDecls.push(toProjectRel(file) + ' unused usingComponents.' + tag)
    }
    const base = resolveComponentBase(file, comps[tag])
    const rel = toProjectRel(base)
    usedComponents[rel] = true
    ;['.js', '.json', '.wxml', '.wxss'].forEach(function (ext) {
      if (!fs.existsSync(base + ext)) missingComponentFiles.push(rel + ext)
    })
    if (fs.existsSync(base + '.json')) {
      const compJson = JSON.parse(fs.readFileSync(base + '.json', 'utf8'))
      assert.strictEqual(compJson.component, true, rel + ' should set component: true')
    }
  })
})

if (fs.existsSync(path.join(root, 'components'))) {
  const componentFiles = []
  walkDir(path.join(root, 'components'), componentFiles)
  componentFiles.forEach(function (file) {
    if (path.extname(file) === '.wxml' && /<(include|import)\b/.test(fs.readFileSync(file, 'utf8'))) {
      includeHits.push(toProjectRel(file))
    }
  })
}

assert.strictEqual(
  includeHits.length,
  0,
  'WXML include/import is invisible to the unused-file scan:\n' + includeHits.join('\n')
)
assert.strictEqual(unusedDecls.length, 0, unusedDecls.join('\n'))
assert.strictEqual(missingComponentFiles.length, 0, 'component file missing:\n' + missingComponentFiles.join('\n'))

const unusedComponentDirs = []
listImmediateDirs('components').forEach(function (name) {
  const rel = 'components/' + name + '/index'
  if (!usedComponents[rel]) unusedComponentDirs.push(rel)
})
assert.strictEqual(unusedComponentDirs.length, 0, 'unreferenced component:\n' + unusedComponentDirs.join('\n'))
assert.ok(usedComponents['components/page-loading/index'], 'page-loading should be declared on a page')
assert.ok(usedComponents['components/slip-overlay/index'], 'slip-overlay should be declared on a page')

// cloudbaserc.json 里的资源配置是 cloudfunctions/ledger/config.json 的**重复定义**。
// 本仓没有任何代码读 cloudbaserc.json——部署脚本读的是 config.json（wxcloud-deploy-ledger.js:15）——
// 但开发者工具的云开发面板和 tcb 系工具读它。两份不一致时，从那条路部署一次就把函数打回旧值。
// 这不是假设：wxcloud-deploy-ledger.js:10 记着同一个覆盖真的发生过一次（当时那份写死在
// 部署脚本里），代价是 migrateRecords 当场超时，而**部署日志里看不出发生过覆盖**。
// 2026-09-06 实测：config.json 与线上都是 60/512，cloudbaserc.json 还停在 20/256。
//
// 这条钉子盖不到的：它只比 timeout 和 memorySize 两个键，不比 runtime / handler /
// installDependency（那几个两份现在恰好一致，但没人守）；也不验线上实际是什么。
const fnConfig = readJson('cloudfunctions/ledger/config.json')
const baseRc = readJson('cloudbaserc.json')
const baseLedger = (baseRc.functions || []).find(function (item) { return item.name === 'ledger' })
assert.ok(baseLedger, 'cloudbaserc.json 里应当有名为 ledger 的函数条目')
;['timeout', 'memorySize'].forEach(function (key) {
  assert.strictEqual(baseLedger[key], fnConfig[key],
    'cloudbaserc.json 的 ' + key + '（' + baseLedger[key] + '）应当等于 '
      + 'cloudfunctions/ledger/config.json 的（' + fnConfig[key] + '）——两份不一致时，'
      + '从开发者工具/tcb 那条路部署一次就会把线上打回 cloudbaserc 里这个值')
})

console.log('pack-refs: ' + Object.keys(included).length + ' include entries ok')
