const register = require('../../pages/shop/controller')

register(function (definition) {
  definition.toggleDataTools = function () { this.setData({ dataToolsOpen: !this.data.dataToolsOpen }) }
  Page(definition)
})
