import type { Router } from 'vue-router'
import { nextTick, watch } from 'vue'
import { reducedMotion } from './motion'

const routes = ['pages/index', 'pages/campus', 'pages/publish', 'pages/assistant/index', 'pages/profile']

// Enhance the real uni-app bar. Its links, router, themed assets and unread dot
// stay live. No intermediate click (including on the draft page) during a drag.
export function installWebDock(router: Router) {
  let sync: ReturnType<typeof attach> | undefined
  function update() {
    const route = router.currentRoute.value.meta.route
    const index = routes.indexOf(String(route))
    sync ??= attach()
    sync?.(index)
  }
  router.afterEach(() => nextTick(update))
  void router.isReady().then(() => nextTick(update))
}

interface Touch {
  id: number
  left: number
  top: number
  width: number
  x: number
  y: number
  dragging: boolean
}

function attach() {
  const bar = document.querySelector<HTMLElement>('uni-tabbar .uni-tabbar')
  const items = Array.from(bar?.querySelectorAll<HTMLElement>('.uni-tabbar__item') ?? [])
  if (!bar || items.length !== routes.length)
    return

  let active = -1
  let touch: Touch | undefined
  let blockClick = false
  let settling = false
  const dock = bar
  dock.classList.add('jy-dock')
  dock.setAttribute('role', 'navigation')
  dock.setAttribute('aria-label', '主要导航')

  function slide(position: number, ms: number) {
    dock.style.setProperty('--jy-duration', `${ms}ms`)
    dock.style.setProperty('--jy-left', `${position * 100}%`)
  }
  function reset(ms = 145) {
    if (touch)
      blockClick = true
    touch = undefined
    dock.classList.remove('jy-drag')
    items.forEach(item => item.classList.remove('jy-down', 'jy-near'))
    if (active >= 0)
      slide(active, ms)
  }
  function move(e: PointerEvent) {
    const s = touch
    if (!s || s.id !== e.pointerId)
      return
    const dx = Math.abs(e.clientX - s.x)
    const dy = Math.abs(e.clientY - s.y)
    const x = e.clientX - s.left
    const y = e.clientY - s.top
    if (x < -14 || x > s.width + 14 || y < -14 || y > 86 || (!s.dragging && dy >= 7 && dy > dx)) {
      reset()
      return
    }
    if (!s.dragging && dx < 7)
      return
    s.dragging = true
    blockClick = true
    const pos = Math.min(4, Math.max(0, x * 5 / s.width - 0.5))
    dock.classList.add('jy-drag')
    items.forEach((item, i) => {
      item.classList.remove('jy-down', 'jy-land')
      item.classList.toggle('jy-near', i === Math.round(pos))
    })
    if (!reducedMotion.value)
      slide(pos, 0)
  }

  items.forEach((item, i) => {
    item.tabIndex = 0
    item.setAttribute('role', 'button')
    item.dataset.slot = String(i)
    item.querySelector('img')?.setAttribute('alt', '')
    item.addEventListener('keydown', (e) => {
      // A native link can still have focus underneath an open bottom sheet.
      const rect = item.getBoundingClientRect()
      if (!dock.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))) {
        if (e.key === 'Enter' || e.key === ' ')
          e.preventDefault()
        return
      }
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        if (!e.repeat)
          item.click()
      }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault()
        items[(i + (e.key === 'ArrowLeft' ? 4 : 1)) % 5]!.focus()
      }
    })
  })
  dock.addEventListener('click', (e) => {
    if (blockClick && e.isTrusted && e.detail !== 0) {
      e.stopImmediatePropagation()
      e.preventDefault()
    }
  }, true)
  document.addEventListener('pointerdown', (e) => {
    if (touch && e.pointerId !== touch.id)
      reset()
  }, true)
  dock.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary || touch) {
      reset()
      return
    }
    if (e.button !== 0)
      return
    const { left, width, top } = dock.getBoundingClientRect()
    if (!width || e.clientY - top > 72)
      return
    const i = Math.floor((e.clientX - left) * 5 / width)
    blockClick = false
    settling = false
    touch = { id: e.pointerId, x: e.clientX, y: e.clientY, left, width, top, dragging: false }
    items[i]?.classList.add('jy-down')
    items[i]?.setPointerCapture?.(e.pointerId)
  })
  dock.addEventListener('pointermove', move)
  dock.addEventListener('pointerup', (e) => {
    move(e)
    const s = touch
    if (!s || s.id !== e.pointerId)
      return
    touch = undefined
    items.forEach(item => item.classList.remove('jy-down', 'jy-near'))
    if (!s.dragging)
      return
    const index = Math.max(0, Math.min(4, Math.floor((e.clientX - s.left) * 5 / s.width)))
    dock.classList.remove('jy-drag')
    slide(index, 145)
    if (index !== active) {
      settling = true
      items[index]!.click()
    }
  })
  dock.addEventListener('pointercancel', () => reset())
  dock.addEventListener('lostpointercapture', (e) => {
    if (e.pointerId === touch?.id)
      reset()
  })
  window.addEventListener('blur', () => reset(0))
  window.addEventListener('resize', () => reset(0))
  document.addEventListener('visibilitychange', () => reset(0))
  watch(reducedMotion, (quiet) => {
    dock.classList.toggle('jy-quiet', quiet)
    reset(0)
  }, { immediate: true })
  return (index: number) => {
    if (touch)
      reset(0)
    const step = active < 0 || index < 0 ? 0 : Math.abs(index - active)
    active = index
    if (index < 0)
      return
    slide(index, settling ? 145 : step ? 185 + step * 15 : 0)
    settling = false
    items.forEach((item, i) => {
      item.setAttribute('aria-current', index === i ? 'page' : 'false')
      item.classList.toggle('jy-land', i === index && !!step && !reducedMotion.value)
    })
    if (step && !reducedMotion.value)
      document.querySelector('uni-page-body')?.animate?.([{ opacity: 0.84 }, { opacity: 1 }], { duration: 135, easing: 'ease-out' })
  }
}
