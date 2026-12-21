import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { compileScript, parse } from 'vue/compiler-sfc'
import { load as loadPage, resolve as resolvePage } from './store-integration-loader.mjs'

const extraPages = ['/src/pages/shops/index.vue', '/src/pages/shops/mine.vue', '/src/pages/shops/manage.vue', '/src/pages/nearby/index.vue']

export function resolve(specifier, context, nextResolve) {
  if (specifier === '../../repositories/shops' && context.parentURL?.endsWith('.vue')) {
    const productionRepository = new URL('../../src/repositories/shops.ts', import.meta.url)
    const source = `export { shopDetailUrl, shopMutationRequest, shopPreviewActorEvent } from '${productionRepository.href}'; export const shopPreviewEnabled = true; export const shopFeatureAvailable = () => globalThis.__campusTestShopFeature; export const shopRepository = new Proxy({}, { get: (_, key) => globalThis.__campusTestShopRepository[key] })`
    return { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true }
  }
  if (specifier.endsWith('.vue') && extraPages.some(path => new URL(specifier, context.parentURL).href.endsWith(path)))
    return nextResolve(specifier, context)
  return resolvePage(specifier, context, nextResolve)
}

export function load(url, context, nextLoad) {
  if (!extraPages.some(path => url.endsWith(path)))
    return loadPage(url, context, nextLoad)
  const filename = fileURLToPath(url)
  const { descriptor } = parse(readFileSync(filename, 'utf8'), { filename })
  const script = compileScript(descriptor, { id: 'shop-directory-test' })
  const { outputText } = ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } })
  return { format: 'module', source: outputText, shortCircuit: true }
}
