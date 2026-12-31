// H5 mounts a single album outside the page. Closing a stale component must
// not dismiss a newer album or leave private pictures above the next page.
let owner: object | undefined

export function createResourcePreview() {
  const session = {}
  function open(options: Parameters<typeof uni.previewImage>[0]) {
    // #ifdef H5
    owner = session
    // #endif
    uni.previewImage(options)
  }
  function close() {
    // #ifdef H5
    if (owner !== session)
      return
    owner = undefined
    uni.closePreviewImage?.({ fail() { /* Already dismissed by the user. */ } })
    // #endif
  }
  return { open, close }
}
