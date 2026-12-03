const register = require('../../pages/product-edit/controller')
const withActionReceipt = require('../action-receipt-page')

register(definition => Page(withActionReceipt(definition)))
