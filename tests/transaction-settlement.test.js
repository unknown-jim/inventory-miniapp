const { test } = require('node:test')
const assert = require('node:assert/strict')
const store = require('../utils/store')
const util = require('../utils/util')

function page(name) {
  let result
  require('../pages/' + name + '/controller')(definition => { result = definition })
  result.data = JSON.parse(JSON.stringify(result.data))
  result.setData = function (patch, done) { Object.assign(this.data, patch); if (done) done() }
  return result
}

function salePage(t) {
  const p = page('sale')
  t.mock.method(store, 'getCustomer', () => ({ id: 'wang', name: '王姐', account: {prepay: 200} }))
  p.data.cart = [{ qty: 2, unitPrice: 128 }, { qty: 1, unitPrice: 96 }]
  p.selectCustomer('wang')
  return p
}

test('预收由店主选择，取消实收恢复现金和抵扣，确认才保留', t => {
  const p = salePage(t)
  assert.equal(p.data.prepayUsed, 0)
  p.onPaidInput({detail:{value:'268'}})
  p.openPaid()
  p.togglePrepay()
  assert.equal(p.data.paidAmount, '152.00')
  p.closePaid()
  assert.equal(p.data.paidAmount, '268')
  assert.equal(p.data.prepayUsed, 0)
  p.openPaid()
  p.togglePrepay()
  p.togglePrepay()
  assert.equal(p.data.paidAmount, '268')
  p.togglePrepay()
  p.confirmPaid()
  assert.equal(p.data.prepayUsed, 200)
  assert.equal(p.data.hasNewDebt, false)
})

test('输入中的非法金额不能确认成零元、也不能静默四舍五入', t => {
  const sale = salePage(t)
  const pay = page('customer-detail')
  for (const raw of ['', '.', '1.001', '1e2', '-1']) {
    sale.onPaidInput({detail:{value:raw}})
    assert.equal(sale.data.paidBlocked, true, raw)
    pay.applyPay({payAmount:raw, receivable:1500})
    assert.equal(pay.data.payCanSubmit, false, raw)
  }
  sale.onPaidInput({detail:{value:'0'}})
  assert.equal(sale.data.paidBlocked, false)
})

test('标准销售等待云写入期间，连续确认只送一次单', async t => {
  const p = salePage(t)
  p.currentLines = () => ({lines:[]})
  let release
  let calls = 0
  t.mock.method(store, 'addSale', () => { calls++; return new Promise(resolve => { release = resolve }) })
  t.mock.method(util, 'showError', () => {})
  const first = p.submit()
  const second = p.submit()
  assert.equal(calls, 1)
  release(null)
  await Promise.all([first, second])
})

test('流水区别销售应收、收到现金、可用预收及退货三种去向', () => {
  const partial = util.withRecordView({type:'out',amount:352,paidAmount:268})
  assert.equal(partial.amountLabel, '应收')
  assert.match(partial.settlementText, /实收 ¥268\.00/)
  const over = util.withRecordView({type:'out',amount:352,paidAmount:352,prepayAdded:48})
  assert.equal(over.cashReceivedText, '400.00')
  assert.match(over.settlementText, /本单结算 ¥352\.00/)
  assert.match(over.settlementText, /转预收 ¥48\.00/)
  const used = util.withRecordView({type:'out',amount:352,paidAmount:152,prepayUsed:200})
  assert.equal(used.hasDebt, false)
  const refund = util.withRecordView({type:'return',amount:352,paidAmount:152,prepayRefund:200})
  assert.equal(refund.amountLabel, '退货')
  assert.equal(refund.settlementText, '退现金 ¥152.00 · 回预收 ¥200.00')
  const offset = util.withRecordView({type:'return',amount:96,paidAmount:12})
  assert.equal(offset.settlementText, '冲欠 ¥84.00 · 退现金 ¥12.00')
})

