const crypto = require('crypto')

function digest(text) {
  return crypto.createHash('sha256').update(text).digest('hex')
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (!value || typeof value !== 'object') return value
  const sorted = Object.create(null)
  Object.keys(value).sort().forEach(function (key) { sorted[key] = canonical(value[key]) })
  return sorted
}

// Scope is authoritative on the server. Including the restore stamp also fences off
// a delayed first delivery after a clear followed by restoration of the same book.
function receiptFor(action, payload, submission, shopId, book, openid) {
  if (!submission || !/^[a-zA-Z0-9_-]{8,80}$/.test(submission.id || '')) {
    throw new Error('提交标识无效，请重新核对')
  }
  if (submission.shopId !== shopId || submission.bookId !== book.bookId ||
      submission.generation !== Number(book.lastRestoredClearAt || 0)) {
    throw new Error('店铺或账套已变更，请重新核对后提交')
  }
  return {
    id: digest(JSON.stringify([shopId, book.bookId, submission.generation, openid, submission.id])),
    signature: digest(JSON.stringify([action, canonical(payload)]))
  }
}

function isExtended(action, payload, record) {
  if (action === 'addProcess' || (action === 'addPurchase' && Array.isArray(payload.items))) return true
  if (action !== 'updateRecord' && action !== 'deleteRecord') return false
  return !!record && ((record.type === 'in' &&
    (record.purchaseKind === 'items' || (record.lines || []).length > 1 || Array.isArray(payload.items))) ||
    (record.type === 'convert' && record.convertKind === 'process'))
}

function protectedAction(action) {
  return ['addSale', 'addPurchase', 'addProcess', 'addPayment', 'addOpening', 'addReturn',
    'addConvert', 'addAdjust', 'updateRecord', 'deleteRecord'].indexOf(action) >= 0
}

module.exports = { receiptFor: receiptFor, isExtended: isExtended, protectedAction: protectedAction }
