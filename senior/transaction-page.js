// 核对与完成页由大字版提供，共用控制器在原有业务校验通过后送入本次真实清单。
module.exports = function transactionPage(definition) {
  definition.reviewBooking = function (title, rows) {
    return this.selectComponent('#book-review').review(title, rows)
  }
  definition.bookingDone = function (title, rows, records, showSlip, sourceSaleId) {
    this.selectComponent('#book-review').finish(title, rows, records, showSlip, sourceSaleId)
  }
  ;['submit', 'submitPay', 'submitOpening'].forEach(function (key) {
    const submit = definition[key]
    if (!submit) return
    definition[key] = async function () {
      if (this._bookingPending) return
      this._bookingPending = true
      try { return await submit.apply(this, arguments) }
      finally { this._bookingPending = false }
    }
  })
  Page(definition)
}
