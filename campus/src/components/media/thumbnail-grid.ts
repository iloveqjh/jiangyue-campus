import type { Ref } from 'vue'
import type { PostMediaItem } from '../../services/media/view'
import { computed, getCurrentInstance, nextTick } from 'vue'
import { postMediaLayout } from '../../services/media/view'

interface GridProps {
  items: PostMediaItem[]
  privateThumbnails?: boolean
  inline?: boolean
  inViewport?: boolean
}

interface ThumbnailLoader {
  active: () => boolean
  opened: Ref<boolean>
  skip: (id: string) => boolean
  load: (id: string) => Promise<void>
}

export function useThumbnailGrid(props: GridProps, loader: ThumbnailLoader) {
  const instance = getCurrentInstance()?.proxy
  let epoch = 0
  const layout = computed(() => postMediaLayout(props.items))
  const gridThumbnails = new Map<string, Promise<void>>()
  const thumbnailRows = new Set([0])
  const rowObservers = new Map<number, ReturnType<typeof uni.createIntersectionObserver>>()

  function reset() {
    epoch++
    for (const observer of rowObservers.values())
      observer.disconnect()
    rowObservers.clear()
    thumbnailRows.clear()
    thumbnailRows.add(0)
    gridThumbnails.clear()
  }

  function loadVisibleThumbnails() {
    if (!props.privateThumbnails || loader.opened.value || !loader.active() || (props.inline && props.inViewport === false))
      return
    const count = 3
    const items = props.items.filter((_, index) => thumbnailRows.has(Math.floor(index / layout.value.columns)))
    for (const { id } of items) {
      if (gridThumbnails.size >= count)
        return
      if (gridThumbnails.has(id) || loader.skip(id))
        continue
      const request = loader.load(id)
      gridThumbnails.set(id, request)
      void request.then(() => {
        if (gridThumbnails.get(id) !== request)
          return
        gridThumbnails.delete(id)
        loadVisibleThumbnails()
      })
    }
  }

  async function observeGrid() {
    if (!props.privateThumbnails || !loader.active() || !props.items.length || (props.inline && !props.inViewport))
      return
    // Warm only the first row. A barely visible card should not start downloading every thumbnail.
    loadVisibleThumbnails()
    const rowCount = Math.ceil(props.items.length / layout.value.columns)
    if (rowCount <= 1)
      return
    const version = epoch
    await nextTick()
    if (version !== epoch)
      return
    for (let row = 1; row < rowCount; row++) {
      if (thumbnailRows.has(row) || rowObservers.has(row))
        continue
      try {
        const observer = uni.createIntersectionObserver(instance)
        rowObservers.set(row, observer)
        observer.relativeToViewport().observe(`.post-media-row-${row}`, (entry) => {
          if (version !== epoch || rowObservers.get(row) !== observer || entry.intersectionRatio <= 0)
            return
          rowObservers.delete(row)
          observer.disconnect()
          thumbnailRows.add(row)
          loadVisibleThumbnails()
        })
      }
      catch {
        // An unavailable observer must not leave a permanent placeholder.
        rowObservers.get(row)?.disconnect()
        rowObservers.delete(row)
        thumbnailRows.add(row)
      }
    }
    loadVisibleThumbnails()
  }

  return { layout, reset, observe: observeGrid, resume: loadVisibleThumbnails, pending: (id: string) => gridThumbnails.get(id) }
}
