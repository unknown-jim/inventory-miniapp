const register = require('../../pages/customer-detail/controller')

register(function (definition) {
  definition.toggleHistory = function () { this.setData({ historyOpen: !this.data.historyOpen }) }
  require('../transaction-page')(definition)
})