test('已收清客户不再显示收款桥，重开超收销售编辑仍保留收到的400元', async t => {
  global.wx = { setNavigationBarTitle() {} }
  t.after(() => { delete global.wx })
  const p = page('record-edit')
  const sale = {id:'sale', type:'out', amount:352, paidAmount:352, prepayAdded:48, customerId:'wang', lines:[]}
  t.mock.method(store,'getShopId',()=>'shop')
  t.mock.method(store,'readyOrFailure',async()=>null)
  t.mock.method(store,'fetchRecord',async()=>sale)
  t.mock.method(store,'getCustomer',()=>({account:{receivable:0}}))
  t.mock.method(store,'whoami',async()=>'self')
  t.mock.method(store,'listMembers',async()=>({members:[]}))
  await p.loadRecord('sale')
  assert.equal(p.data.paidAmount, '400.00')
  assert.equal(p.data.canCollect, false)
  sale.paidAmount=268
  delete sale.prepayAdded
  await p.loadRecord('sale')
  assert.equal(p.data.hasDebtNow, true)
  assert.equal(p.data.canCollect, false)
})

test('全额退回曾抵预收的销售单，确认前即可看清退现金152和回预收200', () => {
  const p = page('sale-return')
  p.sale = { type:'out', amount:352, paidAmount:152, prepayUsed:200 }
  const state = p.fold([{id:'line',qty:'1',remain:1,unitPrice:352}])
  const preview = state.previewParts.map(part => part.t + part.a).join('')
  assert.match(preview, /退现金 ¥152.00/)
  assert.match(preview, /回预收 ¥200.00/)
})

test('改动已经退货的行，确认展示单价、原退货额、新退货额和退款影响', () => {
  const hints = require('../utils/reprice-hint')
  const before = hints.savedSaleOf({ type:'out',amount:352,paidAmount:268,lines:[
    {lineId:'a',productName:'四件套',qty:2,unitPrice:128,returnedQty:0},
    {lineId:'b',productName:'窗帘布',qty:1,unitPrice:96,returnedQty:1,returnedAmount:96}] })
  const lines = [{id:'a',productName:'四件套',qty:2,unitPrice:128},{id:'b',productName:'窗帘布',qty:1,unitPrice:128}]
  assert.equal(typeof hints.repriceReview, 'function', '销售改单应有可显示的逐行核对内容')
  const review = hints.repriceReview(before,lines,268)
  assert.deepEqual(review.impactLines,['窗帘布单价 ¥96.00 → ¥128.00','原退货金额 ¥96.00','改后退货金额 ¥128.00'])
  assert.match(review.note,/¥12.00/)
})

test('超收销售的送货单回执同时列示400元、结算352元及转入预收48元', () => {
  const slip = util.withSlipView({type:'out',amount:352,paidAmount:352,prepayAdded:48,customerId:'wang'},0,[],'')
  assert.equal(slip.cashReceivedText, '400.00')
  assert.equal(slip.paidText, '352.00')
  assert.equal(slip.prepayAddedText, '48.00')
  assert.equal(slip.hasPrepayAdded, true)
})

test('销售明细的小数件数逐行取分，底栏合计和已记单头相同', () => {
  const sale = page('sale')
  assert.equal(sale.cartDue([{qty:0.1,unitPrice:0.05},{qty:0.1,unitPrice:0.05}]),0.02)
})

test('收满使用抵扣后实际应收额', () => {
  const p = page('record-edit')
  p.prepayUsed = 200
  Object.assign(p.data,{editing:true,customerId:'wang',lines:[{qty:1,unitPrice:352}]})
  p.fillPaidFull()
  assert.equal(p.data.paidAmount,'152.00')
  assert.equal(p.data.paidBlocked,false)
})

