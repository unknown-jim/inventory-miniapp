module.exports = function registerPage(Page) {
  const store = require('../../utils/store')
  const navigation = require('../../utils/ui-navigation')
  const util = require('../../utils/util')
  const inventory = require('../../utils/inventory')

  // ---------------------------------------------------------------------------
  // 换规格（稿 Screen/12 库存修正·换格 4:423）。
  //
  // 【本页的账面边界，改这个文件之前先读一遍】
  // 换规格**只挪件数，不碰任何债务成本**。这条不是靠本页守的，是靠账法层四道闸门守的：
  //   ① utils/inventory.js:2041-2066 造的记录里 amount / profit 是**字面量 0**，
  //      而且整条记录是新造的对象字面量、不是 payload 的展开 —— payload 里多塞任何
  //      金额字段都不会有效果；applyConvert 全程只读 productId / fromSkuId /
  //      toSkuId / qty / remark 这 5 个键。
  //   ② utils/inventory.js:1480-1504 的 recordTerms 对 type === 'convert' 的
  //      11 个钱项**全部返回 0**，只有 count 是 1。
  //   ③ utils/inventory.js:1433-1440 的 isCustomerAccountRecord 不含 'convert'，
  //      所以 applyTermsDelta 的 bump() 在 `if (!customerId) return` 当场返回，
  //      accounts 一格都不动。
  //   ④ utils/inventory.js:3206-3241 的 todayTotals 没有 convert 分支，今日五数不动。
  // 所以本页的责任只有一条：**payload 就是那 5 个键，一个都不多。**
  // 屏上一个金额都不出现（稿注 4:473 原话「不产生金额」）。
  //
  // 待加工（半成品）**不能做来源也不能做目标**：utils/inventory.js:2023-2025 对
  // from.isBlank / to.isBlank 直接 throw，docs/blank-process.md:24 也写着这条。
  // 稿注 $11:112 画了「半成品也可以选」，那是还没落地的新增语义（规格 §6-2 / OPEN-Q-2），
  // **不要为了让那枚 chip 亮起来去动后端那道 throw**。
  // ---------------------------------------------------------------------------

  function emptySelection() {
    return {
      productId: '',
      productName: '请选择商品',
      hasSpecs: false,
      blankProcess: false,
      fromSkuId: '',
      fromOptions: [],
      toSkuId: '',
      toOptions: [],
      colors: [],
      sizes: [],
      specAxis1: '规格一',
      specAxis2: '规格二',
      qty: '',
      remark: '',
      maxQty: 0,
      maxHint: '',
      canDec: false,
      canInc: false,
      previewFrom: '',
      previewTo: ''
    }
  }

  function transferReceipt(record, processing) {
    const line = inventory.firstLine(record)
    const qty = inventory.round2(line.qty)
    const summary = qty > 0
      ? qty + (processing ? ' 件已转入成品库存' : ' 件已换规格')
      : '已记入流水'
    const rows = [line.productName, summary].filter(Boolean)
    const fromLabel = processing ? '待加工库存' : inventory.specText(line.fromColor, line.fromSize)
    const toLabel = inventory.specText(line.color, line.size)
    if (fromLabel && toLabel) rows.push(fromLabel + ' → ' + toLabel)
    if (qty > 0 && Number.isFinite(line.fromBeforeStock) && Number.isFinite(line.beforeStock)) {
      rows.push('来源转出后 ' + inventory.round2(line.fromBeforeStock - qty) + ' 件')
      rows.push('目标转入后 ' + inventory.round2(line.beforeStock + qty) + ' 件')
    }
    return { summary: summary, rows: rows }
  }

  Page({
    data: {
      products: [],
      skus: [],
      loadError: null,
      submitting: false,
      showPicker: false,
      keyword: '',
      filtered: []
    },

    openProcessRecord() {
      if (this.bookKey !== store.getBookKey()) return
      if (this.data.processRecordId) navigation.navigateTo({ url: '/pages/record-edit/record-edit?id=' + encodeURIComponent(this.data.processRecordId) })
    },

    onLoad(query) {
      this.setData(emptySelection())
      if (query.mode === 'process') {
        this.setData({ processMode: true })
        wx.setNavigationBarTitle({ title: '提前加工' })
      }
      if (query.id) this.pendingId = query.id
    },

    // **不要给 data 加 pageLoading**：tests/automator-contract.test.js:181 的
    // NO_PAGE_LOADING 名单里有本页，加了当场红；用例改等业务字段 productId。
    async onShow() {
      const shopId = store.getShopId()
      const request = {}
      this.loadRequest = request
      if (this.bookKey && this.bookKey !== store.getBookKey()) this.clearBook()
      const failure = await store.readyOrFailure()
      if (this.loadRequest !== request) return
      if (shopId !== store.getShopId()) return this.onShow()
      if (failure) {
        if (!failure.retryable) this.clearBook()
        this.setData({ loadError: failure })
        return
      }
      if (this.data.loadError) this.setData({ loadError: null })
      const key = store.getBookKey()
      if (this.bookKey && this.bookKey !== key) this.clearBook()
      this.bookKey = key
      if (this.data.processMode && !store.canUseInventoryExtensions()) {
        this.clearBook()
        this.setData({ processBlocked: true })
        return
      }
      if (this.data.processBlocked) this.setData({ processBlocked: false })
      const products = store.getProducts()
      const skus = store.getSkus()
      this.setData({ products: products, skus: skus })
      this.applyFilter(this.data.keyword, products, skus)
      const selectedId = this.pendingId || getApp().consumeSelectedProduct() || this.data.productId
      this.pendingId = ''
      if (selectedId) this.selectProduct(selectedId, selectedId === this.data.productId)
    },

    clearBook() {
      this.bookKey = ''
      this.activeSubmit = null
      this.pendingId = ''
      this.setData(Object.assign(emptySelection(), {
        products: [], skus: [], filtered: [], keyword: '', showPicker: false,
        processRecordId: '', finishedText: '', submitting: false
      }))
      const review = this.selectComponent && this.selectComponent('#book-review')
      if (review) review.answer(false)
    },

    onUnload() {
      this.loadRequest = null
      this.activeSubmit = null
      this.bookKey = ''
    },

    specProducts(products, skus) {
      const processing = this.data.processMode
      return (products || []).filter(function (item) {
        return inventory.productHasSpecs(item) && (!processing || inventory.isBlankProcess(item))
      }).map(function (item) {
        return util.withView(item, skus)
      })
    },

    applyFilter(keyword, products, skus) {
      const source = this.specProducts(products || this.data.products, skus || this.data.skus)
      this.setData({
        keyword: keyword,
        filtered: inventory.filterProducts(source, keyword, skus || this.data.skus)
      })
    },

    onSearch(e) {
      this.applyFilter(e.detail.value)
    },

    openPicker() {
      if (!this.specProducts(this.data.products, this.data.skus).length) {
        wx.showToast({ title: '请先给商品加上规格', icon: 'none' })
        return
      }
      this.setData({ showPicker: true })
      this.applyFilter(this.data.keyword)
    },

    closePicker() {
      this.setData({ showPicker: false })
    },

    closePickerKeep() {},

    onPick(e) {
      const id = e.currentTarget.dataset.id
      this.selectProduct(id, id === this.data.productId)
      this.closePicker()
    },

    // 稿 4:502「从哪个规格」：来源 = 该商品**非待加工且有货**的格。
    // 待加工那一格不出（后端 :2023 对 from.isBlank 直接 throw）。
    fromOptionsOf(product, skus, fromSkuId) {
      const processing = this.data.processMode
      return inventory.skusOfProduct(skus, product.id).filter(function (item) {
        return processing ? item.isBlank : (!item.isBlank && inventory.toNumber(item.stock) > 0)
      }).map(function (item) {
        return {
          id: item.id,
          label: item.isBlank ? '待加工库存' : inventory.specText(item.color, item.size),
          stock: item.stock,
          on: item.id === fromSkuId
        }
      })
    },

    // 稿 4:503「换成哪个规格」：目标 = 该商品**全部非待加工格**（含 0 库存的空格），
    // 与来源相同的那一枚**留在列表里但置禁用档**（稿注 $13:694：
    // neutral/100 灰底 + neutral/500 字、整枚 opacity 1，点按弹 toast）。
    // 留位而不是过滤掉，是为了让格子的位置在切换来源时不跳。
    toOptionsOf(product, skus, fromSkuId, toSkuId) {
      return inventory.skusOfProduct(skus, product.id).filter(function (item) {
        return !item.isBlank
      }).map(function (item) {
        const same = item.id === fromSkuId
        return {
          id: item.id,
          label: inventory.specText(item.color, item.size),
          stock: item.stock,
          same: same,
          on: !same && item.id === toSkuId
        }
      })
    },

    selectProduct(id, preserveDraft) {
      const product = store.getProduct(id)
      if (!product || !inventory.productHasSpecs(product) || (this.data.processMode && !inventory.isBlankProcess(product))) {
        this.setData(Object.assign(emptySelection(), { processRecordId: '', finishedText: '' }))
        wx.showToast({ title: '请选择带规格的商品', icon: 'none' })
        return
      }
      const oldFrom = preserveDraft ? this.data.fromSkuId : ''
      const oldTo = preserveDraft ? this.data.toSkuId : ''
      const sources = this.fromOptionsOf(product, this.data.skus, oldFrom)
      const sourceValid = !oldFrom || sources.some(item => item.id === oldFrom)
      const defaultFrom = sources.length === 1 ? sources[0].id : ''
      const candidateFrom = (sourceValid && oldFrom) || defaultFrom
      const targets = this.toOptionsOf(product, this.data.skus, candidateFrom, oldTo)
      const targetValid = !oldTo || targets.some(item => item.id === oldTo && !item.same)
      const keep = preserveDraft && sourceValid && targetValid
      const fromSkuId = keep ? candidateFrom : defaultFrom
      const toSkuId = keep ? oldTo : ''
      if (preserveDraft && !keep) wx.showToast({ title: '规格或库存已变，请重新选择', icon: 'none' })
      if (id !== this.data.productId) this.setData({ processRecordId: '', finishedText: '' })
      this.setData({
        productId: product.id,
        productName: product.name,
        hasSpecs: true,
        blankProcess: inventory.isBlankProcess(product),
        colors: product.colors || [],
        sizes: product.sizes || [],
        specAxis1: inventory.specAxis1Name(product),
        specAxis2: inventory.specAxis2Name(product),
        fromSkuId: fromSkuId,
        fromOptions: this.fromOptionsOf(product, this.data.skus, fromSkuId),
        toSkuId: toSkuId,
        toOptions: this.toOptionsOf(product, this.data.skus, fromSkuId, toSkuId),
        qty: keep ? this.data.qty : '',
        remark: keep ? this.data.remark : ''
      })
      this.refreshPreview()
    },

    pickFrom(e) {
      const fromSkuId = e.currentTarget.dataset.id
      const product = store.getProduct(this.data.productId)
      if (!product) return
      // 换了来源之后，原来选中的目标如果正好等于新来源，就把目标清掉。
      const toSkuId = this.data.toSkuId === fromSkuId ? '' : this.data.toSkuId
      this.setData({
        fromSkuId: fromSkuId,
        toSkuId: toSkuId,
        fromOptions: this.fromOptionsOf(product, this.data.skus, fromSkuId),
        toOptions: this.toOptionsOf(product, this.data.skus, fromSkuId, toSkuId)
      })
      this.refreshPreview()
    },

    pickTo(e) {
      const toSkuId = e.currentTarget.dataset.id
      const product = store.getProduct(this.data.productId)
      if (!product) return
      if (toSkuId === this.data.fromSkuId) {
        // 稿 toast/与来源相同 7:494（msg 7:495）。**不变账**，只提示。
        wx.showToast({ title: '与来源相同，请另选目标规格', icon: 'none' })
        return
      }
      this.setData({
        toSkuId: toSkuId,
        toOptions: this.toOptionsOf(product, this.data.skus, this.data.fromSkuId, toSkuId)
      })
      this.refreshPreview()
    },

    // 稿 card/换规格预览 4:786 + hint 7:106 + 守恒提示 4:466。
    // **这里只算件数，不算钱**：换规格屏上一个金额都没有（稿注 4:473「不产生金额」）。
    refreshPreview() {
      const from = this.data.fromSkuId ? store.getSku(this.data.fromSkuId) : null
      const to = this.data.toSkuId ? store.getSku(this.data.toSkuId) : null
      const maxQty = from ? inventory.round2(from.stock) : 0
      const qty = inventory.round2(this.data.qty)
      const fromLabel = from ? (from.isBlank ? '待加工库存' : inventory.specText(from.color, from.size)) : ''
      const toLabel = to ? inventory.specText(to.color, to.size) : ''
      this.setData({
        maxQty: maxQty,
        maxHint: from ? ('最多 ' + maxQty + ' 件（= 来源现存）') : '',
        canDec: qty > 0,
        canInc: !!from && qty < maxQty,
        previewFrom: from && qty > 0 && qty <= maxQty
          ? (fromLabel + '（' + from.stock + '）→ −' + qty + ' → 剩 ' + inventory.round2(from.stock - qty))
          : '',
        previewTo: to && qty > 0 && qty <= maxQty
          ? (toLabel + '（' + to.stock + '）→ +' + qty + ' → 变 ' + inventory.round2(to.stock + qty))
          : ''
      })
    },

    onField(e) {
      const patch = {}
      patch[e.currentTarget.dataset.field] = e.detail.value
      this.setData(patch)
    },

    // 稿 stepper/default 7:225：数字可点开直输，上限 = 来源现存（稿 7:106）。
    onQty(e) {
      this.setData({ qty: e.detail.value })
      this.refreshPreview()
    },

    stepDown() {
      const next = inventory.round2(inventory.toNumber(this.data.qty) - 1)
      this.setData({ qty: next > 0 ? String(next) : '' })
      this.refreshPreview()
    },

    stepUp() {
      // 没选来源就没有上限可言。灰着的 ＋ 仍然会收到 tap（禁用的是视觉不是事件），
      // 所以这道判断必须写在这里，不能只靠 canInc 的样式。
      if (!this.data.fromSkuId) {
        wx.showToast({ title: '请先选要改的现货', icon: 'none' })
        return
      }
      const next = inventory.round2(inventory.toNumber(this.data.qty) + 1)
      if (next > this.data.maxQty) {
        wx.showToast({ title: this.data.maxHint, icon: 'none' })
        return
      }
      this.setData({ qty: String(next) })
      this.refreshPreview()
    },

    async submit() {
      if (this.data.submitting || this.data.loadError) return
      const bookKey = this.bookKey
      if (!bookKey || bookKey !== store.getBookKey()) return
      const attempt = {}
      this.activeSubmit = attempt
      const current = () => this.activeSubmit === attempt && bookKey === store.getBookKey()
      this.setData({ submitting: true })
      try {
        const product = store.getProduct(this.data.productId)
        if (!product) {
          throw new Error('请选择商品')
        }
        if (!this.data.fromSkuId) {
          throw new Error('请选择要改的现货')
        }
        if (!this.data.toSkuId) {
          throw new Error('请选择改成的规格')
        }
        // payload 就是这五个键。applyConvert（utils/inventory.js:1996-2074）也只读这五个；
        // 单头的 amount / profit 是它自己写死的 0。**一个金额字段都不许加。**
        this.refreshPreview()
        if (inventory.round2(this.data.qty) <= 0) throw new Error('请填写大于零的件数')
        if (inventory.round2(this.data.qty) > this.data.maxQty) throw new Error(this.data.maxHint)
        if (!this.data.previewFrom || !this.data.previewTo) throw new Error('规格或库存已变，请重新选择')
        const processing = !!this.data.processMode
        const rows = [product.name, this.data.previewFrom, this.data.previewTo]
        const payload = {
          productId: product.id,
          fromSkuId: this.data.fromSkuId,
          toSkuId: this.data.toSkuId,
          qty: this.data.qty,
          remark: this.data.remark
        }
        if (this.reviewBooking) {
          if (!(await this.reviewBooking(processing ? '核对提前加工' : '核对换规格', rows))) return
        } else if (processing) {
          const confirmed = await new Promise(function (resolve) {
            wx.showModal({ title: '核对提前加工', content: rows.join('\n'), confirmText: '确认加工',
              success(result) { resolve(result.confirm) }, fail() { resolve(false) } })
          })
          if (!confirmed) return
        }
        if (!current() || this.data.loadError) return
        this.refreshPreview()
        const latestProduct = store.getProduct(payload.productId)
        if (!latestProduct || latestProduct.name !== rows[0] ||
            this.data.previewFrom !== rows[1] || this.data.previewTo !== rows[2] ||
            this.data.productId !== payload.productId || this.data.remark !== payload.remark ||
            this.data.fromSkuId !== payload.fromSkuId || this.data.toSkuId !== payload.toSkuId ||
            this.data.qty !== payload.qty || inventory.round2(payload.qty) > this.data.maxQty) {
          wx.showToast({ title: '库存或选项已变，请重新核对', icon: 'none' })
          return
        }
        const record = processing ? await store.addProcess(payload) : await store.addConvert(payload)
        if (!current()) return
        const receipt = transferReceipt(record, processing)
        if (this.bookingDone) this.bookingDone(processing ? '加工已完成' : '已换规格', receipt.rows, [record])
        if (processing) this.setData({ processRecordId: record.id, finishedText: receipt.summary })
        this.setData({ skus: store.getSkus() })
        this.selectProduct(product.id)
        // 稿 toast/换格完成 7:348。
        if (!processing && !this.bookingDone) wx.showToast({ title: '已换格 · 总数不变 · 明细见流水', icon: 'none' })
      } catch (error) {
        if (current()) util.showError(error)
      }
      finally {
        if (current()) {
          this.activeSubmit = null
          this.setData({ submitting: false })
        }
      }
    }
  })
}
