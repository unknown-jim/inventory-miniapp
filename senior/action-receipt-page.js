const store = require('../utils/store')

// 成功回执只在原操作所在店显示。实体已删除的编辑页只能回到仍存在的目的页。
module.exports = function withActionReceipt(definition) {
  const onShow = definition.onShow
  definition.data.actionReceipt = null
  definition.onShow = function () {
    if (this.data.actionReceipt && this.receiptShop !== store.getShopId()) this.setData({ actionReceipt: null })
    if (onShow) return onShow.call(this)
  }
  definition.showActionReceipt = function (title, body, button, url, id) {
    this.leavingReceipt = null
    this.receiptShop = store.getShopId()
    this.setData({ actionReceipt: { title, body, button, url: url || '', id: id || '' } })
    if (typeof wx.pageScrollTo === 'function') wx.pageScrollTo({ scrollTop: 0, duration: 0 })
  }
  definition.finishActionReceipt = function () {
    const receipt = this.data.actionReceipt
    if (!receipt || this.leavingReceipt || this.receiptShop !== store.getShopId()) return
    if (!receipt.url) {
      this.setData({ actionReceipt: null })
      return
    }
    const pages = getCurrentPages()
    if (pages[pages.length - 1] !== this) return
    const previous = pages[pages.length - 2]
    const destination = receipt.url.split('?')[0].slice(1)
    const attempt = {}
    this.leavingReceipt = attempt
    const release = () => { if (this.leavingReceipt === attempt) this.leavingReceipt = null }
    const isHere = () => this.leavingReceipt === attempt && this.data.actionReceipt === receipt &&
      this.receiptShop === store.getShopId() && getCurrentPages().slice(-1)[0] === this
    // 成功回调有时早于实际退栈。挡住转场中的连点，同时允许留在回执的人再次操作。
    const success = () => setTimeout(release, 400)
    const failed = () => {
      if (isHere()) wx.showToast({ title: '未能打开，请重试', icon: 'none' })
      release()
    }
    const replace = () => {
      if (!isHere()) { release(); return }
      wx.redirectTo({ url: receipt.url, success, fail: failed })
    }
    if (previous && previous.route === destination && (!receipt.id || previous.data.productId === receipt.id)) {
      wx.navigateBack({ success, fail: replace })
    } else replace()
  }
  return definition
}