test('确认实收时包含本次可提交但尚未加入清单的明细', t => {
  const sale = salePage(t)
  const line = {qty:1,unitPrice:48}
  sale.currentLines = () => ({lines:[line],error:''})
  sale.combinedLines = (rows,cart) => cart.concat(rows)
  sale.data.canAdd = true
  sale.applySettle({})
  sale.openPaid()
  assert.equal(sale.data.amountText,'400.00')
  assert.equal(sale.data.paidAmount,'400.00')
  assert.equal(sale.data.qtyTotal,4)
  assert.equal(sale.data.cart.length,2)
})

test('收款弹层正在填写时账户余额刷新，保留输入500并重算抵欠与预收', async t => {
  const p = page('customer-detail')
  let balance=1500
  t.mock.method(store,'getCustomer',()=>({id:'wang',name:'王姐',account:{receivable:balance,prepay:0}}))
  p.reloadLedger=() => Promise.resolve()
  await p.fillCustomer('wang')
  p.openPay()
  p.onPayAmount({detail:{value:'500'}})
  balance=200
  await p.fillCustomer('wang')
  assert.equal(p.data.payFullText,'200.00')
  assert.equal(p.data.payAmount,'500')
  assert.match(p.data.payFeedback,/300.00.*预收/)
})

test('大字收款核对中欠款发生变化，保留草稿并要求核对新拆分', async t => {
  const p=page('customer-detail')
  Object.assign(p.data,{showPay:true,name:'王姐',receivable:1500})
  p.applyPay({payAmount:'500'})
  const toasts=[]
  global.wx={showToast:options=>toasts.push(options.title)}
  t.after(()=>{delete global.wx})
  let writes=0
  t.mock.method(store,'addPayment',async()=>{writes++;return {amount:500,prepayAdded:300}})
  p.fillCustomer=()=>{}
  p.reviewBooking=async()=>{p.applyPay({receivable:200});return true}
  await p.submitPay()
  assert.equal(writes,0)
  assert.equal(p.data.showPay,true)
  assert.equal(p.data.paySubmitting,false)
  assert.match(p.data.payFeedback,/300.00/)
  assert.match(toasts.join(''),/重新核对/)
})

test('大字确认记账后显示保存中，失败收起遮罩保留草稿，成功显示回执', async t => {
  let component
  global.Component = def => { component=def }
  delete require.cache[require.resolve('../senior/components/book-review/index')]
  require('../senior/components/book-review/index')
  t.after(() => { delete global.Component; delete global.Page })
  const panel = Object.assign({data:{...component.data},setData(patch){Object.assign(this.data,patch)}},component.methods)
  let page
  global.Page = def => { page=def }
  let release, succeed=false
  require('../senior/transaction-page')({data:{raw:'268'},selectComponent:()=>panel,async submit(){
    if (!await this.reviewBooking('核对销售单',['实收 ¥268'])) return
    await new Promise(resolve=>{release=resolve})
    if (succeed) this.bookingDone('销售已记账',['实收 ¥268'],[])
  }})
  for(const saved of [false,true]){
    succeed=saved
    const attempt=page.submit()
    assert.equal(panel.data.state,'review')
    panel.confirm()
    await Promise.resolve()
    assert.equal(panel.data.state,'saving')
    panel.confirm()
    assert.equal(panel.data.state,'saving')
    release()
    await attempt
    assert.equal(panel.data.state,saved?'done':'')
    assert.equal(page.data.raw,'268')
  }
})

