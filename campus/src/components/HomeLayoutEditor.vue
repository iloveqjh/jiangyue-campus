<script setup lang="ts">
import type { ComponentPublicInstance } from 'vue'
import type { HomeLayout, SectionId, ToolId } from '../stores/home-preferences'
import WdIcon from '@wot-ui/ui/components/wd-icon/wd-icon.vue'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { defaultLayout, homeSections, homeToolKey, homeToolView, isCampusAssistantEnabled, maxQuickTools, selectableHomeTools, useHomePreferences } from '../stores/home-preferences'
import { reducedMotion } from '../utils/motion'

const props = defineProps<{ layout?: HomeLayout, error: string }>()
const emit = defineEmits<{ cancel: [], preview: [layout: HomeLayout], save: [layout: HomeLayout] }>()
const editorRoot = ref<ComponentPublicInstance | HTMLElement>()
const draft = ref(copy(props.layout ?? defaultLayout()))
const tab = ref<'tools' | 'sections'>('tools')
const toolSelection = ref('')
const sectionSelection = ref<SectionId>()
const pickerOpen = ref(false)
const replaceTarget = ref('')
const pendingTool = ref<ToolId>()
const feedback = ref('')
const preferences = useHomePreferences()
const assistantEnabled = isCampusAssistantEnabled()

const selectedTools = computed(() => draft.value.tools.map(homeToolView))
const homeSlots = computed(() => selectedTools.value.slice(0, maxQuickTools))
const overflowTools = computed(() => selectedTools.value.slice(maxQuickTools))
const availableTools = computed(() => selectableHomeTools.filter(tool => !draft.value.tools.includes(tool.id)))
const currentTool = computed(() => selectedTools.value.find(tool => tool.id === toolSelection.value))
const replacement = computed(() => availableTools.value.find(tool => tool.id === pendingTool.value))
const targetTool = computed(() => homeSlots.value.find(tool => tool.id === replaceTarget.value))
const activeToolsCount = computed(() => homeSlots.value.length)
const sectionRows = computed(() => draft.value.sections.map(id => homeSections.find(section => section.id === id)!))
const sectionPosition = computed(() => draft.value.sections.indexOf(sectionSelection.value!))
const sectionIcons: Record<SectionId, string> = { course: 'calendar-line', agenda: 'time-line', tools: 'apps', affairs: 'file', posts: 'notification' }

function copy(value: HomeLayout): HomeLayout {
  return { tools: [...value.tools], sections: [...value.sections], hidden: [...value.hidden], ...(value.floating !== undefined && { floating: value.floating }) }
}

function clearTools() {
  toolSelection.value = ''
  pickerOpen.value = false
  replaceTarget.value = ''
  pendingTool.value = undefined
}

watch(() => props.layout, (layout) => {
  if (layout) {
    draft.value = copy(layout)
    clearTools()
    sectionSelection.value = undefined
    feedback.value = ''
  }
})

function switchTab(value: typeof tab.value) {
  tab.value = value
  clearTools()
  sectionSelection.value = undefined
  feedback.value = ''
}

function move<T>(list: T[], from: number, to: number) {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length)
    return
  const [item] = list.splice(from, 1)
  list.splice(to, 0, item!)
}

function addTool(id: ToolId) {
  if (availableTools.value.some(tool => tool.id === id) && draft.value.tools.length < maxQuickTools)
    draft.value.tools.push(id)
}

function removeTool(key: string) {
  draft.value.tools = draft.value.tools.filter(tool => homeToolKey(tool) !== key)
  clearTools()
}

function replaceTool(key: string, id: ToolId) {
  const index = homeSlots.value.findIndex(tool => tool.id === key)
  if (index < 0 || !availableTools.value.some(tool => tool.id === id))
    return
  const removed = homeSlots.value[index]!.title
  const incoming = homeToolView(id).title
  draft.value.tools.splice(index, 1, id)
  clearTools()
  feedback.value = `已用${incoming}替换${removed}`
}

