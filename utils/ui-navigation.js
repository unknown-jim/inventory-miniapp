const MODE_KEY = 'inventory_display_mode'
const SEEN_KEY = 'inventory_display_hint_seen'
const CHOICE_KEY = 'inventory_display_choice'
let switching = null
let reviewingChoice = false
let temporaryMode = ''
let hinted = false

function mode() {
  if (switching && !isCurrentChoice(switching)) switching = null
  if (switching || temporaryMode) return switching ? switching.mode : temporaryMode
  try {
    return wx.getStorageSync(MODE_KEY) === 'senior' ? 'senior' : 'standard'
  } catch (error) {
    return 'standard'
  }
}

function stack() {
  return typeof getCurrentPages === 'function' ? getCurrentPages() : []
}

function currentIsSenior() {
  const pages = stack()
  return !!(pages.length && /^senior\//.test(pages[pages.length - 1].route))
}

// 模式选择页由两版共用。自动打开偏好版本失败时，设置应显示用户正在看的版本。
function visibleMode() {
  const pages = stack()
  for (let i = pages.length - 1; i >= 0; i--) {
    const route = pages[i].route || ''
    if (route && route !== 'senior/display/display') return /^senior\//.test(route) ? 'senior' : 'standard'
  }
  return mode()
}

function destination(url, senior) {
  return senior ? url.replace(/^\/pages\//, '/senior/') : url
}

function navigateTo(options) {
  return wx.navigateTo(Object.assign({}, options, { url: destination(options.url, currentIsSenior()) }))
}

function redirectTo(options) {
  return wx.redirectTo(Object.assign({}, options, { url: destination(options.url, currentIsSenior()) }))
}

function switchTab(options) {
  if (!currentIsSenior()) return wx.switchTab(options)
  return wx.reLaunch(Object.assign({}, options, { url: destination(options.url, true) }))
}

// 保存回执到达后只返回仍在前台的原表单。直达的编辑页没有上一页时打开所属列表。
function returnAfterSave(page, listUrl) {
  setTimeout(function () {
    const pages = stack()
    if (pages[pages.length - 1] !== page) return
    const url = destination(listUrl, currentIsSenior())
    wx.navigateBack({ fail() {
      const current = stack()
      if (current[current.length - 1] === page) wx.reLaunch({ url: url })
    } })
  }, 400)
}

// 页面转场中微信可能返回 reLaunch:fail timeout。只在原页面仍处于栈顶时重试一次。
function launchVersionPage(url, success, fail, choice) {
  const pages = stack()
  const origin = pages[pages.length - 1]
  const target = url.split('?')[0].slice(1)
  function arrived(top) {
    return top && top !== origin && top.route === target &&
      (!choice || !top.options || top.options.displayChoice === choice.id)
  }
  function attempt(retried) {
    wx.reLaunch({
      url: url,
      success: success,
      fail(error) {
        if (choice && !isCurrentChoice(choice)) return
        if (arrived(stack().slice(-1)[0])) return success()
        if (retried || !/timeout/i.test(String(error && error.errMsg))) return fail()
        setTimeout(function () {
          const current = stack()
          const top = current[current.length - 1]
          if (choice && !isCurrentChoice(choice)) return
          if (arrived(top)) return success()
          if (top !== origin) return fail()
          attempt(true)
        }, 500)
      }
    })
  }
  attempt(false)
}

// 两个工作台可能由不同的 JS 上下文注册，路由上的编号只认显式切换写入的那一次。
function storedChoice() {
  try { return wx.getStorageSync(CHOICE_KEY) || '' } catch (error) { return null }
}

function isCurrentChoice(choice) {
  if (switching && switching.id !== choice.id) return false
  const stored = choice.persisted ? storedChoice() : null
  return stored === null ? switching === choice : stored === choice.id
}

function finishChoice(choice, arrived) {
  const current = isCurrentChoice(choice)
  if (switching === choice) switching = null
  if (!current) return
  if (arrived) {
    try {
      wx.setStorageSync(MODE_KEY, choice.mode)
      temporaryMode = ''
    } catch (error) {
      temporaryMode = choice.mode
      wx.showToast({ title: '本机未能记住此次选择', icon: 'none' })
    }
    try { wx.setStorageSync(SEEN_KEY, true) } catch (error) {}
  } else {
    wx.showToast({ title: '切换未完成，可在店铺设置重试', icon: 'none' })
  }
  if (choice.persisted) {
    try { wx.setStorageSync(CHOICE_KEY, '') } catch (error) {}
  }
}

function confirmVersionArrival(next, query) {
  const id = query && query.displayChoice
  if (typeof id !== 'string' || id.indexOf(next + '-') !== 0) return
  if (switching && !isCurrentChoice(switching)) switching = null
  const choice = switching && switching.id === id ? switching : { id: id, mode: next, persisted: true }
  finishChoice(choice, true)
}

function openVersion(next) {
  const current = mode()
  if ((next !== 'standard' && next !== 'senior') || reviewingChoice || switching ||
      (next === current && next === visibleMode())) return
  function open() {
    const id = next + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2)
    const choice = { id: id, mode: next, persisted: false }
    switching = choice
    try {
      wx.setStorageSync(CHOICE_KEY, id)
      choice.persisted = storedChoice() === id
    } catch (error) {}
    const url = destination('/pages/index/index', next === 'senior') + '?displayChoice=' + id
    launchVersionPage(url, () => finishChoice(choice, true), () => finishChoice(choice, false), choice)
  }
  const unsaved = stack().some(function (page) {
    const data = page.data || {}
    return !!(data.renaming || data.newShopName || data.newOpenid || data.newDisplayName ||
      (data.members && data.members.some(item => item.editing && item.editName !== item.displayName)) ||
      data.showPay || data.showOpening || data.qty || data.remark || data.batchQty ||
      (data.cellQtys && Object.values(data.cellQtys).some(Boolean)) || (data.cart && data.cart.length))
  })
  if (!unsaved) return open()
  reviewingChoice = true
  const origin = stack().slice(-1)[0]
  wx.showModal({
    title: '离开未提交的表单？',
    content: '切换后将返回工作台，已填写的内容会丢失。',
    cancelText: '继续填写', confirmText: '放弃并切换',
    success(res) {
      reviewingChoice = false
      if (res.confirm && stack().slice(-1)[0] === origin) open()
    },
    fail() { reviewingChoice = false }
  })
}

function standardPage(name) {
  return function (definition) {
    const load = definition.onLoad
    const ready = definition.onReady
    const show = definition.onShow
    const hide = definition.onHide
    const unload = definition.onUnload
    definition.onLoad = function (query) {
      if (name === 'index') confirmVersionArrival('standard', query)
      if (mode() === 'senior') {
        this._openingPreferred = true
        const params = Object.keys(query || {}).map(function (key) {
          return encodeURIComponent(key) + '=' + encodeURIComponent(query[key])
        }).join('&')
        this._preferredUrl = '/senior/' + name + '/' + name + (params ? '?' + params : '')
        this._preferredQuery = query
      } else if (load) {
        return load.call(this, query)
      }
    }
    definition.onReady = function () {
      if (!this._openingPreferred) { if (ready) return ready.call(this); return }
      launchVersionPage(this._preferredUrl, function () {}, () => {
        this._openingPreferred = false
        if (load) load.call(this, this._preferredQuery)
        if (show) show.call(this)
        if (ready) ready.call(this)
        wx.showToast({ title: '大字版未能打开，请在店铺设置重试', icon: 'none' })
      })
    }
    definition.onShow = function () {
      if (this._openingPreferred) return
      if (name === 'index' && !this.data.displayHint) showHint(this)
      if (show) return show.call(this)
    }
    if (name === 'index') {
      definition.dismissHint = function () {
        clearTimeout(this._hintTimer)
        if (this.data.displayHint) this.setData({ displayHint: false })
      }
      definition.useSenior = function () { this.dismissHint(); openVersion('senior') }
      definition.onHide = function () { this.dismissHint(); if (hide) hide.call(this) }
      definition.onUnload = function () { clearTimeout(this._hintTimer); if (unload) unload.call(this) }
    }
    Page(definition)
  }
}

function showHint(page) {
  if (hinted || typeof wx === 'undefined' || !wx.getStorageSync || !wx.setStorageSync) return
  try {
    if (wx.getStorageSync(SEEN_KEY)) return
    wx.setStorageSync(SEEN_KEY, true)
  } catch (error) {
    return
  }
  hinted = true
  page.setData({ displayHint: true })
  page._hintTimer = setTimeout(function () { page.dismissHint() }, 8000)
  if (page._hintTimer.unref) page._hintTimer.unref()
}

module.exports = { mode, visibleMode, destination, navigateTo, redirectTo, switchTab, returnAfterSave, openVersion, confirmVersionArrival, standardPage }
