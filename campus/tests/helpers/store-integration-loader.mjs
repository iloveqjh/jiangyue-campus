// Resolve only store dependencies to injected, real repository instances.
// The actual TypeScript store modules are compiled by typescript-loader.mjs.
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { compileScript, parse } from 'vue/compiler-sfc'

const realPages = ['/src/pages/profile/data.vue', '/src/pages/profile.vue', '/src/pages/academic/spark.vue', '/src/pages/community/post-detail.vue', '/src/components/CommunityComposer.vue', '/src/pages/community/components/TaskPanel.vue', '/src/pages/index.vue', '/src/pages/messages.vue', '/src/pages/materials/feedback.vue', '/src/pages/materials/manage.vue', '/src/pages/timetable/course-edit.vue', '/src/pages/services/index.vue', '/src/pages/services/detail.vue', '/src/pages/profile/edit.vue', '/src/pages/campus.vue', '/src/pages/community/moderation.vue', '/src/pages/student-affairs/index.vue', '/src/pages/student-affairs/detail.vue']
realPages.push('/src/pages/academic/exams.vue', '/src/pages/academic/grades.vue')
realPages.push('/src/App.vue', '/src/pages/account/index.vue', '/src/pages/account/manage.vue')
realPages.push('/src/components/CommunityPost.vue', '/src/pages/community/post-reply-line.vue')
realPages.push('/src/components/RecentAffairs.vue')
realPages.push('/src/pages/agenda/index.vue')
realPages.push('/src/pages/availability/index.vue', '/src/pages/availability/VotePanel.vue')
realPages.push('/src/pages/profile/content.vue')
realPages.push('/src/components/FloatingAssistant.vue', '/src/pages/assistant/index.vue', '/src/pages/assistant/query.vue')
realPages.push('/src/pages/assistant/CampusNoticePanel.vue')
realPages.push('/src/components/HomeLayoutEditor.vue', '/src/components/HomeQuickTools.vue')
realPages.push('/src/components/HomePinButton.vue', '/src/pages/nearby/detail.vue')
realPages.push('/src/pages/search/index.vue', '/src/pages/publish.vue', '/src/pages/community/my-tasks.vue')
realPages.push('/src/pages/calendar/index.vue', '/src/pages/timetable/index.vue', '/src/pages/academic/index.vue', '/src/pages/academic/timetable.vue', '/src/pages/academic/identity.vue')
export function resolve(specifier, context, nextResolve) {
  if (specifier === '../../repositories/community/runtime' && context.parentURL?.endsWith('/src/pages/assistant/notice-priority.ts')) {
    return {
      url: `data:text/javascript,${encodeURIComponent('export const cloudTransport = (...args) => globalThis.__campusNoticeTransport(...args)')}`,
      shortCircuit: true,
    }
  }
  if (context.parentURL?.endsWith('.vue') && specifier.startsWith('.')) {
    const candidate = new URL(`${specifier}.ts`, context.parentURL)
    if (existsSync(candidate))
      return nextResolve(candidate.href, context)
  }
  if (specifier === '@dcloudio/uni-app' && context.parentURL?.endsWith('.vue')) {
    const hookNames = ['onLoad', 'onReady', 'onShow', 'onHide', 'onUnload', 'onReachBottom', 'onShareAppMessage', 'onShareTimeline']
    return { url: `data:text/javascript,${encodeURIComponent(hookNames.map(name => `export const ${name} = callback => globalThis.__campusTestHooks.${name} = callback`).join(';'))}`, shortCircuit: true }
  }
  if (specifier.endsWith('.vue') && !realPages.some(path => new URL(specifier, context.parentURL).href.endsWith(path)))
    return { url: 'data:text/javascript,export default {}', shortCircuit: true }
  const inStore = context.parentURL?.includes('/src/stores/')
  if (inStore && ['../repositories/community', '../repositories/community/index'].includes(specifier)) {
    return {
      url: `data:text/javascript,${encodeURIComponent('export function getCommunityRepository() { return globalThis.__campusTestCommunityRepository }')}`,
      shortCircuit: true,
    }
  }
  if (inStore && ['../repositories/materials', '../repositories/materials/index'].includes(specifier)) {
    return {
      url: `data:text/javascript,${encodeURIComponent('export const materialsRepository = new Proxy({}, { get(_, key) { return globalThis.__campusTestMaterialsRepository[key] } })')}`,
      shortCircuit: true,
    }
  }
  if (context.parentURL?.endsWith('.vue') && ['../../repositories/materials', '../../repositories/materials/index'].includes(specifier)) {
    return {
      url: `data:text/javascript,${encodeURIComponent('export const materialsPreviewEnabled = false; export const materialsRepository = new Proxy({}, { get(_, key) { return globalThis.__campusTestMaterialsRepository[key] } })')}`,
      shortCircuit: true,
    }
  }
  return nextResolve(specifier, context)
}

export function load(url, context, nextLoad) {
  if (!realPages.some(path => url.endsWith(path)))
    return nextLoad(url, context)
  const { descriptor } = parse(readFileSync(fileURLToPath(url), 'utf8'), { filename: fileURLToPath(url) })
  const script = compileScript(descriptor, { id: 'campus-script-integration' })
  const { outputText } = ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } })
  return { format: 'module', source: outputText, shortCircuit: true }
}