function tapTool(key: string) {
  feedback.value = ''
  if (pendingTool.value) {
    replaceTool(key, pendingTool.value)
    return
  }
  if (!toolSelection.value) {
    pickerOpen.value = false
    toolSelection.value = key
  }
  else if (toolSelection.value === key) {
    clearTools()
  }
  else {
    const from = selectedTools.value.findIndex(tool => tool.id === toolSelection.value)
    const to = homeSlots.value.findIndex(tool => tool.id === key)
    if (from < 0 || to < 0)
      return
    const name = selectedTools.value[from]!.title
    move(draft.value.tools, from, to)
    clearTools()
    feedback.value = `${name}已移到第 ${to + 1} 位`
  }
}

function openPicker(target = '') {
  clearTools()
  feedback.value = ''
  pickerOpen.value = true
  replaceTarget.value = target
}

function tapOverflow(key: string) {
  const alreadySelected = toolSelection.value === key
  clearTools()
  if (!alreadySelected) {
    feedback.value = ''
    toolSelection.value = key
  }
}

function pickTool(id: ToolId) {
  if (replaceTarget.value) {
    replaceTool(replaceTarget.value, id)
    return
  }
  if (activeToolsCount.value < maxQuickTools) {
    addTool(id)
    clearTools()
    feedback.value = `已添加${homeToolView(id).title}`
    return
  }
  pickerOpen.value = false
  pendingTool.value = id
}

function toolLabel(id: string, title: string) {
  if (replacement.value)
    return `用${replacement.value.title}替换${title}`
  if (toolSelection.value === id)
    return `取消选择${title}`
  if (currentTool.value)
    return `将${currentTool.value.title}移到${title}的位置`
  return `选择${title}`
}

function toggleSection(id: SectionId) {
  if (id === 'tools')
    return
  draft.value.hidden = draft.value.hidden.includes(id) ? draft.value.hidden.filter(value => value !== id) : [...draft.value.hidden, id]
}

function reset() {
  draft.value = defaultLayout()
  clearTools()
  sectionSelection.value = undefined
  feedback.value = '已恢复默认布局，保存后生效'
}

// #ifdef H5
function activate(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null
  if (!target?.matches('uni-button:not([disabled]), uni-switch') || !['Enter', ' '].includes(event.key))
    return
  event.preventDefault()
  if (!event.repeat)
    target.click()
}

let keyboardRoot: HTMLElement | undefined
onMounted(() => {
  const root = editorRoot.value
  keyboardRoot = root instanceof HTMLElement ? root : root?.$el
  keyboardRoot?.addEventListener('keydown', activate)
})
onBeforeUnmount(() => keyboardRoot?.removeEventListener('keydown', activate))
// #endif
</script>

