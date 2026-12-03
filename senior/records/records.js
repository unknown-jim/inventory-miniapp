const register = require('../../pages/records/controller')

register(function (definition) {
  definition.toggleTypes = function () { this.setData({ showTypes: !this.data.showTypes }) }
  const setType = definition.setType
  definition.setType = function (e) {
    this.setData({ showTypes: false })
    return setType.call(this, e)
  }
  Page(definition)
})
