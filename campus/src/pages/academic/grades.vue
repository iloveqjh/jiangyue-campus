<script setup lang="ts">
import { onHide, onShow, onUnload } from '@dcloudio/uni-app'
import WdIcon from '@wot-ui/ui/components/wd-icon/wd-icon.vue'
import { computed, ref, watch } from 'vue'
import CampusState from '../../components/CampusState.vue'
import { reducedMotion } from '../../utils/motion'
import { gradeTerms } from './academic-data'
import AcademicGate from './AcademicGate.vue'
import { useAcademicRecords, useAcademicSession } from './session'

const session = useAcademicSession()
const records = useAcademicRecords(session)
const term = ref(0)
const visible = ref(false)
const pageActive = ref(false)
const rows = computed(() => term.value === 0 ? records.value?.grades ?? [] : [])
const canRecheck = computed(() => pageActive.value && session.recordsScope === 'fixture' && session.academicRecordsState === 'ready')
const recheckDelay = 5000
watch(() => session.bindingGeneration, () => {
  term.value = 0
  visible.value = false
})
watch(() => session.academicRecordsState, (state) => {
  if (session.recordsScope === 'fixture' && state !== 'ready')
    visible.value = false
})
watch([canRecheck, () => session.bindingGeneration], ([enabled], _, onCleanup) => {
  if (!enabled)
    return
  let active = true
  let timer = setTimeout(recheck, recheckDelay)
  onCleanup(() => {
    active = false
    clearTimeout(timer)
  })

  async function recheck() {
    await session.refreshRecords({ keepCurrent: true })
    if (active)
      timer = setTimeout(recheck, recheckDelay)
  }
}, { flush: 'sync' })
const publishedCount = computed(() => rows.value.filter(row => row.score !== null).length)
function changeTerm(event: { detail: { value: string | number } }) {
  term.value = Number(event.detail.value)
  visible.value = false
}
onShow(() => {
  void session.refreshRecords()
  pageActive.value = true
})
function leavePage() {
  pageActive.value = false
  visible.value = false
}
onHide(leavePage)
onUnload(leavePage)
</script>

<template>
  <AcademicGate>
    <view class="study-page">
      <picker mode="selector" :range="gradeTerms" :value="term" @change="changeTerm">
        <view class="grade-term" role="button" aria-label="选择成绩学期">
          <text>{{ gradeTerms[term] }}</text><WdIcon name="arrow-down" size="21rpx" />
        </view>
      </picker>
      <view v-if="rows.length" class="grade-summary">
        <view>
          <text class="summary-label">已公布成绩</text>
          <view class="summary-value">
            <text class="study-num">{{ publishedCount }}</text><text>门</text>
          </view>
        </view>
        <button v-if="publishedCount" class="visibility-button" :class="{ 'revealed': visible, 'motion-on': !reducedMotion }" :aria-pressed="visible" @click="visible = !visible">
          {{ visible ? '隐藏分数' : '显示分数' }}
        </button>
      </view>
      <view v-if="rows.length" class="study-card score-sheet">
        <view v-for="row in rows" :key="row.code" class="grade-row">
          <view class="score-body">
            <text class="score-code">{{ row.code }}</text>
            <text class="study-name">{{ row.name }}</text>
            <text class="score-meta">{{ row.kind }}<template v-if="row.published"> · {{ row.published }}公布</template></text>
          </view>
          <view v-if="row.score === null" class="waiting-score">
            待公布
          </view>
          <view v-else-if="visible" class="score-reveal">
            <text class="score-value study-num">{{ row.score }}</text><text>分</text>
          </view>
          <view v-else class="masked-score" aria-label="分数已隐藏">
            ••
          </view>
        </view>
      </view>
      <view v-else class="study-empty">
        <CampusState :title="session.student === 'b' ? '这位演示学生暂无成绩数据' : '该学期暂无成绩记录'" icon="calendar-line" />
      </view>
    </view>
  </AcademicGate>
</template>

<style scoped src="./study.css"></style>

<style scoped>
.grade-term { display: inline-flex; align-items: center; gap: 10rpx; min-height: 76rpx; color: var(--ny-purple); font-size: 30rpx; font-weight: 600; }
.grade-summary { display: flex; align-items: center; justify-content: space-between; gap: 18rpx; margin-top: 25rpx; padding: 27rpx 30rpx; border: 1rpx solid var(--ny-line); border-radius: 20rpx; background: var(--ny-surface-tint); }
.summary-label { color: var(--ny-ink-secondary); font-size: 24rpx; }
.summary-value { display: flex; align-items: baseline; gap: 9rpx; margin-top: 4rpx; color: var(--ny-purple-deep); font-size: 25rpx; line-height: 1.1; }
.summary-value .study-num { font-size: 78rpx; }
.visibility-button { display: flex; align-items: center; justify-content: center; min-height: 44px; margin: 0; border: 1rpx solid var(--ny-line); border-radius: 13rpx; padding: 0 23rpx; background: var(--ny-surface); color: var(--ny-purple); font-size: 25rpx; line-height: 76rpx; }
.visibility-button::after { border: 0; }
.visibility-button.revealed { border-color: var(--ny-purple); }
.visibility-button.motion-on { transition: border-color var(--ny-motion-fast, 100ms); }
@media (prefers-reduced-motion: reduce) {
  .visibility-button.motion-on { transition: none; }
}
.score-sheet { margin-top: 24rpx; padding: 0 26rpx; }
.grade-row { display: flex; align-items: center; justify-content: space-between; gap: 14rpx; padding: 22rpx 0; border-top: 1rpx solid var(--ny-line); }
.grade-row:first-child { border-top: 0; }
.score-body { flex: 1; min-width: 0; }
.score-code { display: block; color: var(--ny-purple); font-size: 20rpx; font-weight: 600; letter-spacing: 1rpx; }
.score-meta { color: var(--ny-ink-secondary); font-size: 23rpx; }
.masked-score, .score-reveal { min-width: 126rpx; text-align: right; }
.score-reveal { color: var(--ny-purple-deep); font-size: 22rpx; }
.score-value { margin-right: 4rpx; font-size: 49rpx; line-height: 1.2; }
.masked-score { color: var(--ny-ink-secondary); font-size: 34rpx; letter-spacing: 5rpx; }
.waiting-score { color: var(--ny-ink-secondary); font-size: 24rpx; }
</style>
