const register = require('../../pages/index/controller')
const navigation = require('../../utils/ui-navigation')

register(function (definition) {
  const load = definition.onLoad
  definition.onLoad = function (query) {
    navigation.confirmVersionArrival('senior', query)
    if (load) return load.call(this, query)
  }
  definition.goProducts = function () { navigation.navigateTo({ url: '/pages/products/products' }) }
  definition.goCustomers = function () { navigation.navigateTo({ url: '/pages/customers/customers' }) }
  definition.goRecords = function () { navigation.navigateTo({ url: '/pages/records/records' }) }
  definition.startTask = function (e) {
    const task = e.currentTarget.dataset.task
    if (task === 'sale' || task === 'purchase') {
      return navigation.navigateTo({ url: '/pages/' + task + '/' + task })
    }
    this.setData({ showRecordSheet: true }, () => {
      const sheet = this.selectComponent('#record-sheet')
      if (task === 'pay') sheet.openCustomerPicker()
      if (task === 'return') sheet.openOrderPicker()
    })
  }
  Page(definition)
})
