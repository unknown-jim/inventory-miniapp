const store = require('../../../utils/store')

Component({
  properties: {
    title: { type: String, value: '' },
    detail: { type: String, value: '' },
    retryable: { type: Boolean, value: false }
  },
  data: { shopName: '' },
  lifetimes: {
    attached() { this.setData({ shopName: store.getShopName() || '' }) }
  },
  methods: {
    retry() { this.triggerEvent('retry') },
    home() { wx.reLaunch({ url: '/senior/index/index' }) }
  }
})
