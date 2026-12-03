module.exports = function registerPage(Page) {
  const store = require('../../utils/store')
  const util = require('../../utils/util')
  const inventory = require('../../utils/inventory')
  const navigation = require('../../utils/ui-navigation')

  function hintText(direction) {
    if (direction === 'out') {
      return '不计入销售额和销售毛利，不开送货单。无单送人、报损、盘亏用这个。送货单上的赠品请走销售，售价填 0。'
    }
    return '不计入进货金额，也不改这件商品的进价。别人送来的货、盘盈用这个；花钱进货请走进货。'
  }

  function reasonOptionsOf(direction, selected) {
    const type = direction === 'out' ? 'adjust_out' : 'adjust_in'
    return inventory.adjustReasons(type).map(function (item) {
      return Object.assign({}, item, { on: item.value === selected })
    })
  }

  Page({
    data: {
      pageLoading: true,
      loadError: null,
      productId: '',
      productName: '',
      hasSpecs: false,
      blankProcess: false,
      skuId: '',
      cellOptions: [],
      stockText: '',
      direction: 'in',
      reason: 'surplus',
      reasonOptions: [],
      qty: '',
      stockPreview: '',
      submitting: false,
      remark: '',
      hintText: '',
      remarkPlaceholder: '可选'
    },

    onLoad(query) {
      const id = query && query.id
      if (!id) {
        wx.showToast({ title: '请从商品编辑进入', icon: 'none' })
        setTimeout(function () {
          wx.navigateBack()
        }, 400)
        return
      }
      this.pendingId = id
      this.pendingSkuId = query.skuId || ''
    },

    async onShow() {
      const request = {}
      this.loadRequest = request
      const shopId = store.getShopId()
      this.setData({ pageLoading: true, loadError: null })
      const failure = await store.readyOrFailure()
      if (request !== this.loadRequest) return
      if (shopId !== store.getShopId()) return this.onShow()
      const key = store.getBookKey()
      if (this.bookKey && this.bookKey !== key) {
        this.bookKey = ''
        this.pendingId = ''
        this.setData({ productId: '', skuId: '', qty: '', remark: '', stockPreview: '', submitting: false })
      }
      if (failure) {
        this.setData({ pageLoading: false, loadError: failure })
        return
      }
      const id = this.pendingId || this.data.productId
      if (!id || !store.getProduct(id)) {
        this.setData({ pageLoading: false, loadError: { title: '无法打开商品', text: '请回到商品列表重新选择。' } })
        return
      }
      this.bookKey = key
      this.pendingId = ''
      this.setData({ pageLoading: false })
      this.loadProduct(id)
    },

    onUnload() {
      this.loadRequest = null
      this.bookKey = ''
    },

    goProducts() {
      navigation.switchTab({ url: '/pages/products/products' })
    },

    cellOptionsOf(product, skus, selectedId) {
      const list = inventory.skusOfProduct(skus, product.id)
      if (inventory.isBlankProcess(product)) {
        const options = []
        const blank = inventory.findBlankSku(skus, product.id)
        if (blank) {
          options.push({
            id: blank.id,
            specText: inventory.blankStockLabel(),
            stock: blank.stock,
            on: blank.id === selectedId
          })
        }
        list.filter(function (item) {
          return !item.isBlank
        }).forEach(function (item) {
          options.push({
            id: item.id,
            specText: inventory.specText(item.color, item.size),
            stock: item.stock,
            on: item.id === selectedId
          })
        })
        return options
      }
      return list.filter(function (item) {
        return !item.isBlank
      }).map(function (item) {
        return {
          id: item.id,
          specText: inventory.specText(item.color, item.size),
          stock: item.stock,
          on: item.id === selectedId
        }
      })
    },

    currentStock(product, skus, skuId) {
      if (!inventory.productHasSpecs(product)) {
        return String(product.stock)
      }
      if (!skuId) return '—'
      const sku = (skus || []).find(function (item) {
        return item.id === skuId
      })
      return sku ? String(sku.stock) : '—'
    },

    setAdjustment(patch) {
      const stock = Number(patch.stockText === undefined ? this.data.stockText : patch.stockText)
      const input = patch.qty === undefined ? this.data.qty : patch.qty
      const qty = inventory.round2(input)
      const direction = patch.direction || this.data.direction
      const after = inventory.round2(stock + (direction === 'out' ? -qty : qty))
      let preview = ''
      if (util.validMoneyInput(input) && Number.isFinite(stock) && qty > 0) {
        preview = after < 0 ? '调整数量超过当前库存' : '当前 ' + stock + ' 件 → 调整后 ' + after + ' 件'
      }
      this.setData(Object.assign({}, patch, { stockPreview: preview }))
    },

    loadProduct(id) {
      const product = store.getProduct(id)
      if (!product) {
        wx.showToast({ title: '请从商品编辑进入', icon: 'none' })
        setTimeout(function () {
          wx.navigateBack()
        }, 400)
        return
      }
      const skus = store.getSkusByProduct(product.id)
      const hasSpecs = inventory.productHasSpecs(product)
      const cellOptions = hasSpecs ? this.cellOptionsOf(product, skus, this.data.skuId) : []
      let skuId = this.pendingSkuId || (this.data.productId === product.id ? this.data.skuId : '')
      this.pendingSkuId = ''
      if (hasSpecs) {
        const still = cellOptions.some(function (item) {
          return item.id === skuId
        })
        if (!still) skuId = cellOptions.length === 1 ? cellOptions[0].id : ''
      } else {
        skuId = ''
      }
      const direction = this.data.direction || 'in'
      const reason = this.data.reason || 'surplus'
      this.setAdjustment({
        productId: product.id,
        productName: product.name,
        hasSpecs: hasSpecs,
        blankProcess: inventory.isBlankProcess(product),
        skuId: skuId,
        cellOptions: this.cellOptionsOf(product, skus, skuId),
        stockText: this.currentStock(product, skus, skuId),
        direction: direction,
        reason: reason,
        reasonOptions: reasonOptionsOf(direction, reason),
        hintText: hintText(direction),
        remarkPlaceholder: reason === 'other' ? '必填，说明原因' : '可选'
      })
    },

    pickCell(e) {
      const skuId = e.currentTarget.dataset.id
      const product = store.getProduct(this.data.productId)
      const skus = store.getSkusByProduct(this.data.productId)
      this.setAdjustment({
        skuId: skuId,
        cellOptions: this.cellOptionsOf(product, skus, skuId),
        stockText: this.currentStock(product, skus, skuId)
      })
    },

    setDirection(e) {
      const direction = e.currentTarget.dataset.direction
      let reason = this.data.reason
      const type = direction === 'out' ? 'adjust_out' : 'adjust_in'
      if (!inventory.adjustReasonAllowed(type, reason)) {
        reason = direction === 'out' ? 'damage' : 'surplus'
      }
      this.setAdjustment({
        direction: direction,
        reason: reason,
        reasonOptions: reasonOptionsOf(direction, reason),
        hintText: hintText(direction),
        remarkPlaceholder: reason === 'other' ? '必填，说明原因' : '可选'
      })
    },

    pickReason(e) {
      const reason = e.currentTarget.dataset.value
      this.setData({
        reason: reason,
        reasonOptions: reasonOptionsOf(this.data.direction, reason),
        remarkPlaceholder: reason === 'other' ? '必填，说明原因' : '可选'
      })
    },

    onField(e) {
      const patch = {}
      patch[e.currentTarget.dataset.field] = e.detail.value
      this.setAdjustment(patch)
    },

    async submit() {
      const key = this.bookKey
      if (this.data.submitting || this.data.pageLoading || this.data.loadError || !key || key !== store.getBookKey()) return
      this.setData({ submitting: true })
      try {
        const product = store.getProduct(this.data.productId)
        if (!product) {
          throw new Error('请从商品编辑进入')
        }
        if (inventory.productHasSpecs(product) && !this.data.skuId) {
          throw new Error(inventory.specSelectHint(product) || '请选择要调整的库存')
        }
        const stock = this.currentStock(product, store.getSkusByProduct(product.id), this.data.skuId)
        this.setAdjustment({ stockText: stock })
        if (stock === '—') throw new Error('规格不存在，请重新选择')
        if (!util.validMoneyInput(this.data.qty)) throw new Error('请填写件数，最多两位小数')
        const qty = inventory.round2(this.data.qty)
        if (qty <= 0) throw new Error('调整数量必须大于 0')
        if (this.data.direction === 'out' && qty > Number(stock)) throw new Error('调整数量超过当前库存')
        if (this.data.reason === 'other' && !String(this.data.remark || '').trim()) throw new Error('选择其他时请填写备注')
        const payload = {
          productId: product.id,
          direction: this.data.direction,
          reason: this.data.reason,
          qty: qty,
          remark: this.data.remark
        }
        if (this.data.skuId) payload.skuId = this.data.skuId
        const change = (payload.direction === 'in' ? '增加 ' : '减少 ') + payload.qty + ' 件'
        if (this.reviewBooking) {
          const cell = this.data.cellOptions.find(option => option.id === payload.skuId)
          const reason = this.data.reasonOptions.find(option => option.value === payload.reason)
          const rows = [product.name, cell && cell.specText, change, this.data.stockPreview, reason && reason.label].filter(Boolean)
          if (!(await this.reviewBooking('核对库存调整', rows))) return
          if (key !== this.bookKey || key !== store.getBookKey() || this.data.loadError) return
          const latest = store.getProduct(product.id)
          const latestStock = latest && this.currentStock(latest, store.getSkusByProduct(product.id), payload.skuId)
          if (!latest || stock !== latestStock) {
            await this.onShow()
            throw new Error('库存已变，请重新核对')
          }
        }
        const record = await store.addAdjust(payload)
        if (key !== this.bookKey || key !== store.getBookKey()) return
        if (this.bookingDone) this.bookingDone('库存已调整', [product.name, change], [record])
        this.loadProduct(product.id)
        this.setAdjustment({ qty: '', remark: '' })
        wx.showToast({ title: '已调整', icon: 'success' })
      } catch (error) {
        if (key === this.bookKey && key === store.getBookKey()) util.showError(error)
      } finally {
        this.setData({ submitting: false })
      }
    }
  })
}
