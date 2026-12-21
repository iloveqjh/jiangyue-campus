<script setup lang="ts">
import type { ClassProfile } from '../../types/timetable'
import WdIcon from '@wot-ui/ui/components/wd-icon/wd-icon.vue'
import { CLASS_PROFILES, isLawProfile, LAW_GROUP_NAMES } from '../../data/timetable'

defineProps<{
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
</script>

<template>
  <view class="setup">
    <view class="setup-intro">
      <text class="section-title">{{ pendingLawProfile ? '确认课表分组' : '选择专业' }}</text>
      <text class="hint">{{ pendingLawProfile ? `${pendingLawProfile?.major}的公共课会自动合并，请选择所在分组。` : '2026—2027 学年第一学期' }}</text>
    </view>
    <view v-if="pendingLawProfile" class="class-list">
      <button v-for="groupName in LAW_GROUP_NAMES" :key="groupName" class="class-option" @click="emit('group', groupName)">
        <view class="option-copy">
          <text class="class-option-name">{{ groupName }}</text>
          <text class="class-option-note">公共课程 + {{ groupName }}课程</text>
        </view>
        <WdIcon name="arrow-right" size="28rpx" />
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
    <text class="setup-note">专业课表使用示例数据，可自行添加或调整课程。</text>
    <button v-if="pendingLawProfile" class="ny-button-secondary" @click="emit('back')">
      返回专业列表
    </button>
    <template v-else>
      <button v-if="canSkip" class="ny-button-secondary" @click="emit('skip')">
        先创建空课表
      </button>
      <button v-if="canCancel" class="text-button" @click="emit('cancel')">
        返回我的课表
      </button>
    </template>
  </view>
</template>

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
.option-copy { flex: 1; min-width: 0; }
.class-option-name, .class-option-note { display: block; }
.class-option-name { color: var(--ny-ink); font-size: 15px; font-weight: 650; }
.class-option-note { margin-top: 5rpx; color: var(--ny-ink-secondary); font-size: 12px; font-weight: 400; }
.setup-note { display: block; margin: 14px 0; color: var(--ny-ink-secondary); font-size: 12px; line-height: 1.6; }
.text-button { display: flex; align-items: center; justify-content: center; min-height: 88rpx; margin: 12rpx 0 0; background: transparent; color: var(--ny-purple); font-size: 26rpx; font-weight: 500; }
</style>
