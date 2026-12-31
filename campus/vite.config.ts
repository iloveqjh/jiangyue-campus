import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath, URL } from 'node:url'

import Uni from '@uni-helper/plugin-uni'
import Components from '@uni-helper/vite-plugin-uni-components'
import { WotV2Resolver, ZPagingResolver } from '@uni-helper/vite-plugin-uni-components/resolvers'
import { defineConfig, loadEnv, transformWithEsbuild } from 'vite'
import { localDevServerSecurity } from './scripts/dev-server-security.mjs'
import { packIconFont } from './scripts/weixin-icon-font'
import { compactWeixinImports } from './scripts/weixin-imports'
import { wotStyles } from './scripts/wot-styles'
import { isPublicAvailability } from './src/utils/availability-public-validation'

const syntheticAcademic = process.env.VITE_COMMUNITY_BACKEND === 'local'
  && process.env.VITE_LOCAL_SYNTHETIC_ACADEMICS === 'true'
  && ['a', 'b'].includes(process.env.VITE_LOCAL_ROSTER_PILOT ?? '')

const navigationShadowTint: Record<string, string> = {
  grey: '0 0 0',
  blue: '37 96 202',
  green: '49 143 79',
  orange: '230 126 34',
  red: '190 45 45',
  yellow: '195 154 24',
}

// Expose runtime defaults to Rollup so a WeChat build can drop unused repositories.
function wechatRepositoryDefaults(mode: string) {
  if (process.env.UNI_PLATFORM !== 'mp-weixin')
    return
  const env = loadEnv(mode, process.cwd(), ['VITE_COMMUNITY_BACKEND', 'VITE_MATERIALS_WORKSHOP'])
  const defaults: Record<string, string> = {}
  if (!env.VITE_COMMUNITY_BACKEND)
    defaults['import.meta.env.VITE_COMMUNITY_BACKEND'] = JSON.stringify('local')
  if (env.VITE_MATERIALS_WORKSHOP === undefined)
    defaults['import.meta.env.VITE_MATERIALS_WORKSHOP'] = JSON.stringify('0')
  return defaults
}

