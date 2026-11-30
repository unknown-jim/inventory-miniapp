const register = require('../../pages/product-detail/controller')
const navigation = require('../../utils/ui-navigation')

register(function (definition) {
  definition.goProductRecords = function () {
    navigation.navigateTo({ url: '/pages/records/records?keyword=' + encodeURIComponent(this.data.name) })
  }
  definition.goStockTake = function () {
    navigation.navigateTo({ url: '/pages/stock-take/stock-take?id=' + encodeURIComponent(this.data.productId) })
  }
  definition.goConvert = function () {
    navigation.navigateTo({ url: '/pages/convert/convert?id=' + encodeURIComponent(this.data.productId) })
  }
  Page(definition)
})
