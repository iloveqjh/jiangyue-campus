import { onScopeDispose } from 'vue'
import { element, renderer } from './media-component-renderer.mjs'

// Expose raw bindings to script tests while Vue owns the lifecycle and watchers.
// The existing fixture scope can own several pages, each with its own instance.
export function mountSetup(scope, setup) {
  let bindings
  const app = renderer.createApp({
    setup() {
      bindings = setup()
      return () => null
    },
  })
  // No template ref exists here. The H5 keyboard hooks still use instanceof.
  const needsElement = !('HTMLElement' in globalThis)
  if (needsElement)
    globalThis.HTMLElement = class {}
  try {
    app.mount(element('test-page'))
  }
  finally {
    if (needsElement)
      delete globalThis.HTMLElement
  }
  scope.run(() => onScopeDispose(() => app.unmount()))
  return bindings
}

// The floating assistant registers document and visual viewport listeners on mount.
export function h5Viewport(context) {
  // Node 24 does not match the browser's boolean capture shorthand on removal.
  class TestDocument extends EventTarget {
    removeEventListener(type, callback, options) {
      super.removeEventListener(type, callback, typeof options === 'boolean' ? { capture: options } : options)
    }
  }
  const document = new TestDocument()
  const visualViewport = new EventTarget()
  globalThis.window = { visualViewport }
  globalThis.document = document
  context.after(() => {
    delete globalThis.window
    delete globalThis.document
  })
  return { visualViewport, document }
}
