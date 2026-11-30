const register = require('../../pages/records/controller')

register(function (definition) {
  definition.toggleTypes = function () { this.setData({ showTypes: !this.data.showTypes }) }
  const setType = definition.setType
  definition.setType = function (e) {
    const selected = this.data.typeOptions.find(item => item.key === e.currentTarget.dataset.type)
    this.setData({ activeTypeLabel: selected && selected.label, showTypes: false })
    return setType.call(this, e)
  }
  Page(definition)
})
