const MODE_KEY = 'inventory_display_mode'
const SEEN_KEY = 'inventory_display_hint_seen'
let switchingTo = ''
let hinted = false

function mode() {
  if (switchingTo) return switchingTo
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

function openVersion(next) {
  if (switchingTo || next === mode()) return
  function open() {
    switchingTo = next
    wx.reLaunch({
      url: destination('/pages/index/index', next === 'senior'),
      success() {
        try {
          wx.setStorageSync(MODE_KEY, next)
          wx.setStorageSync(SEEN_KEY, true)
        } catch (error) {
          wx.showToast({ title: '本机未能记住此次选择', icon: 'none' })
        }
      },
      fail() {
        wx.showToast({ title: '切换未完成，请重试', icon: 'none' })
      },
      complete() { switchingTo = '' }
    })
  }
  const unsaved = stack().some(function (page) {
    const data = page.data || {}
    return !!(data.renaming || data.newShopName || data.showPay || data.showOpening ||
      data.qty || data.remark || (data.cart && data.cart.length))
  })
  if (!unsaved) return open()
  wx.showModal({
    title: '离开未提交的表单？',
    content: '切换后将返回工作台，已填写的内容会丢失。',
    confirmText: '确认切换',
    success(res) { if (res.confirm) open() }
  })
}

function standardPage(name) {
  return function (definition) {
    const load = definition.onLoad
    const show = definition.onShow
    const hide = definition.onHide
    const unload = definition.onUnload
    definition.onLoad = function (query) {
      if (mode() === 'senior') {
        this._openingPreferred = true
        const params = Object.keys(query || {}).map(function (key) {
          return encodeURIComponent(key) + '=' + encodeURIComponent(query[key])
        }).join('&')
        wx.reLaunch({
          url: '/senior/' + name + '/' + name + (params ? '?' + params : ''),
          fail: () => {
            this._openingPreferred = false
            if (load) load.call(this, query)
            if (show) show.call(this)
            wx.showToast({ title: '大字版未能打开，请在店铺设置重试', icon: 'none' })
          }
        })
      } else if (load) {
        return load.call(this, query)
      }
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

module.exports = { mode, destination, navigateTo, redirectTo, switchTab, openVersion, standardPage }
