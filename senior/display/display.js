const navigation = require('../../utils/ui-navigation')

Page({
  data: { current: 'standard' },
  onShow() { this.setData({ current: navigation.mode() }) },
  choose(e) { navigation.openVersion(e.currentTarget.dataset.mode) }
})
