const navigation = require('../../utils/ui-navigation')

Page({
  data: { current: 'standard' },
  onShow() { this.setData({ current: navigation.visibleMode() }) },
  choose(e) { navigation.openVersion(e.currentTarget.dataset.mode) }
})
