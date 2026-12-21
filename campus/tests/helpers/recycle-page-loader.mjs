import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { compileScript, parse } from 'vue/compiler-sfc'

const pagePath = '/src/pages/community/recycle.vue'
export function resolve(specifier, context, nextResolve) {
  if (specifier.endsWith('/recycle.vue'))
    return { url: new URL(specifier, context.parentURL).href, shortCircuit: true }
  if (context.parentURL?.endsWith(pagePath) && specifier === '@dcloudio/uni-app') {
    const hooks = ['onHide', 'onPullDownRefresh', 'onReachBottom', 'onShow', 'onUnload']
    return { url: `data:text/javascript,${encodeURIComponent(hooks.map(name => `export const ${name} = callback => globalThis.__campusTestHooks.${name} = callback`).join(';'))}`, shortCircuit: true }
  }
  if (context.parentURL?.endsWith(pagePath) && specifier.endsWith('.vue'))
    return { url: 'data:text/javascript,export default {}', shortCircuit: true }
  return nextResolve(specifier, context)
}
export function load(url, context, nextLoad) {
  if (!url.endsWith(pagePath))
    return nextLoad(url, context)
  const { descriptor } = parse(readFileSync(fileURLToPath(url), 'utf8'), { filename: fileURLToPath(url) })
  const script = compileScript(descriptor, { id: 'recycle-page-integration' })
  const { outputText } = ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } })
  return { format: 'module', source: outputText, shortCircuit: true }
}
