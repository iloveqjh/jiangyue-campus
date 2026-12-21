import type { Ref } from 'vue'
import { ref } from 'vue'

interface TouchPoint { clientX: number, clientY: number }

export function useGalleryGestures(opened: Ref<boolean>, canZoom: Ref<boolean>, step: (delta: number) => void) {
  const zoomed = ref(false)
  const initialScale = ref(1)
  const zoomRevision = ref(0)
  let swipeStart: TouchPoint | undefined

  function resetZoom(scale = 1) {
    initialScale.value = scale
    zoomed.value = scale > 1
    swipeStart = undefined
    zoomRevision.value++
  }

  function toggleZoom() {
    if (!canZoom.value)
      return
    const nextScale = zoomed.value ? 1 : 2
    // A pinch can move away from the last scale sent to the native view.
    // Remount only when the native property would otherwise receive no update.
    if (nextScale === initialScale.value) {
      resetZoom(nextScale)
    }
    else {
      initialScale.value = nextScale
      zoomed.value = nextScale > 1
      swipeStart = undefined
    }
  }

  function onScale(event: { detail: { scale: number }, currentTarget?: { dataset?: Record<string, unknown> } }) {
    if (!opened.value || Number(event.currentTarget?.dataset?.frame) !== zoomRevision.value || !Number.isFinite(event.detail.scale))
      return
    zoomed.value = event.detail.scale > 1.01
    if (zoomed.value)
      swipeStart = undefined
  }

  function startSwipe(event: { touches: readonly TouchPoint[] }) {
    swipeStart = opened.value && !zoomed.value && event.touches.length === 1 ? event.touches[0] : undefined
  }

  function cancelSwipe() {
    swipeStart = undefined
  }

  function endSwipe(event: { touches: readonly TouchPoint[], changedTouches: readonly TouchPoint[] }) {
    const start = swipeStart
    cancelSwipe()
    const end = event.changedTouches[0]
    if (!opened.value || zoomed.value || !start || !end || event.touches.length)
      return
    const dx = end.clientX - start.clientX
    const dy = end.clientY - start.clientY
    if (Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy) * 1.5)
      step(dx < 0 ? 1 : -1)
  }

  return { zoomed, initialScale, zoomRevision, resetZoom, toggleZoom, onScale, startSwipe, cancelSwipe, endSwipe }
}
