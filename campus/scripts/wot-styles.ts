import type { Plugin } from 'vite'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compileAsync } from 'sass'

// This Uni compiler still calls sass.render for lang="scss". Wot ships sidecar
// stylesheets with a single @use. Compile only that exact pattern. Keeping a
// plain style block lets Uni/PostCSS process platform units and the local font.
const wotSidecar = /<style\s+lang=["']scss["']\s*>\s*@use\s+['"]\.\/index\.scss['"]\s*;\s*<\/style>/

export function wotStyles(): Plugin {
  return {
    name: 'wot-sidecar-styles',
    enforce: 'pre',
    async transform(source, id) {
      if (!id.endsWith('.vue') || !id.replaceAll('\\', '/').includes('/node_modules/@wot-ui/ui/components/') || !wotSidecar.test(source))
        return

      const result = await compileAsync(join(dirname(id), 'index.scss'), { charset: false })
      for (const url of result.loadedUrls) {
        if (url.protocol === 'file:')
          this.addWatchFile(fileURLToPath(url))
      }
      return source.replace(wotSidecar, () => `<style>${result.css}</style>`)
    },
  }
}
