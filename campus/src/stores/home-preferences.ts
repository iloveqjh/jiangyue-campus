import { defineStore } from 'pinia'
import { ref } from 'vue'
import { communityBackend } from '../repositories/community/runtime'

export const campusQueryPage = '/pages/assistant/query'
export const campusAssistantPage = '/pages/assistant/index'

export const homeTools = [
  { id: 'table', title: '课表', icon: 'calendar-line', url: '/pages/timetable/index' },
  { id: 'resources', title: '学习资源', icon: 'book', url: '/pages/course-resources/index' },
  { id: 'calendar', title: '校历', icon: 'calendar-line', url: '/pages/calendar/index' },
  { id: 'services', title: '校园服务', icon: 'location', url: '/pages/services/index' },
  { id: 'nearby', title: '江粤周边', icon: 'compass', url: '/pages/nearby/index' },
  { id: 'academic', title: '学业中心', icon: 'idcard', url: '/pages/academic/index' },
  { id: 'spark', title: '校园纪念册', icon: 'star', url: '/pages/academic/spark' },
  { id: 'search', title: '校园搜索', icon: 'search-line', url: campusQueryPage },
  { id: 'rooms', title: '空教室', icon: 'location', url: '/pages/rooms/index' },
  { id: 'availability', title: '共同空档', icon: 'calendar-line', url: '/pages/availability/index' },
  { id: 'agenda', title: '我的日程', icon: 'time-line', url: '/pages/agenda/index' },
] as const
export const selectableHomeTools = homeTools.filter(tool => tool.id !== 'search')
export const homeSections = [
  { id: 'course', title: '我的课程' },
  { id: 'agenda', title: '最近要做' },
  { id: 'tools', title: '常用工具' },
  { id: 'affairs', title: '近期事务' },
  { id: 'posts', title: '校园动态' },
] as const
export type SectionId = typeof homeSections[number]['id']
export type ToolId = typeof homeTools[number]['id']
export type HomeShortcutTarget = { kind: 'service' | 'nearby', id: string, title: string } | { kind: 'affairs' }
export type HomeTool = ToolId | HomeShortcutTarget
export const maxQuickTools = 7
// The previous layout allowed eight selections. Its last selection stays in 更多 until reordered or removed.
const legacyToolLimit = 8
export interface HomeLayout { tools: HomeTool[], sections: SectionId[], hidden: SectionId[], floating?: boolean }
export interface HomePreferences extends HomeLayout {
  motion: boolean
  floating: boolean
  side: 'left' | 'right'
  height: number
}
const preferenceKey = 'jiangyue:home-preferences:v1'
export function defaultLayout(): HomeLayout {
  return { tools: selectableHomeTools.slice(0, maxQuickTools).map(item => item.id), sections: homeSections.map(item => item.id), hidden: ['affairs'] }
}
function orderedIds<T extends string>(input: unknown, allowed: T[]): T[] {
  return Array.isArray(input) ? [...new Set(input.filter((id): id is T => allowed.includes(id)))] : []
}
function readShortcut(value: unknown): HomeShortcutTarget | undefined {
  if (!value || typeof value !== 'object' || !('kind' in value))
    return
  if (value.kind === 'affairs')
    return { kind: 'affairs' }
  if (value.kind !== 'service' && value.kind !== 'nearby')
    return
  if (!('id' in value) || typeof value.id !== 'string' || !value.id.trim()
    || !('title' in value) || typeof value.title !== 'string' || !value.title.trim()) {
    return
  }
  // Only keep identifiers that can round-trip in a mini-program query parameter.
  try {
    encodeURIComponent(value.id)
  }
  catch {
    return
  }
  return { kind: value.kind, id: value.id, title: value.title.trim() }
}
export function homeToolKey(tool: HomeTool) {
  return typeof tool === 'string' ? tool : tool.kind === 'affairs' ? 'affairs' : `${tool.kind}:${tool.id}`
}
export function homeToolOrder(tools: HomeTool[]) {
  return JSON.stringify(tools.map(homeToolKey))
}
export function homeToolView(tool: HomeTool) {
  if (typeof tool === 'string')
    return homeTools.find(item => item.id === tool)!
  const id = homeToolKey(tool)
  if (tool.kind === 'affairs')
    return { id, title: '学生事务', icon: 'file', url: '/pages/student-affairs/index' }
  const page = tool.kind === 'service' ? 'services' : 'nearby'
  return { id, title: tool.title, icon: 'location', url: `/pages/${page}/detail?id=${encodeURIComponent(tool.id)}` }
}
function readTools(input: unknown, fallback: HomeTool[]): HomeTool[] {
  if (!Array.isArray(input))
    return fallback
  const tools = new Map<string, HomeTool>()
  for (const value of input) {
    let tool: HomeTool | undefined
    if (value === 'bus907')
      tool = { kind: 'service', id: 'material_initial_campus-bus-907', title: '907 公交' }
    else if (value === 'affairs')
      tool = { kind: 'affairs' }
    else
      tool = typeof value === 'string' ? selectableHomeTools.find(item => item.id === value)?.id : readShortcut(value)
    if (tool && !tools.has(homeToolKey(tool)))
      tools.set(homeToolKey(tool), tool)
    if (tools.size >= legacyToolLimit)
      break
  }
  if (tools.size)
    return [...tools.values()]
  return input.length === 0 || input.includes('search') ? [] : fallback
}
export function readHomePreferences(raw: unknown): HomePreferences {
  const base = defaultLayout()
  const source = raw && typeof raw === 'object' ? raw as Partial<HomePreferences> : {}
  const sections = orderedIds(source.sections, base.sections)
  const courseIndex = sections.indexOf('course')
  if (courseIndex !== -1 && !sections.includes('agenda'))
    sections.splice(courseIndex + 1, 0, 'agenda')
  return {
    tools: readTools(source.tools, base.tools),
    sections: [...sections, ...base.sections.filter(id => !sections.includes(id))],
    hidden: Array.isArray(source.hidden) ? orderedIds(source.hidden, base.sections).filter(id => id !== 'tools') : base.hidden,
    motion: source.motion !== false,
    floating: source.floating !== false,
    side: source.side === 'left' ? 'left' : 'right',
    height: typeof source.height === 'number' && Number.isFinite(source.height) ? Math.min(1, Math.max(0, source.height)) : 1,
  }
}
export function isCampusAssistantEnabled() {
  const flag = import.meta.env?.VITE_CAMPUS_ASSISTANT_ENABLED
  return flag === 'true' || (flag !== 'false' && communityBackend === 'local')
}
export const useHomePreferences = defineStore('home-preferences', () => {
  const preferences = ref(readHomePreferences(null))
  const error = ref('')
  const assistantQuestion = ref('')
  function refresh() {
    try {
      preferences.value = readHomePreferences(uni.getStorageSync(preferenceKey))
      error.value = ''
    }
    catch {
      error.value = '读取首页偏好失败，请重试'
    }
  }
  function save(changes: Partial<HomePreferences>) {
    const candidate = readHomePreferences({ ...preferences.value, ...changes })
    if (candidate.tools.length > Math.max(maxQuickTools, preferences.value.tools.length)) {
      error.value = '首页最多可设置七个自选入口'
      return false
    }
    try {
      uni.setStorageSync(preferenceKey, candidate)
      preferences.value = candidate
      return true
    }
    catch {
      error.value = '首页偏好未能保存，请重试'
      return false
    }
  }
  function update(changes: Partial<HomePreferences>) {
    refresh()
    return !error.value && save(changes)
  }
  function saveEditedLayout(layout: HomeLayout, originalOrder?: string): 'saved' | 'conflict' | 'error' {
    refresh()
    if (error.value)
      return 'error'
    const latestOrder = homeToolOrder(preferences.value.tools)
    if (originalOrder !== undefined && latestOrder !== originalOrder) {
      const draftOrder = homeToolOrder(layout.tools)
      if (draftOrder !== originalOrder && draftOrder !== latestOrder) {
        error.value = '首页工具已在其他页面更新。已载入最新工具，你可以重新调整后保存。'
        return 'conflict'
      }
      layout = { ...layout, tools: preferences.value.tools }
    }
    // The editor owns selection and order. A detail page can refresh a pinned name while the draft is open.
    const latest = new Map(preferences.value.tools.map(tool => [homeToolKey(tool), tool]))
    const tools = layout.tools.map(tool => latest.get(homeToolKey(tool)) ?? tool)
    return save({ ...layout, tools }) ? 'saved' : 'error'
  }
  function isPinned(target: HomeShortcutTarget) {
    const key = homeToolKey(target)
    return preferences.value.tools.some(item => homeToolKey(item) === key)
  }
  function syncPinnedTitle(target: HomeShortcutTarget) {
    const shortcut = readShortcut(target)
    if (!shortcut || shortcut.kind === 'affairs')
      return
    const needsRename = (tool: HomeTool) => typeof tool !== 'string' && tool.kind === shortcut.kind
      && tool.id === shortcut.id && tool.title !== shortcut.title
    if (!preferences.value.tools.some(needsRename))
      return
    refresh()
    if (!error.value && preferences.value.tools.some(needsRename))
      save({ tools: preferences.value.tools.map(tool => needsRename(tool) ? shortcut : tool) })
  }
  function pin(target: HomeShortcutTarget) {
    refresh()
    if (error.value)
      return false
    const shortcut = readShortcut(target)
    if (!shortcut) {
      error.value = '无法识别这项首页入口，请重新打开详情'
      return false
    }
    if (isPinned(shortcut))
      return true
    if (preferences.value.tools.length >= maxQuickTools) {
      error.value = '首页七个自选入口已满，请选择一个替换'
      return false
    }
    return save({ tools: [...preferences.value.tools, shortcut] })
  }
  function unpin(target: HomeShortcutTarget) {
    refresh()
    if (error.value)
      return false
    if (!isPinned(target))
      return true
    const key = homeToolKey(target)
    return save({ tools: preferences.value.tools.filter(item => homeToolKey(item) !== key) })
  }
  function replacePinned(old: HomeTool, target: HomeShortcutTarget) {
    refresh()
    if (error.value)
      return false
    const shortcut = readShortcut(target)
    if (!shortcut) {
      error.value = '无法识别这项首页入口，请重新打开详情'
      return false
    }
    if (isPinned(shortcut))
      return true
    const index = preferences.value.tools.findIndex(item => homeToolKey(item) === homeToolKey(old))
    if (index < 0 || index >= maxQuickTools) {
      error.value = '首页入口已更改，请重新选择'
      return false
    }
    const tools = [...preferences.value.tools]
    tools[index] = shortcut
    return save({ tools })
  }
  return { preferences, error, assistantQuestion, refresh, update, saveEditedLayout, isPinned, syncPinnedTitle, pin, unpin, replacePinned }
})
