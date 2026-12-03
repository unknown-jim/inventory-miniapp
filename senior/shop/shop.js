const register = require('../../pages/shop/controller')
const withActionReceipt = require('../action-receipt-page')

register(function (definition) {
  definition.toggleDataTools = function () { this.setData({ dataToolsOpen: !this.data.dataToolsOpen }) }
  Page(withActionReceipt(definition))
})