<template>
  <view ref="editorRoot" class="home-editor">
    <view class="editor-header">
      <button class="editor-btn quiet" role="button" tabindex="0" @click="emit('cancel')">
        取消
      </button>
      <text class="heading">
        编辑首页
      </text>
      <button class="editor-btn primary" role="button" tabindex="0" @click="emit('save', copy(draft))">
        保存首页
      </button>
    </view>
    <text v-if="error" class="error" role="alert">{{ error }}</text>

    <view class="tabs" :class="{ sections: tab === 'sections', glide: !reducedMotion }" aria-label="首页编辑范围">
      <button class="editor-btn editor-tab" :class="{ active: tab === 'tools' }" role="button" tabindex="0" :aria-pressed="tab === 'tools'" @click="switchTab('tools')">
        常用工具
      </button>
      <button class="editor-btn editor-tab" :class="{ active: tab === 'sections' }" role="button" tabindex="0" :aria-pressed="tab === 'sections'" @click="switchTab('sections')">
        首页区块
      </button>
    </view>

    <view v-if="tab === 'tools'" class="content">
      <view class="section-head">
        <view class="section-summary">
          <text class="section-title">首页上的工具</text>
          <text class="count" :aria-label="`已选 ${activeToolsCount} 项，最多 ${maxQuickTools} 项`">{{ activeToolsCount }}/{{ maxQuickTools }}</text>
        </view>
        <button class="editor-btn tonal" role="button" tabindex="0" aria-label="添加工具" @click="openPicker()">
          ＋ 添加
        </button>
      </view>

      <view class="card">
        <view class="tool-grid">
          <button
            v-for="tool in homeSlots"
            :key="tool.id"
            class="editor-btn tool-tile"
            :class="{ selected: toolSelection === tool.id, replaceable: replacement }"
            role="button"
            tabindex="0"
            :aria-label="toolLabel(tool.id, tool.title)"
            :aria-pressed="toolSelection === tool.id"
            @click="tapTool(tool.id)"
          >
            <view class="icon-box" aria-hidden="true">
              <WdIcon :name="tool.icon" size="40rpx" />
            </view>
            <text class="tool-name">{{ tool.title }}</text>
          </button>
          <view class="tool-tile static-tile" aria-label="更多，固定入口">
            <view class="icon-box" aria-hidden="true">
              <WdIcon name="apps" size="40rpx" />
            </view>
            <text class="tool-name">更多</text>
          </view>
        </view>

        <view v-if="replacement" class="tool-actions">
          <text class="action-text" role="status">点选上方一个工具，用「{{ replacement.title }}」替换</text>
          <button class="editor-btn quiet" role="button" tabindex="0" @click="clearTools">
            取消替换
          </button>
        </view>
        <view v-else-if="currentTool" class="tool-actions">
          <text class="action-text" role="status">已选「{{ currentTool.title }}」，点另一个位置移动</text>
          <button v-if="homeSlots.some(tool => tool.id === currentTool?.id)" class="editor-btn tonal" role="button" tabindex="0" @click="openPicker(currentTool.id)">
            替换
          </button>
          <button class="editor-btn quiet" role="button" tabindex="0" :aria-label="`移除${currentTool.title}`" @click="removeTool(currentTool.id)">
            移除
          </button>
        </view>
        <text v-else-if="!pickerOpen" class="card-note" role="status">
          {{ feedback || (activeToolsCount ? '选中一个工具，再点另一个位置排序' : '添加后，工具会出现在首页') }}
        </text>
      </view>

      <view v-if="overflowTools.length" class="overflow-row">
        <text class="hint">在「更多」中</text>
        <button
          v-for="tool in overflowTools"
          :key="tool.id"
          class="editor-btn tonal overflow-tool"
          :class="{ selected: toolSelection === tool.id }"
          role="button"
          tabindex="0"
          :aria-label="toolSelection === tool.id ? `取消选择${tool.title}` : `选择${tool.title}，可移到首页`"
          :aria-pressed="toolSelection === tool.id"
          :disabled="!!replacement"
          @click="tapOverflow(tool.id)"
        >
          {{ tool.title }}
        </button>
      </view>

      <view v-if="pickerOpen" class="card picker">
        <view class="section-head">
          <text class="section-title">{{ targetTool ? `替换「${targetTool.title}」` : '添加到首页' }}</text>
          <button class="editor-btn quiet" role="button" tabindex="0" @click="clearTools">
            收起
          </button>
        </view>
        <text v-if="!targetTool && activeToolsCount >= maxQuickTools" class="hint picker-note">
          首页已满。先选要添加的工具，再选要替换的位置。
        </text>
        <view class="picker-list">
          <button v-for="tool in availableTools" :key="tool.id" class="editor-btn picker-tool" role="button" tabindex="0" :aria-label="(targetTool ? '使用' : '选择') + tool.title" @click="pickTool(tool.id)">
            <WdIcon :name="tool.icon" size="34rpx" />
            <text>{{ tool.title }}</text>
            <text aria-hidden="true" class="add-mark">＋</text>
          </button>
        </view>
      </view>
      <text class="hint pin-hint">公交和周边地点可从详情页添加到首页。</text>
    </view>

    <view v-else class="content">
      <view class="section-head">
        <text class="section-title">首页显示顺序</text>
      </view>
      <view class="card modules">
        <view v-for="section in sectionRows" :key="section.id" class="module" :class="{ 'module-selected': sectionSelection === section.id }">
          <button
            class="editor-btn module-name"
            role="button"
            tabindex="0"
            :aria-label="`调整${section.title}的位置`"
            :aria-expanded="sectionSelection === section.id"
            @click="sectionSelection = sectionSelection === section.id ? undefined : section.id"
          >
            <view class="icon-box" aria-hidden="true">
              <WdIcon :name="sectionIcons[section.id]" size="34rpx" />
            </view>
            <text>{{ section.title }}</text>
          </button>
          <text v-if="section.id === 'tools'" class="hint locked" aria-label="常用工具始终显示">始终显示</text>
          <switch v-else class="editor-switch" :aria-label="`显示${section.title}`" :checked="!draft.hidden.includes(section.id)" tabindex="0" color="#54398c" @change="toggleSection(section.id)" />

          <view v-if="sectionSelection === section.id" class="section-actions">
            <button class="editor-btn tonal" role="button" :tabindex="sectionPosition > 0 ? 0 : -1" :disabled="sectionPosition <= 0" :aria-label="`上移${section.title}`" @click="move(draft.sections, sectionPosition, sectionPosition - 1)">
              <WdIcon name="arrow-up" size="26rpx" /> 上移
            </button>
            <button class="editor-btn tonal" role="button" :tabindex="sectionPosition < sectionRows.length - 1 ? 0 : -1" :disabled="sectionPosition >= sectionRows.length - 1" :aria-label="`下移${section.title}`" @click="move(draft.sections, sectionPosition, sectionPosition + 1)">
              <WdIcon name="arrow-down" size="26rpx" /> 下移
            </button>
          </view>
        </view>
      </view>
      <view v-if="assistantEnabled" class="card assistant-setting">
        <text>首页悬浮助手</text>
        <switch class="editor-switch" aria-label="首页悬浮助手" :checked="draft.floating ?? preferences.preferences.floating" tabindex="0" color="#54398c" @change="draft.floating = $event.detail.value" />
      </view>
      <text v-if="feedback" class="hint" role="status">{{ feedback }}</text>
    </view>

    <view class="footer">
      <button class="editor-btn quiet" role="button" tabindex="0" @click="reset">
        恢复默认布局
      </button>
      <button class="editor-btn tonal preview" role="button" tabindex="0" @click="emit('preview', copy(draft))">
        预览首页
      </button>
    </view>
  </view>
