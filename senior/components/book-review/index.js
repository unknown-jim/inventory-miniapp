const navigation = require('../../../utils/ui-navigation')
const store = require('../../../utils/store')
const util = require('../../../utils/util')

Component({
  data: { state: '', title: '', rows: [], recordIds: [], showSlip: false, sourceSaleId: '', collectCustomerId: '' },
  lifetimes: {
    detached() { if (this._answer) this.answer(false) }
  },
  methods: {
    review(title, rows, confirmText) {
      if (this._answer || this.data.state === 'saving') return Promise.resolve(false)
      this.setData({ state: 'review', title, rows, confirmText: confirmText || '确认记账' })
      return new Promise(resolve => { this._answer = resolve })
    },
    answer(confirm) {
      const resolve = this._answer
      if (!resolve) return
      this._answer = null
      this.setData({ state: confirm ? 'saving' : '' })
      resolve(confirm)
    },
    endSaving() { if (this.data.state === 'saving') this.setData({ state: '' }) },
    confirm() { this.answer(true) },
    edit() { this.answer(false) },
    async finish(title, rows, records, showSlip, sourceSaleId) {
      const recordIds = (records || []).filter(record => record && record.id).map(record => record.id)
      this.setData({ state: 'done', title, rows, recordIds, showSlip: !!showSlip, sourceSaleId: sourceSaleId || '', collectCustomerId: '' })
      if (!sourceSaleId) {
        const sale = (records || []).find(record => record && record.type === 'out')
        const customer = sale && sale.customerId && store.getCustomer(sale.customerId)
        if (customer && customer.account && customer.account.receivable > 0 && util.remainingSaleDebt(sale) > 0) {
          this.setData({ collectCustomerId: sale.customerId })
        }
        return
      }
      const shopId = store.getShopId()
      try {
        const sale = await store.fetchRecord(sourceSaleId)
        if (shopId === store.getShopId() && this.data.sourceSaleId === sourceSaleId && sale &&
            sale.id === sourceSaleId && sale.type === 'out' && util.remainingSaleDebt(sale) > 0) {
          const customer = sale.customerId && store.getCustomer(sale.customerId)
          if (customer && customer.account && customer.account.receivable > 0) {
            this.setData({ collectCustomerId: sale.customerId })
          }
        }
      } catch (error) {
        // 退货已写成。原单入口仍可使用，只在能确认余欠时显示收款。
      }
    },
    seeReceipt(e) {
      navigation.navigateTo({ url: '/pages/record-edit/record-edit?id=' + encodeURIComponent(e.currentTarget.dataset.id) })
    },
    collect() {
      const id = this.data.collectCustomerId
      if (id) navigation.navigateTo({ url: '/pages/customer-detail/customer-detail?id=' + encodeURIComponent(id) + '&pay=1' })
    },
    home() { wx.reLaunch({ url: '/senior/index/index' }) },
    slip() { this.setData({ state: '' }) }
  }
})
