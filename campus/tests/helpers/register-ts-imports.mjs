import { registerHooks } from 'node:module'

const sourceRoot = new URL('../../src/', import.meta.url).href

// Node strips TypeScript but does not resolve the extensionless imports used by Vite.
// Keep this fallback restricted to relative imports within application source.
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context)
    }
    catch (error) {
      const relative = specifier.startsWith('./') || specifier.startsWith('../')
      if (error.code !== 'ERR_MODULE_NOT_FOUND' || !relative || !context.parentURL?.startsWith(sourceRoot) || /\.[^/]+$/.test(specifier))
        throw error
      return nextResolve(`${specifier}.ts`, context)
    }
  },
})
