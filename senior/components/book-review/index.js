const navigation = require('../../../utils/ui-navigation')

Component({
  data: { state: '', title: '', rows: [], recordIds: [], showSlip: false },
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
    finish(title, rows, records, showSlip) {
      const recordIds = (records || []).filter(record => record && record.id).map(record => record.id)
      this.setData({ state: 'done', title, rows, recordIds, showSlip: !!showSlip })
    },
    seeReceipt(e) {
      navigation.navigateTo({ url: '/pages/record-edit/record-edit?id=' + encodeURIComponent(e.currentTarget.dataset.id) })
    },
    home() { wx.reLaunch({ url: '/senior/index/index' }) },
    slip() { this.setData({ state: '' }) }
  }
})
