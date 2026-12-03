const register = require('../../pages/sale/controller')
const transactionPage = require('../transaction-page')

register(function (definition) {
  const show = definition.onShow
  definition.onShow = async function () {
    await show.call(this)
    if (!this._saleOpened && !this.data.pageLoading && !this.data.loadErrorText) {
      this._saleOpened = true
      this.setData({ editingLine: !!this.data.productId })
    }
  }
  const pick = definition.onPick
  definition.onPick = function (e) {
    pick.call(this, e)
    this.setData({ editingLine: true })
  }
  const add = definition.addCart
  definition.addCart = function () {
    const before = this.data.cart
    add.call(this)
    if (before !== this.data.cart) this.setData({ editingLine: false })
  }
  definition.leaveLine = function () {
    const discard = () => {
      this.setData({ editingLine: false, qty: '', batchQty: '', cellQtys: {} })
      this.applySettle(this.linePatch(this.data.cart))
    }
    if (!this.data.qty && !Object.values(this.data.cellQtys || {}).some(Boolean)) return discard()
    wx.showModal({ title: '放弃这一行？', content: '已加入清单的商品会保留。', confirmText: '放弃本行',
      success(res) { if (res.confirm) discard() } })
  }
  const confirmPaid = definition.confirmPaid
  definition.confirmPaid = function () {
    if (this.data.paidBlocked) return
    confirmPaid.call(this)
    return this.submit()
  }
  transactionPage(definition)
})
