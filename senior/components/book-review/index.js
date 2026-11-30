const navigation = require('../../../utils/ui-navigation')
const store = require('../../../utils/store')
const util = require('../../../utils/util')

Component({
  data: { state: '', title: '', rows: [], recordIds: [], showSlip: false, sourceSaleId: '', collectCustomerId: '' },
  lifetimes: {
    detached() { if (this._answer) this.answer(false) }
  },
  methods: {
    review(title, rows) {
      if (this._answer) return Promise.resolve(false)
      this.setData({ state: 'review', title, rows })
      return new Promise(resolve => { this._answer = resolve })
    },
    answer(confirm) {
      const resolve = this._answer
      this._answer = null
      this.setData({ state: '' })
      if (resolve) resolve(confirm)
    },
    confirm() { this.answer(true) },
    edit() { this.answer(false) },
    async finish(title, rows, records, showSlip, sourceSaleId) {
      const recordIds = (records || []).filter(record => record && record.id).map(record => record.id)
      this.setData({ state: 'done', title, rows, recordIds, showSlip: !!showSlip, sourceSaleId: sourceSaleId || '', collectCustomerId: '' })
      if (!sourceSaleId) return
      const shopId = store.getShopId()
      try {
        const sale = await store.fetchRecord(sourceSaleId)
        if (shopId === store.getShopId() && this.data.sourceSaleId === sourceSaleId && sale &&
            sale.id === sourceSaleId && sale.type === 'out' && util.remainingSaleDebt(sale) > 0) {
          this.setData({ collectCustomerId: sale.customerId || '' })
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
