module.exports = function registerPage(Page) {
  const navigation = require('../../utils/ui-navigation')
  const store = require('../../utils/store')
  const util = require('../../utils/util')
  const inventory = require('../../utils/inventory')

  Page({
    data: {
      productId: '',
      name: '',
      priceText: '',
      metaText: '',
      image: '',
      imageFailed: false,
      thumbText: '',
      hasSpecs: false,
      stockRows: [],
      lowRows: [],
      startingPrice: '',
      pageLoading: true,
      // `store.readyOrFailure()` 失败时屏上留的错误卡（稿 state/error 3:759 /
      // state/error/blocking（不可重试）4:1041）。`loadErrorText` 空串 = 没出错。
      // 可重试与不可重试是**两种**错误态，不可重试的那种不给重试按钮
      //（docs/ui-scale.md「新页面要」第 5 条）。三句话都由 store 给，本页不自己写。
      loadErrorTitle: '',
      loadErrorText: '',
      loadErrorRetry: false
    },

    onLoad(query) {
      const id = query && query.id
      if (!id) {
        wx.showToast({ title: '请从商品列表进入', icon: 'none' })
        setTimeout(function () {
          wx.navigateBack()
        }, 400)
        return
      }
      this.pendingId = id
    },

    async onShow() {
      // 上一轮的错误卡先收掉：onShow 每次都跑，留着它会盖在这次取回来的数据上。
      if (this.data.loadErrorText) this.setData({ loadErrorTitle: '', loadErrorText: '', loadErrorRetry: false })
      if (!store.isReady()) this.setData({ pageLoading: true })
      // `ready()` 只说「不行」；`readyOrFailure()` 还说为什么 —— 没选店 / 被移出店铺
      // 那一类点重试不会好，对它们写「检查网络后重试」是错的诊断。文案与看板的阻断卡
      // 同源，取舍写在 utils/store.js 的 readyOrFailure 上。报错仍然只报一次：
      // showError 在 store 里已经报过，这里只负责别把屏留成一张空列表。
      const failure = await store.readyOrFailure()
      if (failure) {
        this.setData({
          pageLoading: false,
          loadErrorTitle: failure.title,
          loadErrorText: failure.text,
          loadErrorRetry: failure.retryable
        })
        return
      }
      const id = this.pendingId || this.data.productId
      if (!id) return
      this.pendingId = ''
      this.loadProduct(id)
    },

    // 错误卡上那枚「重试」。整条 onShow 重走一遍，不另开一条加载路径 —— 另开一条就
    // 会有「重试成功了但页面没按 onShow 的样子装好」这种两说。
    reload() {
      return this.onShow()
    },

    // 半成品池的件数在 isBlank 的那条 sku 上（findBlankSku），不在商品记录里。
    stockRowsOf(product, skus) {
      if (!inventory.productHasSpecs(product)) {
        return [{ id: product.id, label: '库存', qtyText: product.stock + ' 件' }]
      }
      const rows = []
      if (inventory.isBlankProcess(product)) {
        const blank = inventory.findBlankSku(skus, product.id)
        if (blank) {
          rows.push({
            id: blank.id,
            blank: true,
            label: '半成品 · 现货不足自动扣',
            qtyText: blank.stock + ' 件'
          })
        }
      }
      skus.forEach(function (item) {
        if (item.isBlank) return
        rows.push({
          id: item.id,
          label: inventory.specText(item.color, item.size),
          qtyText: item.stock + ' 件'
        })
      })
      return rows
    },

    metaTextOf(product, skus) {
      if (!inventory.productHasSpecs(product)) {
        return product.sku ? '货号 ' + product.sku : ''
      }
      const axes = ((product.colors || []).length ? 1 : 0) + ((product.sizes || []).length ? 1 : 0)
      const finished = skus.filter(function (item) {
        return !item.isBlank
      }).length
      let text = axes + ' 项规格 · ' + finished + ' 个成品规格'
      if (inventory.isBlankProcess(product)) text += ' + 半成品池'
      return text
    },

    loadProduct(id) {
      const product = store.getProduct(id)
      if (!product) {
        wx.showToast({ title: '商品不存在', icon: 'none' })
        setTimeout(function () {
          wx.navigateBack()
        }, 400)
        return
      }
      const skus = store.getSkusByProduct(product.id)
      this.setData({
        pageLoading: false,
        productId: product.id,
        name: product.name,
        priceText: util.money(product.salePrice),
        startingPrice: util.startingPriceText(product, skus.filter(sku => !sku.isBlank)),
        lowRows: util.lowStockRows([product], skus),
        imageFailed: this.data.image === product.image && this.data.imageFailed,
        metaText: this.metaTextOf(product, skus),
        image: product.image || '',
        thumbText: Array.from(String(product.name || ''))[0] || '品',
        hasSpecs: inventory.productHasSpecs(product),
        totalStock: inventory.productHasSpecs(product) ? skus.reduce((sum, sku) => inventory.round2(sum + inventory.toNumber(sku.stock)), 0) : product.stock,
        canProcess: !!(store.canUseInventoryExtensions && store.canUseInventoryExtensions() &&
          inventory.isBlankProcess(product) && skus.some(function (sku) { return !sku.isBlank })),
        stockRows: this.stockRowsOf(product, skus)
      })
    },

    // 头卡缩略图点开全屏看大图（设计稿 UX 注释 n10：不进编辑）。无图或图挂了不响应。
    previewThumb() {
      if (!this.data.image || this.data.imageFailed) return
      wx.previewImage({ current: this.data.image, urls: [this.data.image] })
    },

    onThumbError(e) {
      if (e.currentTarget.dataset.image !== this.data.image) return
      this.setData({ imageFailed: true })
    },

    // 「去销售」「去进货」在 tabBar 收到 4 个之后是普通页，走 navigateTo。
    // 和 switchTab 不同，navigateTo 不重置页面栈，从落点页能直接返回本详情页。
    goSale() {
      getApp().setSelectedProduct(this.data.productId)
      navigation.navigateTo({ url: '/pages/sale/sale' })
    },

    goPurchase() {
      getApp().setSelectedProduct(this.data.productId)
      navigation.navigateTo({ url: '/pages/purchase/purchase' })
    },

    goPrice() {
      navigation.navigateTo({ url: '/pages/product-edit/product-edit?id=' + encodeURIComponent(this.data.productId) + '&focus=price' })
    },

    goEditProduct() {
      navigation.navigateTo({ url: '/pages/product-edit/product-edit?id=' + encodeURIComponent(this.data.productId) })
    },

    goStockTake() {
      navigation.navigateTo({ url: '/pages/stock-take/stock-take?id=' + encodeURIComponent(this.data.productId) })
    },

    goConvert() {
      navigation.navigateTo({ url: '/pages/convert/convert?id=' + encodeURIComponent(this.data.productId) })
    },

    goProductRecords() {
      const id = this.data.productId
      if (this.route && this.route.indexOf('senior/') === 0) {
        return navigation.navigateTo({ url: '/pages/records/records?productId=' + encodeURIComponent(id) })
      }
      const app = getApp()
      app.setPendingRecordProduct({ id: id, bookKey: store.getBookKey() })
      wx.switchTab({
        url: '/pages/records/records',
        fail() {
          app.setPendingRecordProduct(null)
          wx.showToast({ title: '未能打开商品流水，请重试', icon: 'none' })
        }
      })
    },

    goProcess() {
      navigation.navigateTo({ url: '/pages/convert/convert?mode=process&id=' + encodeURIComponent(this.data.productId) })
    },

    goAdjust(e) {
      const skuId = e && e.currentTarget.dataset.sku
      const scope = skuId ? '&skuId=' + encodeURIComponent(skuId) : ''
      navigation.navigateTo({ url: '/pages/adjust/adjust?id=' + encodeURIComponent(this.data.productId) + scope })
    }
  })
}
