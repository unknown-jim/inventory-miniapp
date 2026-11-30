const store = require('../../utils/store')
const util = require('../../utils/util')
const inventory = require('../../utils/inventory')

// 首屏最多读三页。大字版按返回的云端游标继续查更早的销售单。
const ORDER_PAGES = 3
const ORDER_LIMIT = 20
// 下滑关闭的位移门槛（px）。grabber 才挂手势，不挂整张 sheet——picker 那几步
// 列表要滚，挂整张会把滚动吃掉。
const DISMISS_PX = 40

Component({
  options: {
    // **不要加 virtualHost**。开了它页面侧就没有宿主节点，automator 从页面
    // 够不到组件里的任何东西 —— tests/ui.test.js 在 slip-overlay 上实测过：
    // page.$$('.js-slip')、'slip-overlay >>> .js-slip'、selectComponent 全是 0，
    // 那条用例只好改成核对页面 data。面板的状态（step / 三个 picker 的列表）
    // 全在组件自己身上，页面 data 里只有一个 showRecordSheet，退不回去。
    // 宿主节点是空块，面板本体 position: fixed 不占流，加上它不影响任何排版。
    styleIsolation: 'apply-shared'
  },
  properties: {
    senior: Boolean,
    show: {
      type: Boolean,
      value: false,
      observer: '_onShowChange'
    }
  },
  data: {
    // main → adjust → product，以及 main → customer / order。
    // 每次打开都从 main 重来，不留上一次停在哪一层。
    step: 'main',
    loading: false,
    customers: [],
    customerKeyword: '',
    debtCount: 0,
    debtTotalText: '0.00',
    orders: [],
    orderKeyword: '',
    hasOlderOrders: false,
    orderLoadError: false,
    products: [],
    productKeyword: '',
    // 商品 picker 的落点：'adjust' = 数量对不上（pages/adjust），
    // 'take' = 盘一遍这个商品（pages/stock-take）。两条路共用同一个列表。
    pickTarget: 'adjust',
    productHint: ''
  },
  methods: {
    noop() {},

    _onShowChange(show) {
      this.orderToken = (this.orderToken || 0) + 1
      if (!show) return
      // 关的时候不重置：关闭有淡出，半路把内容换回 main 会闪一下。
      // 统一在「打开」这一侧重置，效果一样而且看不见。
      this.setData({
        step: 'main',
        loading: false,
        customers: [],
        customerKeyword: '',
        debtCount: 0,
        debtTotalText: '0.00',
        orders: [],
        products: [],
        productKeyword: '',
        pickTarget: 'adjust',
        productHint: ''
      })
    },

    // 点遮罩 / 底部「取消」/ grabber 下滑，三条通道同效关闭（设计稿 UX注释/骨架 n-遮罩）
    onClose() {
      this.orderToken = (this.orderToken || 0) + 1
      this.triggerEvent('close')
    },

    onGrabStart(e) {
      const touch = e.touches && e.touches[0]
      this.grabY = touch ? touch.clientY : 0
      this.grabbed = !!touch
    },

    onGrabMove() {},

    onGrabEnd(e) {
      if (!this.grabbed) return
      this.grabbed = false
      const touch = (e.changedTouches && e.changedTouches[0]) || null
      if (!touch) return
      if (touch.clientY - this.grabY >= DISMISS_PX) this.onClose()
    },

    // 跳完就关：从落点页返回时不该还压着一张面板
    _go(url) {
      this.onClose()
      wx.navigateTo({
        url: require('../../utils/ui-navigation').destination(url, this.properties && this.properties.senior),
        fail: function (error) {
          util.showError(error)
        }
      })
    },

    onAction(e) {
      const action = e.currentTarget.dataset.action
      if (action === 'sale') return this._go('/pages/sale/sale')
      if (action === 'purchase') return this._go('/pages/purchase/purchase')
      if (action === 'pay') return this.openCustomerPicker()
      if (action === 'return') return this.openOrderPicker()
      if (action === 'adjust') return this.setData({ step: 'adjust' })
    },

    onAdjustAction(e) {
      const action = e.currentTarget.dataset.action
      // convert 自带商品 picker，无参可进；adjust 与 stock-take 都必须带 productId，
      // 所以这两条都先走同一个商品 picker，落点由 pickTarget 决定。
      if (action === 'convert') return this._go('/pages/convert/convert')
      if (action === 'qty') return this.openProductPicker('adjust')
      if (action === 'take') return this.openProductPicker('take')
    },

    // ---- 收款：先选客户（只列有欠款），落点客户详情页的收款弹层 ----

    async openCustomerPicker() {
      this.setData({ step: 'customer', loading: true })
      if (!(await store.ready())) {
        this.setData({ loading: false })
        return
      }
      this.refreshCustomers()
    },

    onCustomerSearch(e) {
      this.setData({ customerKeyword: e.detail.value })
      this.refreshCustomers()
    },

    refreshCustomers() {
      const keyword = this.data.customerKeyword
      const all = inventory.sortCustomers(
        inventory.filterCustomers(store.getCustomers(), keyword)
      ).map(function (item) {
        return util.withCustomerView(item, item.account || null)
      }).filter(function (item) {
        // 只列有欠款的（设计稿 n8）。无欠款客户走客户详情记预收，不从这里进。
        return item.hasDebt
      }).sort(function (a, b) {
        return inventory.toNumber(b.receivable) - inventory.toNumber(a.receivable)
      })
      const total = all.reduce(function (sum, item) {
        return sum + inventory.toNumber(item.receivable)
      }, 0)
      this.setData({
        loading: false,
        customers: all,
        debtCount: all.length,
        debtTotalText: util.money(total)
      })
    },

    onPickCustomer(e) {
      // B9 起收款弹层在客户详情页（稿 Screen/10）。customer-edit 收缩成纯表单，
      // 不再认 &pay=1。落点的静态断言在 tests/record-sheet.test.js:157-160。
      this._go('/pages/customer-detail/customer-detail?id=' + e.currentTarget.dataset.id + '&pay=1')
    },

    // ---- 退货：先选原销售单，不开空白退货单（设计稿 n5）----

    async openOrderPicker() {
      this.orderToken = (this.orderToken || 0) + 1
      const token = this.orderToken
      this.orderCursor = ''
      this.orderRows = []
      this.setData({ step: 'order', loading: true, orders: [], orderKeyword: '', hasOlderOrders: false, orderLoadError: false })
      if (!(await store.ready())) {
        if (this.orderToken === token) this.setData({ loading: false, orderLoadError: true })
        return
      }
      if (token !== this.orderToken) return
      this.orderShop = store.getShopId()
      return this.readOrderPages(token, false)
    },

    visibleOrders() {
      const text = this.data.orderKeyword.trim().toLowerCase()
      return this.orderRows.filter(function (row) {
        return !text || (row.customerText + ' ' + row.subText + ' ' + row.slipNo).toLowerCase().indexOf(text) >= 0
      })
    },

    onOrderSearch(e) {
      this.setData({ orderKeyword: e.detail.value })
      this.setData({ orders: this.visibleOrders() })
    },

    loadOlderOrders() {
      if (this.data.loading) return
      if (this.orderShop !== store.getShopId() || !this.orderShop) return this.openOrderPicker()
      if (!this.data.hasOlderOrders && !this.data.orderLoadError) return
      return this.readOrderPages(this.orderToken, !!this.data.orderKeyword.trim())
    },

    async readOrderPages(token, searchOlder) {
      this.setData({ loading: true, orderLoadError: false })
      const searchText = this.data.orderKeyword
      try {
        for (let page = 0; page < ORDER_PAGES || searchOlder; page++) {
          const res = await store.listRecords({ type: 'out', cursor: this.orderCursor, limit: ORDER_LIMIT })
          if (token !== this.orderToken) return
          if (this.orderShop !== store.getShopId()) return this.openOrderPicker()
          if (res.hasMore && (!res.cursor || res.cursor === this.orderCursor)) throw new Error('未能读取较早的销售单，请重试')
          const visibleBefore = this.visibleOrders().length
          res.records.forEach(function (record) {
            const lines = inventory.recordLines(record)
            const remain = inventory.round2(lines.reduce(function (sum, line) {
              return sum + inventory.returnableQty(line)
            }, 0))
            if (!(remain > 0)) return
            const view = util.withRecordView(record)
            // 退过一部分才标件数；从未退过只说「未退过」（n5 明写不标件数）
            const returned = lines.some(function (line) {
              return inventory.toNumber(line.returnedQty) > 0
            })
            this.orderRows.push({
              id: record.id,
              customerText: view.customerName || record.customerName || '散客',
              // 单号走 util.formatDocNo（CK<年月日>-<id 末四位>）——record.id 是不透明
              // 存储 id，直接印出来店主认不出。稿上样张写的是 S20260825-014，那个
              // 编号体系代码里不存在，这里用全站在用的 docNo（送货单印的也是它）。
              subText: view.timeText + ' · 销售单 ' + util.formatDocNo(record, this.properties && this.properties.senior ? 'S' : 'CK'),
              slipNo: util.formatDocNo(record),
              returnText: view.productName + ' · ' + (returned ? '可退 ' + remain + ' 件' : '未退过'),
              amountText: view.amountText
            })
          }, this)
          this.orderCursor = res.cursor || ''
          const visible = this.visibleOrders()
          this.setData({ orders: visible, hasOlderOrders: !!res.hasMore })
          if (!res.hasMore || (searchOlder && (visible.length > visibleBefore || searchText !== this.data.orderKeyword))) break
        }
      } catch (error) {
        if (token === this.orderToken) {
          this.setData({ loading: false, orderLoadError: true })
          util.showError(error)
        }
        return
      }
      if (token !== this.orderToken) return
      this.setData({ loading: false })
    },

    onPickOrder(e) {
      this._go('/pages/sale-return/sale-return?id=' + e.currentTarget.dataset.id)
    },

    // ---- 库存修正 › 选商品：两个落点共用这一个 picker ----
    // pages/adjust 和 pages/stock-take 都收 ?id=<productId>，不带 id 进去都是
    // 「请从…进入」再退回来，所以面板必须先选商品再跳。

    async openProductPicker(target) {
      const pickTarget = target === 'take' ? 'take' : 'adjust'
      this.setData({
        step: 'product',
        loading: true,
        pickTarget: pickTarget,
        productHint: pickTarget === 'take'
          ? '选一个商品，再一次盘它的所有规格'
          : '选一个商品，再改它的件数'
      })
      if (!(await store.ready())) {
        this.setData({ loading: false })
        return
      }
      this.refreshProducts()
    },

    onProductSearch(e) {
      this.setData({ productKeyword: e.detail.value })
      this.refreshProducts()
    },

    refreshProducts() {
      const skus = store.getSkus()
      const list = inventory.filterProducts(store.getProducts(), this.data.productKeyword, skus)
        .map(function (item) {
          return {
            id: item.id,
            name: item.name,
            stockText: String(inventory.productStockFromSkus(skus, item.id))
          }
        })
      this.setData({ loading: false, products: list })
    },

    onPickProduct(e) {
      const id = e.currentTarget.dataset.id
      this._go(this.data.pickTarget === 'take'
        ? '/pages/stock-take/stock-take?id=' + id
        : '/pages/adjust/adjust?id=' + id)
    }
  }
})
