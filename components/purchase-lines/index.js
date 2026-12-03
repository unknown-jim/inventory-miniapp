const inventory = require('../../utils/inventory')
const store = require('../../utils/store')
const util = require('../../utils/util')
const navigation = require('../../utils/ui-navigation')

function rowTotals(lines) {
  const qty = inventory.round2(lines.reduce(function (sum, line) { return sum + Number(line.qty) }, 0))
  const amount = inventory.round2(lines.reduce(function (sum, line) { return sum + line.amount }, 0))
  return { lines: lines, totalQty: qty, totalAmount: util.money(amount) }
}

function emptyLine() {
  return {
    editingId: '', productId: '', productName: '', options: [], targetKey: '',
    qty: '', unitPrice: '', priceTouched: false, choosing: false, keyword: '', choices: []
  }
}

Component({
  options: { addGlobalClass: true },
  properties: { initialProduct: String, initialLine: Object, large: Boolean },
  observers: {
    initialProduct(id) {
      if (id && !this.data.productId && !this.data.lines.length && this.data.stage === 'edit') this.selectProduct(id)
    }
  },
  data: Object.assign(emptyLine(), {
    lines: [], totalQty: 0, totalAmount: '0.00', remark: '', stage: 'edit',
    submitting: false, recordId: '', finishedAmount: '', finishedQty: 0
  }),
  lifetimes: {
    attached() {
      this._draftBook = store.createSubmission()
      this._storageKey = 'inv_purchase_review_' + this._draftBook.shopId
      const saved = wx.getStorageSync(this._storageKey)
      if (saved && saved.submission && saved.submission.bookId === this._draftBook.bookId &&
          saved.submission.generation === this._draftBook.generation && Array.isArray(saved.lines) && saved.lines.length) {
        this._submission = saved.submission
        this._signature = saved.signature
        this.setData(Object.assign(rowTotals(saved.lines), { remark: saved.remark, stage: 'review', awaitingReceipt: true }))
        return
      }
      if (this.properties.initialProduct) this.selectProduct(this.properties.initialProduct)
      const initial = this.properties.initialLine
      if (initial && initial.productId) {
        this.selectProduct(initial.productId)
        if (initial.skuId) this.pickTarget({ currentTarget: { dataset: { key: initial.skuId } } })
        this.setData({ qty: initial.qty, unitPrice: initial.unitPrice, priceTouched: !!initial.manualPrice, remark: initial.remark })
      }
    }
  },
  methods: {
    choose() {
      if (this.data.submitting) return
      this.setData({ choosing: true, keyword: '', choices: store.getProducts() })
    },
    search(e) {
      const keyword = e.detail.value
      this.setData({ keyword: keyword, choices: inventory.filterProducts(store.getProducts(), keyword, store.getSkus()) })
    },
    closeChoices() { this.setData({ choosing: false }) },
    pick(e) { this.selectProduct(e.currentTarget.dataset.id) },
    selectProduct(id) {
      const product = store.getProduct(id)
      if (!product) return
      const skus = store.getSkus()
      let options = []
      if (inventory.productHasSpecs(product)) {
        options = inventory.skusOfProduct(skus, product.id).map(function (sku) {
          const target = sku.isBlank ? 'blank' : 'sku'
          return { key: sku.id, skuId: sku.id, target: target, stock: sku.stock,
            label: sku.isBlank ? '待加工库存' : inventory.specText(sku.color, sku.size), cost: sku.costPrice }
        }).sort(function (a, b) { return Number(b.target === 'blank') - Number(a.target === 'blank') })
      } else {
        options = [{ key: 'product', skuId: '', target: 'product', stock: product.stock, label: '商品现货', cost: product.costPrice }]
      }
      const first = options.length === 1 || (options[0] && options[0].target === 'blank') ? options[0] : null
      const previous = id === this.data.productId && options.find(option => option.key === this.data.targetKey)
      const selected = previous || first
      const keepPrice = !!previous && this.data.priceTouched
      this.setData({ productId: product.id, productName: product.name, options: options,
        targetKey: selected ? selected.key : '', priceTouched: keepPrice,
        unitPrice: keepPrice ? this.data.unitPrice : (selected ? String(selected.cost) : ''), choosing: false })
    },
    pickTarget(e) {
      const key = e.currentTarget.dataset.key
      if (key === this.data.targetKey) return
      const option = this.data.options.find(function (item) { return item.key === key })
      if (option) this.setData({ targetKey: key, unitPrice: String(option.cost), priceTouched: false })
    },
    input(e) {
      const patch = {}
      patch[e.currentTarget.dataset.field] = e.detail.value
      if (e.currentTarget.dataset.field === 'unitPrice') patch.priceTouched = true
      this.setData(patch)
    },
    saveLine() {
      const data = this.data
      const option = data.options.find(function (item) { return item.key === data.targetKey })
      const qty = inventory.round2(data.qty)
      const unitPrice = inventory.round2(data.unitPrice)
      let error = ''
      if (!data.productId) error = '请选择商品'
      else if (!option) error = '请选择入库位置'
      else if (!Number.isFinite(Number(data.qty)) || qty <= 0) error = '请填写大于零的件数'
      else if (!String(data.unitPrice).trim() || !Number.isFinite(Number(data.unitPrice)) || Number(data.unitPrice) < 0) error = '请填写有效进价'
      if (error) { wx.showToast({ title: error, icon: 'none' }); return false }
      const amount = inventory.round2(qty * unitPrice)
      this._next = (this._next || 0) + 1
      const line = { lineId: data.editingId || 'p-' + Date.now().toString(36) + '-' + this._next,
        productId: data.productId, productName: data.productName, skuId: option.skuId, target: option.target,
        specText: option.label, qty: qty, unitPrice: unitPrice, amount: amount, amountText: util.money(amount) }
      const rows = data.editingId ? data.lines.map(function (row) { return row.lineId === line.lineId ? line : row }) : data.lines.concat(line)
      this.setData(Object.assign(emptyLine(), rowTotals(rows)))
      return true
    },
    editLine(e) {
      if (this.data.productId || this.data.choosing) {
        wx.showToast({ title: '请先保存或取消正在填写的明细', icon: 'none' })
        return
      }
      const line = this.data.lines.find(function (row) { return row.lineId === e.currentTarget.dataset.id })
      if (!line) return
      this.selectProduct(line.productId)
      this.setData({ editingId: line.lineId, targetKey: line.skuId || 'product', qty: String(line.qty), unitPrice: String(line.unitPrice), priceTouched: true })
    },
    cancelLine() { this.setData(emptyLine()) },
    removeLine(e) {
      const id = e.currentTarget.dataset.id
      if (id === this.data.editingId) this.cancelLine()
      this.setData(rowTotals(this.data.lines.filter(function (row) { return row.lineId !== id })))
    },
    review() {
      if (this.data.productId && !this.saveLine()) return
      if (!this.data.lines.length) { wx.showToast({ title: '请添加进货商品', icon: 'none' }); return }
      this.setData({ stage: 'review', choosing: false })
    },
    backToEdit() { if (!this.data.submitting && !this.data.awaitingReceipt) this.setData({ stage: 'edit' }) },
    async book() {
      if (this.data.stage !== 'review' || this.data.submitting) return
      this.setData({ submitting: true })
      try {
        const current = store.createSubmission()
        const draft = this._draftBook
        if (!draft || draft.shopId !== current.shopId || draft.bookId !== current.bookId || draft.generation !== current.generation) {
          throw new Error('店铺或账套已变更，请重新打开进货页')
        }
        const items = this.data.lines.map(function (row) {
          return { lineId: row.lineId, productId: row.productId, skuId: row.skuId, target: row.target, qty: row.qty, unitPrice: row.unitPrice }
        })
        const signature = JSON.stringify([items, this.data.remark])
        if (!this._submission || signature !== this._signature) this._submission = current
        this._signature = signature
        wx.setStorageSync(this._storageKey, { submission: this._submission, signature: signature, lines: this.data.lines, remark: this.data.remark })
        this.setData({ awaitingReceipt: true })
        const record = await store.addPurchase({ submission: this._submission, remark: this.data.remark, items: items })
        const qty = inventory.round2(inventory.recordLines(record).reduce(function (sum, row) { return sum + row.qty }, 0))
        this.setData({ stage: 'done', recordId: record.id, finishedAmount: util.money(record.amount), finishedQty: qty })
        this.setData({ awaitingReceipt: false })
        this._submission = null
        wx.removeStorageSync(this._storageKey)
        this.triggerEvent('booked')
      } catch (error) {
        if (error.definitive) {
          this.setData({ awaitingReceipt: false })
          wx.removeStorageSync(this._storageKey)
        }
        util.showError(error)
      }
      finally { this.setData({ submitting: false }) }
    },
    showRecord() { navigation.navigateTo({ url: '/pages/record-edit/record-edit?id=' + encodeURIComponent(this.data.recordId) }) },
    newOrder() { this.setData(Object.assign(emptyLine(), rowTotals([]), { stage: 'edit', remark: '', recordId: '' })) }
  }
})
