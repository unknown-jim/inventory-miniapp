const register = require('../../pages/category-edit/controller')
const withActionReceipt = require('../action-receipt-page')

register(definition => Page(withActionReceipt(definition)))
