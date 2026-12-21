<script setup lang="ts">
import type { AcademicRecordsState } from '../../types/academic'
import { computed } from 'vue'
import CampusState from '../../components/CampusState.vue'
import { useAcademicSession } from './session'

const session = useAcademicSession()
const statusTitles: Record<AcademicRecordsState, string> = {
  loading: '正在读取本人的学业记录',
  ready: '',
  denied: '本学期学业记录未获授权',
  error: '学业记录暂时无法读取',
}
const status = computed(() => {
  const state: AcademicRecordsState = session.academicRecordsState
  return statusTitles[state]
})
function openIdentity() {
  uni.navigateTo({ url: '/pages/academic/identity?from=return' })
}
function openAccount() {
  uni.navigateTo({ url: '/pages/account/index' })
}
</script>

<template>
  <view v-if="session.recordsScope === 'demo' || (session.recordsScope === 'fixture' && session.academicRecordsState === 'ready')" class="private-page">
    <slot />
    <text class="source-note">{{ session.recordsScope === 'fixture' ? '本机教务模拟' : '本机教务演示' }}</text>
  </view>
  <CampusState v-else-if="session.recordsScope === 'fixture'" icon="calendar-line" :title="status" :description="session.academicRecordsIssue">
    <button v-if="session.academicRecordsState === 'error'" class="ny-button" @click="session.refreshRecords()">
      重新读取
    </button>
  </CampusState>
  <CampusState v-else-if="session.preview" icon="user" title="先完成演示认证" description="绑定虚构学生后，可查看这位学生的学业记录。">
    <button class="ny-button" @click="openIdentity">
      体验演示身份
    </button>
  </CampusState>
  <CampusState v-else-if="session.syntheticAcademicsEnabled" icon="user" title="登录学生账号后查看">
    <button class="ny-button" @click="openAccount">
      登录江粤校园
    </button>
  </CampusState>
  <CampusState v-else icon="calendar-line" title="学校教务服务尚未开放" description="学校开通后，可在这里查看本人的学业记录。" />
</template>

<style scoped>
.private-page { position: relative; min-height: 100vh; max-width: 920rpx; margin: 0 auto; background: var(--ny-paper); }
.source-note { position: absolute; top: 29rpx; right: 32rpx; pointer-events: none; color: var(--ny-ink-secondary); font-size: 21rpx; }
</style>
