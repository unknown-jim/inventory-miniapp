const register = require('../../pages/members/controller')
const withActionReceipt = require('../action-receipt-page')

register(definition => Page(withActionReceipt(definition)))
