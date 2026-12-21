import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { createRenderer } from 'vue'
import { compileScript, compileTemplate, parse } from 'vue/compiler-sfc'

const testsRoot = new URL('../', import.meta.url)
export const dataModule = source => `data:text/javascript,${encodeURIComponent(source)}`
const vueUrl = import.meta.resolve('vue')
const platform = dataModule(`import { getCurrentInstance } from ${JSON.stringify(vueUrl)}
function register(name, callback) {
  const page = getCurrentInstance().root
  const hooks = page[name] ??= []
  hooks.push(callback)
}
export const onLoad = callback => register('onLoad', callback)
export const onReady = callback => register('onReady', callback)
export const onReachBottom = callback => register('onReachBottom', callback)
export const onShareAppMessage = callback => register('onShareAppMessage', callback)
export const onHide = callback => register('onHide', callback)
export const onShow = callback => register('onShow', callback)
export const onUnload = callback => register('onUnload', callback)
`)
const stubComponent = dataModule('export default { render: () => null }')

export function compileComponent(path, modules = {}) {
  const url = new URL(path, testsRoot)
  const { descriptor } = parse(readFileSync(url, 'utf8'), { filename: url.pathname })
  const script = compileScript(descriptor, { id: path, genDefaultAs: 'component' })
  const template = compileTemplate({
    id: path,
    source: descriptor.template.content,
    filename: url.pathname,
    compilerOptions: { bindingMetadata: script.bindings, isCustomElement: tag => ['view', 'text', 'image', 'checkbox', 'checkbox-group', 'scroll-view', 'swiper', 'swiper-item', 'movable-area', 'movable-view', 'page-container'].includes(tag) },
  })
  assert.deepEqual(template.errors, [])
  const { outputText } = ts.transpileModule(`${script.content}\n${template.code}\ncomponent.render = render\nexport default component`, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  })
  return dataModule(outputText.replace(/from (['"])([^'"]+)\1/g, (_, _quote, specifier) => {
    let target
    if (modules[specifier])
      target = modules[specifier]
    else if (specifier === '@dcloudio/uni-app')
      target = platform
    else if (specifier.endsWith('.vue'))
      target = stubComponent
    else if (specifier.startsWith('@/'))
      target = new URL(`../src/${specifier.slice(2)}.ts`, testsRoot).href
    else if (specifier.startsWith('.'))
      target = new URL(`${specifier}.ts`, url).href
    else
      target = import.meta.resolve(specifier)
    return `from ${JSON.stringify(target)}`
  }))
}

export function compileGalleryComponent() {
  const portal = dataModule(`import { h } from ${JSON.stringify(vueUrl)}
export default { setup(_props, { slots }) { return () => h('root-portal', null, slots.default?.()) } }`)
  const frame = compileComponent('../src/components/media/PostMediaViewerFrame.vue', {
    '@wot-ui/ui/components/wd-root-portal/wd-root-portal.vue': portal,
  })
  return compileComponent('../src/components/media/PostMediaGallery.vue', {
    './PostMediaViewerFrame.vue': frame,
  })
}

export function element(tag, text = '') {
  return { tag, text, children: [], props: {}, parent: null, addEventListener() {} }
}

export const renderer = createRenderer({
  createElement: element,
  createText: text => element('#text', text),
  createComment: text => element('#comment', text),
  setText: (node, text) => node.text = text,
  setElementText: (node, text) => node.text = text,
  parentNode: node => node.parent,
  nextSibling: node => node.parent?.children[node.parent.children.indexOf(node) + 1] ?? null,
  patchProp: (node, key, _previous, value) => node.props[key] = value,
  insert(node, parent, anchor) {
    if (node.parent)
      node.parent.children.splice(node.parent.children.indexOf(node), 1)
    parent.children.splice(anchor ? parent.children.indexOf(anchor) : parent.children.length, 0, node)
    node.parent = parent
  },
  remove(node) {
    node.parent.children.splice(node.parent.children.indexOf(node), 1)
    node.parent = null
  },
})

export function byClass(node, className) {
  if (node.props.class?.split(' ').includes(className))
    return node
  for (const child of node.children) {
    const found = byClass(child, className)
    if (found)
      return found
  }
}

export function findComponent(vnode, component) {
  if (vnode?.type === component)
    return vnode.component.setupState
  if (vnode?.component)
    return findComponent(vnode.component.subTree, component)
  if (Array.isArray(vnode?.children)) {
    for (const child of vnode.children) {
      const found = findComponent(child, component)
      if (found)
        return found
    }
  }
}

export function gate() {
  const { promise: ready, resolve: enter } = Promise.withResolvers()
  const { promise: waiting, resolve: release } = Promise.withResolvers()
  return { ready, release, async hold(value) {
    enter()
    await waiting
    return value
  } }
}
