module.exports = function registerPage(Page) {
  const store = require('../../utils/store')
  const util = require('../../utils/util')
  const messages = require('../../utils/messages')
  const confirmDialogUtil = require('../../utils/confirm-dialog')

  // 与 pages/shop/shop.js 同一个理由：wx.showModal 的 confirmColor 只吃字面量。
  // 稿 red/600 3:37 = #DB2626（= app.wxss 的 --color-red-600）。
  const DANGER_RED = '#DB2626'

  Page({
    data: {
      openid: '',
      members: [],
      isOwner: false,
      memberWorking: false,
      newOpenid: '',
      newDisplayName: '',
      shopName: '',
      pageLoading: true,
      // `store.readyOrFailure()` 失败时屏上留的错误卡（稿 state/error 3:759 /
      // state/error/blocking（不可重试）4:1041）。`loadErrorText` 空串 = 没出错。
      // 可重试与不可重试是**两种**错误态，不可重试的那种不给重试按钮
      //（docs/ui-scale.md「新页面要」第 5 条）。三句话都由 store 给，本页不自己写。
      loadErrorTitle: '',
      loadErrorText: '',
      loadErrorRetry: false
    },

    isCurrent(request) {
      return !!request && this.memberRequest === request && request.shopId === store.getShopId()
    },

    async onShow() {
      // `ready()` 只说「不行」；`readyOrFailure()` 还说为什么 —— 没选店 / 被移出店铺
      // 那一类点重试不会好，对它们写「检查网络后重试」是错的诊断。文案与看板的阻断卡
      // 同源，取舍写在 utils/store.js 的 readyOrFailure 上。报错仍然只报一次：
      // showError 在 store 里已经报过，这里只负责别把屏留成一张空列表。
      const ready = store.readyOrFailure()
      const request = { shopId: store.getShopId() }
      const sameShop = this.lastMemberShop === request.shopId
      const draft = sameShop && this.data.members.find(item => item.editing)
      if (this.removeDialog) {
        this.removeDialog.close()
        this.removeDialog = null
      }
      if (this.lastMemberShop != null && !sameShop) {
        this.setData({ newOpenid: '', newDisplayName: '' })
      }
      this.lastMemberShop = request.shopId
      this.memberRequest = request
      this.setData({
        pageLoading: true, members: [], isOwner: false, openid: '', shopName: '',
        loadErrorTitle: '', loadErrorText: '', loadErrorRetry: false
      })
      const failure = await ready
      if (!this.isCurrent(request)) return
      if (failure) {
        this.setData({
          pageLoading: false,
          loadErrorTitle: failure.title,
          loadErrorText: failure.text,
          loadErrorRetry: failure.retryable
        })
        return
      }
      try {
        const openid = await store.whoami()
        if (!this.isCurrent(request)) return
        const res = await store.listMembers()
        if (!this.isCurrent(request)) return
        const isOwner = res.role === 'owner'
        this.setData({
          pageLoading: false,
          openid: openid,
          shopName: store.getShopName(),
          isOwner: isOwner,
          members: (res.members || []).map(function (item) {
            const displayName = String(item.displayName || '').trim()
            const isOwnerRole = item.role === 'owner'
            const isMe = item.openid === openid
            const editing = !!(draft && draft.openid === item.openid && (isOwner || isMe))
            // 稿 15:253 逐字：「称呼可选，留空显示「还没写称呼」，之后随时「改称呼」」。
            // 「还没写称呼」这五个字被 tests/ui-scale.test.js:195 钉着，不许改。
            return Object.assign({}, item, {
              displayName: displayName,
              displayTitle: displayName || '还没写称呼',
              // 稿 tag/role 4:543 的样张就是「店主 · 我」，自称口径同 docs/ui-scale.md
              roleTagText: (isOwnerRole ? '店主' : '店员') + (isMe ? ' · 我' : ''),
              isOwnerRole: isOwnerRole,
              isMe: isMe,
              // 服务端 updateMember 允许「owner 或本人」（ledger-core.js:756-758）。
              // 稿注 4:582 把它写窄成「仅店主」，但同一份稿的 15:253 又不限角色，
              // 两条打架时取与服务端一致的那条（规格 5.7）。
              canEditName: isOwner || isMe,
              editing: editing,
              editName: editing ? draft.editName : displayName
            })
          })
        })
      } catch (error) {
        if (!this.isCurrent(request)) return
        const blocked = messages.isPermanent(error)
        this.setData({
          pageLoading: false,
          loadErrorTitle: blocked ? '暂时无法查看成员' : '成员名单没读到',
          loadErrorText: blocked ? messages.forStaff(error).text : '请检查网络后重试。',
          loadErrorRetry: !blocked
        })
      }
    },

    onHide() {
      this.memberRequest = null
      if (this.removeDialog) this.removeDialog.close()
    },

    onUnload() {
      this.onHide()
    },

    async runMemberAction(action) {
      const request = this.memberRequest
      if (this.memberWrite || !this.isCurrent(request)) return
      this.memberWrite = request
      this.setData({ memberWorking: true })
      try {
        await action(request)
      } catch (error) {
        if (this.isCurrent(request)) util.showError(error)
      } finally {
        this.memberWrite = null
        this.setData({ memberWorking: false })
      }
    },

    // 错误卡上那枚「重试」。整条 onShow 重走一遍，不另开一条加载路径 —— 另开一条就
    // 会有「重试成功了但页面没按 onShow 的样子装好」这种两说。
    reload() {
      return this.onShow()
    },

    onNewOpenid(e) {
      this.setData({ newOpenid: e.detail.value })
    },

    onNewDisplayName(e) {
      this.setData({ newDisplayName: e.detail.value })
    },

    // 稿 15:251 逐字：「状态机：身份码为空报「请填写店员 openid」；重复添加报
    // 「已经是本店成员」；成功 toast「已添加店员」，列表多一行」。三句都由服务端给
    // （ledger-core.js:721 / :728），客户端不预判、不在页面里另写一份校验 ——
    // 写了就是第二份实现，而且两份迟早会分叉。
    addMember() {
      return this.runMemberAction(async request => {
        if (!this.data.isOwner) return
        await store.addMember(this.data.newOpenid, '', this.data.newDisplayName)
        if (!this.isCurrent(request)) return
        this.setData({ newOpenid: '', newDisplayName: '' })
        wx.showToast({ title: '已添加店员', icon: 'success' })
        await this.onShow()
      })
    },

    startEditName(e) {
      const openid = e.currentTarget.dataset.openid
      this.setData({
        members: this.data.members.map(function (item) {
          const editing = item.openid === openid
          return Object.assign({}, item, {
            editing: editing,
            editName: editing ? item.displayName : item.editName
          })
        })
      })
    },

    onEditName(e) {
      const openid = e.currentTarget.dataset.openid
      const value = e.detail.value
      this.setData({
        members: this.data.members.map(function (item) {
          if (item.openid !== openid) return item
          return Object.assign({}, item, { editName: value })
        })
      })
    },

    cancelEditName() {
      this.setData({
        members: this.data.members.map(function (item) {
          return Object.assign({}, item, { editing: false, editName: item.displayName })
        })
      })
    },

    saveDisplayName(e) {
      const openid = e.currentTarget.dataset.openid
      const member = this.data.members.find(item => item.openid === openid)
      return this.runMemberAction(async request => {
        if (!member || !member.canEditName) return
        await store.updateMember(openid, member.editName)
        if (!this.isCurrent(request)) return
        this.cancelEditName()
        wx.showToast({ title: '已保存称呼', icon: 'success' })
        await this.onShow()
      })
    },

    // 稿 dialog/移出成员 7:267（本体 dialog/confirm-danger 4:1017）：
    // 标题点名、正文列三条连带影响、末行「移出不影响已经记下的账。」，确认钮写「移出」。
    // 移出是危险三级里最轻的一级（可逆：把身份码再发一次就能加回），所以视觉是红字链、
    // 确认只有一道；但**这一道不能省** —— 服务端只挡「不是店主」和「最后一位店主」，
    // 挡不住点错人，而列表里两行名字可能只差一个字。
    // 第二条影响稿上写的是「历史流水里经手人仍显示「小陈」」，这里改成不带名字的说法：
    // 没写称呼的成员会读成「仍显示「还没写称呼」」，而不带名字的句子在所有情况下都成立。
    removeMember(e) {
      const openid = e.currentTarget.dataset.openid
      const member = this.data.members.find(item => item.openid === openid)
      return this.runMemberAction(async request => {
        if (!this.data.isOwner || !member || member.isMe) return
        const dialog = this.selectComponent('#confirmDialog')
        this.removeDialog = dialog
        const result = await dialog.open(confirmDialogUtil.removeMemberOpts(member.displayName || '这位店员'))
        if (this.removeDialog === dialog) this.removeDialog = null
        if (!result.confirm || !this.isCurrent(request)) return
        await store.removeMember(openid)
        if (!this.isCurrent(request)) return
        if (this.showActionReceipt) {
          this.showActionReceipt('店员已移出', '「' + (member.displayName || member.openid) + '」已从「' +
            this.data.shopName + '」移出。历史流水仍然保留。', '查看成员名单')
        } else wx.showToast({ title: '已移出', icon: 'success' })
        await this.onShow()
      })
    }
  })
}