export default defineConfig(({ mode }) => ({
  define: wechatRepositoryDefaults(mode),
  css: process.env.UNI_PLATFORM === 'mp-weixin'
    ? {
        postcss: {
          plugins: [{
            postcssPlugin: 'wechat-local-wot-icon-font',
            AtRule: {
              'font-face': function (rule) {
                const declarations = rule.nodes?.filter(node => node.type === 'decl')
                if (!declarations?.some(node => node.prop === 'font-family' && node.value.replace(/['"]/g, '') === 'wd-icons'))
                  return
                const sources = declarations.filter(node => node.prop === 'src')
                if (!sources.some(node => node.value.includes('at.alicdn.com')))
                  return
                // Use the MIT-licensed font shipped by this exact Wot package version.
                const font = readFileSync(new URL('./node_modules/@wot-ui/ui/components/wd-icon/iconfont.ttf', import.meta.url))
                sources[0]!.value = `url("data:font/woff;base64,${packIconFont(font).toString('base64')}") format("woff")`
                for (const duplicate of sources.slice(1))
                  duplicate.remove()
              },
            },
          }],
        },
      }
    : process.env.UNI_PLATFORM === 'h5'
      ? {
          postcss: {
            plugins: [{
              postcssPlugin: 'h5-local-navigation-assets',
              AtRule: {
                'font-face': function (rule) {
                  // H5 Wot ships its own local TTF alongside a legacy CDN face.
                  const fields = rule.nodes?.filter(node => node.type === 'decl')
                  if (fields?.some(node => node.prop === 'font-family' && node.value.replace(/['"]/g, '') === 'wd-icons')
                    && fields.some(node => node.prop === 'src' && node.value.includes('at.alicdn.com'))) {
                    rule.remove()
                  }
                },
              },
              Declaration: {
                'background-image': function (declaration) {
                  const shadow = declaration.value.match(/^url\(["']?https:\/\/cdn\.dcloud\.net\.cn\/img\/shadow-(grey|blue|green|orange|red|yellow)\.png["']?\)$/)
                  if (shadow)
                    declaration.value = `linear-gradient(to bottom, rgb(${navigationShadowTint[shadow[1]!]} / 18%), transparent)`
                },
              },
            }],
          },
        }
      : undefined,
  // WeChat DevTools lowers async functions after Uni's build. Reusing a short
  // name for an import and a block binding can shadow the import after that pass.
  ...(process.env.UNI_PLATFORM === 'mp-weixin' && { build: { terserOptions: { mangle: false, compress: { passes: 2 } } } }),
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      ...(syntheticAcademic && {
        './timetable-demo': fileURLToPath(new URL('./src/data/timetable-synthetic.ts', import.meta.url)),
      }),
    },
  },
  plugins: [
    localDevServerSecurity(),
    // Uni registers hidden components in page JSON. Map the local-only
    // guards before uni:pre without changing shared compiler flags.
    {
      name: 'wechat-local-components',
      apply: (_, { mode, command }) => process.env.UNI_PLATFORM === 'mp-weixin' && command === 'build' && process.env.NODE_ENV === 'production'
        && (loadEnv(mode, process.cwd(), 'VITE_COMMUNITY_BACKEND').VITE_COMMUNITY_BACKEND || 'local') === 'local',
      transform: {
        order: 'pre',
        handler(code, id) {
          if (!/\.vue(?:\?|$)/.test(id) || !code.includes('#ifndef JY_MP_LOCAL'))
            return
          return code
            .replaceAll('// #ifndef JY_MP_LOCAL', '// #ifndef MP-WEIXIN')
            .replaceAll('<!-- #ifndef JY_MP_LOCAL -->', '<!-- #ifndef MP-WEIXIN -->')
        },
      },
    },
    // Leave async chunks unchanged. Lowering a short block-local name can
    // hide an enclosing binding even when the original imports keep their names.
    {
      name: 'wechat-synchronous-names',
      apply: (_, env) => process.env.UNI_PLATFORM === 'mp-weixin' && env.command === 'build' && process.env.NODE_ENV === 'production',
      enforce: 'post',
      renderChunk(code, chunk, output) {
        if (!chunk.fileName.endsWith('.js') || /\basync\b|__awaiter|regenerator/.test(code))
          return
        // The synchronous navigation helper bundles the product guide as JSON.
        const helper = (chunk.fileName.startsWith('pages/assistant/') || chunk.fileName.startsWith('utils/'))
          && chunk.moduleIds.length > 0
          && chunk.moduleIds.every(id => id.endsWith('.ts') || id.endsWith('/cloudfunctions/communityApi/lib/campus-product-guide.json'))
        // Only these synchronous home controls use the same CommonJS pass.
        const home = /^components\/Home(?:LayoutEditor|PinButton|QuickTools)\.js$/.test(chunk.fileName)
        const format = output.format === 'cjs' && (helper || home) ? 'cjs' : undefined
        return transformWithEsbuild(code, chunk.fileName, { loader: 'js', format, minifyIdentifiers: true, charset: 'utf8', target: 'esnext' })
      },
    },
    {
      name: 'wechat-compact-output',
      apply: (_, env) => process.env.UNI_PLATFORM === 'mp-weixin' && env.command === 'build' && process.env.NODE_ENV === 'production',
      enforce: 'post',
      generateBundle(output, bundle) {
        for (const asset of Object.values(bundle)) {
          if (asset.type === 'chunk' && output.format === 'cjs' && !output.sourcemap)
            asset.code = compactWeixinImports(asset.code)
          if (asset.type === 'asset' && typeof asset.source === 'string'
            && /^(?:app|components\/.+|pages\/(?:assistant\/)?[^/]+)\.json$/.test(asset.fileName)) {
            asset.source = JSON.stringify(JSON.parse(asset.source))
          }
        }
      },
    },
    wotStyles(),
    {
      name: 'school-availability-public-data',
      enforce: 'pre',
      buildStart() {
        const source = new URL('./src/data/activity-availability-public.json', import.meta.url)
        this.addWatchFile(fileURLToPath(source))
        let snapshot: unknown
        try {
          snapshot = JSON.parse(readFileSync(source, 'utf8'))
        }
        catch {
          this.error('无法读取教室可用性公开数据，请复核 JSON 文件。')
        }
        if (snapshot !== null && !isPublicAvailability(snapshot))
          this.error('教室可用性公开数据不符合发布契约，请重新生成最小公开投影。')
      },
    },
    {
      name: 'wechat-material-editor-photos',
      apply: () => process.env.UNI_PLATFORM === 'mp-weixin',
      generateBundle() {
        // Service detail and material editing are independent WeChat packages.
        // Keep a single source original and let each page load its own local copy.
        const photos = new URL('./src/pages/services/static/', import.meta.url)
        for (const name of readdirSync(photos).filter(name => /\.(?:jpe?g|png|webp)$/i.test(name))) {
          const filename = fileURLToPath(new URL(name, photos))
          this.addWatchFile(filename)
          this.emitFile({ type: 'asset', fileName: `pages/materials/static/${name}`, source: readFileSync(filename) })
        }
      },
    },
    {
      name: 'wechat-xiaoyue-motion-placeholder',
      enforce: 'post',
      apply: () => process.env.UNI_PLATFORM === 'mp-weixin',
      writeBundle({ dir }) {
        const output = dir ?? process.env.UNI_OUTPUT_DIR!
        const file = resolve(output, 'components/AssistantMark.json')
        const component = JSON.parse(readFileSync(file, 'utf8'))
        const entry = component.usingComponents?.['assistant-motion']
        if (typeof entry !== 'string' || !entry.endsWith('/assistant-motion/AssistantMotion'))
          this.error('小粤高清动画的分包组件未生成。')
        component.componentPlaceholder = { ...component.componentPlaceholder, 'assistant-motion': 'view' }
        writeFileSync(file, `${JSON.stringify(component, null, 2)}\n`)
        // Pose paths are computed at runtime and cannot be followed by the packer.
        const projectFile = resolve(output, 'project.config.json')
        const project = JSON.parse(readFileSync(projectFile, 'utf8'))
        const folder = 'pages/assistant-motion/static'
        const include = project.packOptions?.include ?? []
        if (!include.some((rule: { type: string, value: string }) => rule.type === 'folder' && rule.value === folder))
          include.push({ type: 'folder', value: folder })
        project.packOptions = { ...project.packOptions, include }
        writeFileSync(projectFile, `${JSON.stringify(project, null, 2)}\n`)
      },
    },
    // https://uni-helper.js.org/vite-plugin-uni-components
    Components({
      dts: true,
      resolvers: [ZPagingResolver(), WotV2Resolver()],
    }),
    // https://uni-helper.js.org/plugin-uni
    Uni(),
  ],
}))
