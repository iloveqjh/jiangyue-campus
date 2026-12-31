<script setup lang="ts">
import type { ClassProfile } from '../../types/timetable'
import WdIcon from '@wot-ui/ui/components/wd-icon/wd-icon.vue'
import { computed, ref } from 'vue'
import { CLASS_PROFILES, isLawProfile, LAW_GROUP_NAMES } from '../../data/timetable'
import { useTimetableStore } from '../../stores/timetable'
import { reducedMotion } from '../../utils/motion'
import { compareGroupTemplates } from './group-comparison'

const props = defineProps<{
  pendingLawProfile: ClassProfile | null
  canSkip: boolean
  canCancel: boolean
}>()

const emit = defineEmits<{
  profile: [index: number]
  group: [name: typeof LAW_GROUP_NAMES[number]]
  back: []
  skip: []
  cancel: []
}>()

const store = useTimetableStore()
const previewName = ref<typeof LAW_GROUP_NAMES[number]>()
const groups = computed(() => {
  const profile = props.pendingLawProfile
  if (!profile)
    return []
  return compareGroupTemplates(LAW_GROUP_NAMES.map(name => ({
    name,
    courses: store.templateCoursesFor({ ...profile, className: name }),
  })))
})
const preview = computed(() => groups.value.find(group => group.name === previewName.value))
const groupHint = computed(() => {
  if (groups.value.some(group => !group.rows.length))
    return '分组课表资料不足，暂时无法对照。请核对班级通知。'
  if (groups.value.every(group => !group.differences.length))
    return '各组课程、地点和时间相同，请按班级通知选组。'
  return '点分组可预览示例课表，公共课会自动合并。'
})
</script>

<template>
  <view class="setup" :class="{ 'motion-on': !reducedMotion }">
    <view class="setup-intro">
      <text class="section-title">{{ pendingLawProfile ? `${pendingLawProfile.major} · ${preview?.name || '选择课表分组'}` : '选择专业' }}</text>
      <text v-if="preview" class="hint">{{ preview.differences.length ? '只列出与其他组不同的课程安排。' : '以下是本组的课程安排。' }}{{ canCancel ? '改选后保留个人课和原有调整。' : '' }}</text>
      <text v-else class="hint">{{ pendingLawProfile ? groupHint : '2026—2027 学年第一学期' }}</text>
    </view>
    <template v-if="preview">
      <view class="group-actions study-reveal">
        <button class="ny-button-secondary" @click="previewName = undefined">
          返回对照
        </button>
        <button class="ny-button group-confirm" @click="emit('group', preview.name)">
          使用{{ preview.name }}
        </button>
      </view>
      <view class="class-list">
        <view v-for="row in preview.differences.length ? preview.differences : preview.rows" :key="row.id" class="class-option">
          <view class="option-copy">
            <text class="class-option-name">{{ row.title }}</text>
            <text class="class-option-note">{{ row.schedule }}</text>
          </view>
        </view>
      </view>
    </template>
    <view v-else-if="pendingLawProfile" class="class-list study-reveal">
      <button v-for="group in groups" :key="group.name" class="class-option" :disabled="!group.rows.length" @click="previewName = group.name">
        <view class="option-copy">
          <text class="class-option-name">{{ group.name }}{{ store.classProfile?.className === group.name ? ' · 当前' : '' }}</text>
          <template v-if="group.differences[0]">
            <text class="group-example">{{ group.differences[0].title }}</text>
            <text class="class-option-note">{{ group.differences[0].schedule }}</text>
          </template>
          <text v-else class="class-option-note">{{ group.rows.length ? '预览课程安排' : '本学期缺少该组课表' }}</text>
        </view>
        <WdIcon v-if="group.rows.length" name="arrow-right" size="28rpx" />
      </button>
    </view>
    <view v-else class="class-list">
      <button v-for="(profile, index) in CLASS_PROFILES" :key="profile.classId" class="class-option" @click="emit('profile', index)">
        <view class="option-copy">
          <text class="class-option-name">{{ profile.major }}</text>
          <text v-if="isLawProfile(profile)" class="class-option-note">下一步确认课表分组</text>
        </view>
        <WdIcon name="arrow-right" size="28rpx" />
      </button>
    </view>
    <template v-if="!pendingLawProfile">
      <text class="setup-note">专业课表使用示例数据，可自行添加或调整课程。</text>
      <button v-if="canSkip" class="ny-button-secondary" @click="emit('skip')">
        先创建空课表
      </button>
    </template>
    <button v-else-if="!preview" class="ny-button-secondary group-back" @click="emit('back')">
      返回专业列表
    </button>
    <button v-if="canCancel" class="text-button group-cancel" @click="emit('cancel')">
      返回我的课表
    </button>
  </view>
</template>

<style scoped src="../timetable/section-motion.css"></style>

<style scoped>
.section-title { display: block; font-size: 34rpx; font-weight: 700; line-height: 1.45; }
.hint { display: block; margin-top: 14rpx; color: var(--ny-ink-secondary); font-size: 26rpx; line-height: 1.8; }
.setup { padding: 18px 16px; }
.setup-intro { margin-bottom: 32rpx; }
.setup-intro .section-title { font-size: 20px; }
.setup-intro .hint { margin-top: 4px; font-size: 13px; }
.class-list { overflow: hidden; padding: 0 14px; border: 1rpx solid var(--ny-line); border-radius: 15px; background: var(--ny-surface); }
.class-list .class-option:last-child { border-bottom: 0; }
.class-option { display: flex; align-items: center; justify-content: space-between; gap: 24rpx; width: 100%; min-height: 50px; margin: 0; padding: 12px 0; border-bottom: 1rpx solid var(--ny-line); border-radius: 0; background: transparent; color: var(--ny-purple); text-align: left; line-height: 1.6; }
.option-copy { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.group-example { display: block; margin-top: 4px; font-size: 14px; font-weight: 600; }
.group-actions { display: grid; grid-template-columns: 2fr 3fr; gap: 10px; margin-bottom: 14px; }
.group-actions button { width: 100%; margin: 0; }
.group-back { margin-top: 14px; }
.class-option-name, .class-option-note { display: block; }
.class-option-name { color: var(--ny-ink); font-size: 15px; font-weight: 650; }
.class-option-note { margin-top: 5rpx; color: var(--ny-ink-secondary); font-size: 12px; font-weight: 400; }
.setup-note { display: block; margin: 14px 0; color: var(--ny-ink-secondary); font-size: 12px; line-height: 1.6; }
.text-button { display: flex; align-items: center; justify-content: center; min-height: 88rpx; margin: 12rpx 0 0; background: transparent; color: var(--ny-purple); font-size: 26rpx; font-weight: 500; }
</style>