</template>

<style scoped>
.home-editor { max-width: 640px; margin: 0 auto; padding: 0 0 24rpx; color: var(--ny-ink); }
.editor-header { position: sticky; top: var(--window-top, 0px); z-index: 4; display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; gap: 8rpx; min-height: 112rpx; background: var(--ny-paper); }
.heading { grid-column: 2; font-size: 36rpx; font-weight: 750; letter-spacing: -.4px; }
.editor-btn { display: inline-flex; align-items: center; justify-content: center; gap: 8rpx; box-sizing: border-box; min-height: 44px; margin: 0; padding: 0 20rpx; border: 0; border-radius: 16rpx; background: transparent; color: var(--ny-ink); font-size: 25rpx; font-weight: 600; line-height: 1.35; }
.editor-btn::after { border: 0; }
.editor-btn:focus-visible { outline: 2px solid var(--ny-purple); outline-offset: -2px; }
.home-editor .quiet { color: var(--ny-purple); }
.home-editor .tonal, .home-editor .selected { background: var(--ny-surface-tint); color: var(--ny-purple); }
.home-editor .primary { background: var(--ny-brand-purple); color: var(--ny-on-brand); white-space: nowrap; }
.editor-header .quiet { justify-self: start; padding-left: 0; }
.editor-header .primary { justify-self: end; }
.error { display: block; margin: 8rpx 0 16rpx; color: var(--ny-danger); font-size: 24rpx; }
.tabs { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 4rpx; padding: 5rpx; border-radius: 22rpx; background: var(--ny-surface-tint); }
.tabs .editor-tab { color: var(--ny-ink-secondary); }
.tabs { position: relative; }
.tabs::before { content: ""; position: absolute; top: 5rpx; left: 5rpx; bottom: 5rpx; width: calc(50% - 7rpx); background: var(--ny-surface); border-radius: 16rpx; box-shadow: 0 2rpx 6rpx rgba(31,21,43,.10); }
.tabs.glide::before { transition: transform var(--ny-motion-slide) var(--ny-motion-ease); }
.tabs.sections::before { transform: translateX(calc(100% + 4rpx)); }
.tabs .editor-tab.active { color: var(--ny-purple); }
.home-editor .tool-tile { transition: background-color var(--ny-motion-fast), border-color var(--ny-motion-fast); }
.content { display: grid; gap: 16rpx; padding-top: 26rpx; }
.section-head { display: flex; align-items: center; justify-content: space-between; gap: 12rpx; }
.section-summary { display: flex; align-items: center; gap: 12rpx; min-width: 0; }
.section-title { font-size: 31rpx; font-weight: 720; line-height: 1.35; }
.count { border-radius: 10rpx; padding: 4rpx 10rpx; background: var(--ny-surface-tint); color: var(--ny-purple); font-size: 22rpx; font-variant-numeric: tabular-nums; }
.card { box-sizing: border-box; border: 1rpx solid var(--ny-line); border-radius: 24rpx; background: var(--ny-surface); }
.tool-grid { display: grid; grid-template-columns: repeat(4,minmax(0,1fr)); gap: 6rpx; padding: 14rpx; }
.home-editor .tool-tile, .static-tile { display: flex; min-width: 0; min-height: 134rpx; flex-direction: column; justify-content: flex-start; align-items: center; gap: 8rpx; padding: 11rpx 3rpx 8rpx; border: 1rpx solid transparent; }
.home-editor .tool-tile.selected { border-color: var(--ny-purple); }
.home-editor .tool-tile.replaceable { border-color: var(--ny-purple); border-style: dashed; }
.icon-box { display: grid; flex: none; width: 58rpx; height: 58rpx; place-items: center; border-radius: 17rpx; background: var(--ny-surface-tint); color: var(--ny-purple); }
.tool-name { font-size: 24rpx; line-height: 1.3; text-align: center; overflow-wrap: anywhere; }
.static-tile .tool-name { color: var(--ny-ink-secondary); }
.card-note, .tool-actions { display: block; margin: 0 20rpx; padding: 12rpx 0 16rpx; border-top: 1rpx solid var(--ny-line); }
.card-note, .hint, .action-text { color: var(--ny-ink-secondary); font-size: 23rpx; line-height: 1.5; }
.tool-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8rpx; }
.action-text { flex: 1 1 180rpx; min-width: 0; overflow-wrap: anywhere; }
.tool-actions .editor-btn { padding: 0 14rpx; }
.overflow-row { display: flex; align-items: center; gap: 12rpx; min-width: 0; }
.overflow-row .hint { flex: none; }
.overflow-tool { min-width: 0; white-space: normal; overflow-wrap: anywhere; }
.picker { padding: 12rpx 20rpx 16rpx; }
.picker-note { display: block; margin-bottom: 8rpx; }
.picker-list { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 8rpx; }
.home-editor .picker-tool { min-width: 0; justify-content: flex-start; gap: 10rpx; padding: 0 12rpx; background: var(--ny-paper); }
.picker-tool .add-mark { margin-left: auto; color: var(--ny-purple); }
.pin-hint { padding: 0 4rpx; }
.modules { padding: 0 18rpx; }
.module { display: grid; grid-template-columns: minmax(0,1fr) auto; align-items: center; gap: 8rpx; min-height: 96rpx; border-bottom: 1rpx solid var(--ny-line); }
.module:last-child { border-bottom: 0; }
.module-selected .module-name { color: var(--ny-purple); }
.home-editor .module-name { justify-content: flex-start; gap: 16rpx; min-width: 0; padding: 0; font-size: 27rpx; text-align: left; }
.locked { padding-right: 4rpx; }
.section-actions { grid-column: 1 / -1; display: flex; gap: 10rpx; padding: 0 0 10rpx 74rpx; }
.assistant-setting { display: flex; justify-content: space-between; align-items: center; gap: 12rpx; padding: 12rpx 18rpx; font-size: 27rpx; }
.editor-switch { margin: 0; }
.footer { display: flex; justify-content: space-between; gap: 16rpx; margin-top: 22rpx; }
.footer .quiet { padding-left: 4rpx; }
.home-editor .preview { min-width: 184rpx; }
</style>