test('大字读账失败页保留当前店名，重试触发当前页面读取，回工作台走大字首页', t => {
  const fs = require('node:fs')
  const path = require('node:path')
  let options
  global.Component = definition => { options=definition }
  global.wx = {reLaunch: ({url}) => { target=url }}
  t.after(() => { delete global.wx; delete global.Component })
  let target=''
  t.mock.method(store,'getShopName',()=>'聚友纺织')
  require('../senior/components/ledger-error/index')
  const events=[]
  const instance={data:{},setData(patch){Object.assign(this.data,patch)},triggerEvent(name){events.push(name)}}
  options.lifetimes.attached.call(instance)
  assert.equal(instance.data.shopName,'聚友纺织')
  options.methods.retry.call(instance)
  options.methods.home.call(instance)
  assert.deepEqual(events,['retry'])
  assert.equal(target,'/senior/index/index')
  const markup=fs.readFileSync(path.join(__dirname,'../senior/components/ledger-error/index.wxml'),'utf8')
  assert.match(markup,/wx:if="{{retryable}}"[^>]*bindtap="retry"/)
  for(const screen of ['sale','sale-return','customer-detail','records','record-edit','purchase','stock-take','adjust','convert']){
    const dir=path.join(__dirname,'../senior',screen)
    const template=fs.readFileSync(path.join(dir,screen+'.wxml'),'utf8')
    assert.match(template,/<ledger-error\b[^>]+bind:retry="\w+"/,screen)
    assert.equal(require(path.join(dir,screen+'.json')).usingComponents['ledger-error'],'/senior/components/ledger-error/index')
  }
})


test('保存或删除流水后可以安全返回，两种界面直达和退栈失败都有列表出口', async t => {
  let activeShop = 'A'
  let stack = []
  let target = ''
  let backCalls = 0
  let callback
  let delayed
  const writes = []
  const previousWx = global.wx
  const previousPages = global.getCurrentPages
  t.after(() => { global.wx = previousWx; global.getCurrentPages = previousPages })
  t.mock.method(store, 'getShopId', () => activeShop)
  t.mock.method(store, 'updateRecord', async id => { writes.push('save-' + id) })
  t.mock.method(store, 'deleteRecord', async id => { writes.push('delete-' + id) })
  global.getCurrentPages = () => stack
  global.wx = {
    showToast() {},
    navigateBack(options) { backCalls++; callback = options },
    switchTab(options) { target = options.url; if (options.complete) options.complete() },
    reLaunch(options) { target = options.url; if (options.complete) options.complete() }
  }
  const timer = t.mock.method(global, 'setTimeout', fn => { delayed = fn })
  function mount(prefix) {
    const p = page('record-edit')
    p.route = prefix + '/record-edit/record-edit'
    p.recordRequest = { shopId: activeShop }
    Object.assign(p.data, { id: 'R', recordState: 'ready', editing: true, isPay: true, amount: '12' })
    let accepted = true
    p.selectComponent = () => ({ open: async () => ({ confirm: accepted }) })
    stack = [p]
    target = ''
    return { p, accept(value) { accepted = value } }
  }
  for (const prefix of ['pages', 'senior']) {
    for (const action of ['save', 'remove']) {
      const { p, accept } = mount(prefix)
      const count = writes.length
      if (action === 'remove') {
        accept(false)
        await p.remove()
        assert.equal(writes.length, count)
        accept(true)
      }
      await Promise.all([p[action](), p[action]()])
      assert.equal(writes.length, count + 1)
      assert.equal(p.data.editing, false, '已提交的表单立即退出编辑')
      assert.equal(p.data.recordState, 'completed')
      delayed()
      assert.equal(target, '/' + prefix + '/records/records', '直接进入详情会回本版流水')
      await p[action]()
      assert.equal(writes.length, count + 1, '返回期间重复点击不能再写入')
    }
  }
  const { p } = mount('pages')
  stack = [{ route: 'pages/records/records' }, p]
  await p.save()
  delayed()
  assert.equal(backCalls, 1)
  stack.push({ route: 'pages/customers/customers' })
  callback.fail()
  assert.equal(target, '', '退栈失败回包不能带走已经打开的其他页面')
  stack.pop()
  p.leaveCompletedRecord()
  callback.fail()
  assert.equal(target, '/pages/records/records', '在原页退栈失败后仍可去流水')
  const hidden = mount('senior').p
  await hidden.remove()
  activeShop = 'B'
  delayed()
  assert.equal(target, '', '旧店保存或删除的延时路由不能带走新店')
  timer.mock.restore()
})
