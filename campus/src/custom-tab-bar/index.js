/* global Component, getApp, getCurrentPages, wx */
const tabs = [
  { route: 'pages/index', title: '首页', icon: 'home' },
  { route: 'pages/campus', title: '校园', icon: 'community' },
  { route: 'pages/publish', title: '发布', icon: 'publish' },
  { route: 'pages/assistant/index', title: '助手', icon: 'assistant' },
  { route: 'pages/profile', title: '我的', icon: 'profile' },
]

function current() {
  const pages = getCurrentPages()
  return tabs.findIndex(tab => tab.route === pages[pages.length - 1]?.route)
}

function shared() {
  const app = getApp()
  return app.jyDock || (app.jyDock = {})
}

function travel(from, to, drag) {
  return { from, to, duration: drag ? 145 : 185 + 15 * Math.abs(from - to), start: Date.now() }
}

// Each tab owns a native component. The handoff contains only coordinates and
// time. It cannot select a page, change its payload, or replay an old visit.
function frame(action, previous) {
  const elapsed = Math.max(0, Date.now() - action.start)
  return { from: action.from * 100, pos: action.to * 100, ms: action.duration, elapsed, moving: elapsed < action.duration, alternate: !previous.alternate }
}

Component({
  data: {
    tabs,
    selected: -1,
    pos: 0,
    from: 0,
    ms: 0,
    elapsed: 0,
    moving: false,
    landing: false,
    quiet: false,
    dark: false,
    dot: false,
    epoch: 0,
  },
  lifetimes: {
    attached() {
      this.theme = ({ theme }) => this.setData({ dark: theme === 'dark' })
      wx.onThemeChange?.(this.theme)
      this.theme({ theme: wx.getAppBaseInfo?.().theme })
    },
    ready() {
      this.align()
      this.measure()
    },
    detached() {
      wx.offThemeChange?.(this.theme)
      this.away = true
    },
  },
  pageLifetimes: {
    show() {
      this.away = false
      this.align()
      this.measure()
    },
    hide() {
      this.away = true
      this.lastVisit = false
      this.setData({ epoch: this.data.epoch + 1, moving: false, landing: false })
    },
    resize() {
      this.setData({ epoch: this.data.epoch + 1, box: null, moving: false, landing: false })
      this.measure()
    },
  },
  methods: {
    measure() {
      this.createSelectorQuery().select('.dock').boundingClientRect((box) => {
        if (box && box.width && !this.away)
          this.setData({ box: { left: box.left, top: box.top, width: box.width } })
      }).exec()
    },
    updateDock() {
      const { dot, quiet, suspend } = shared()
      if (suspend) {
        const state = shared()
        state.next = state.after = state.flight = state.handoff = null
        this.setData({ epoch: this.data.epoch + 1, pos: this.data.selected * 100, moving: false, landing: false })
        return
      }
      if (this.data.quiet !== !!quiet)
        this.setData({ quiet: !!quiet, moving: false, landing: false, epoch: this.data.epoch + 1 })
      if (this.data.dot !== !!dot)
        this.setData({ dot: !!dot })
    },
    align() {
      const selected = current()
      if (selected < 0)
        return
      const state = shared()
      const action = state.handoff
      const same = this.lastVisit && this.data.selected === selected && this.data.pos === selected * 100
      const resume = !state.quiet && action && action.to === selected && Date.now() - action.start < action.duration
      if (resume)
        state.handoff = null
      this.setData({
        selected,
        dark: wx.getAppBaseInfo?.().theme === 'dark',
        quiet: !!state.quiet,
        dot: !!state.dot,
        ...(resume ? { ...frame(action, this.data), landing: true } : same ? {} : { pos: selected * 100, moving: false, landing: false }),
      })
      this.lastVisit = true
      this.follow()
    },
    // switchTab success and the destination's ready/show can arrive in either order.
    follow() {
      const state = shared()
      if (this.away || state.suspend || state.next == null || state.after !== current() || this.data.selected !== state.after)
        return
      const next = state.next
      state.next = state.after = null
      if (next !== this.data.selected)
        this.choose({ index: next })
    },
    choose({ index, from, cancelled }) {
      const state = shared()
      const source = current()
      if (this.away || state.suspend || source < 0 || this.data.selected !== source || !tabs[index])
        return
      if (cancelled) {
        const target = state.next ?? state.flight?.to ?? source
        this.setData({ ...frame(travel(from, target, true), this.data), epoch: this.data.epoch + 1, landing: false })
        return
      }
      const drag = typeof from === 'number'
      const action = travel(drag ? from : source, index, drag)
      this.setData({ ...frame(action, this.data), epoch: this.data.epoch + 1, landing: false })
      if (state.flight) {
        state.next = index
        return
      }
      state.next = state.after = null
      if (source === index)
        return
      state.handoff = state.flight = action
      const finish = (failed) => {
        if (state.flight !== action)
          return
        state.flight = null
        if (state.next != null)
          state.after = failed ? source : index
        if (failed) {
          state.handoff = null
          this.setData({ ...frame(travel(index, source, true), this.data), epoch: this.data.epoch + 1 })
          if (state.next == null)
            wx.showToast({ title: '切换失败，请重试', icon: 'none' })
        }
        if (state.next != null && !state.suspend) {
          const pages = getCurrentPages()
          pages[pages.length - 1]?.getTabBar?.()?.follow?.()
        }
      }
      wx.switchTab({
        url: `/${tabs[index].route}`,
        success: () => finish(false),
        fail: () => finish(true),
      })
    },
  },
})
