<script setup lang="ts">
import type { ComponentPublicInstance } from 'vue'
import type { Ballot, Invitation, Poll } from './poll'
import type { Range, Slot } from './slots'
import { computed, onUnmounted, ref, watch } from 'vue'
import { reducedMotion } from '../../utils/motion'
import { collectReply, inviteCode, newPoll, nextBallot, parseInvite, pollDeadline, pollResults, replyCode, slotStart } from './poll'
import { tiles, windows } from './slots'

type RankedSlot = ReturnType<typeof pollResults>['ranked'][number] & { past: boolean }
type CompleteRange = Slot & { past: boolean, choices: RankedSlot[] }

const props = defineProps<{ range: Range, scope: string, memberEntry?: boolean, picked?: Slot, prefill: (slots: Slot[]) => Promise<{ marks: string, hasExamData: boolean }> }>()
const emit = defineEmits<{ choose: [slot: Slot], invalidateChoice: [] }>()
const mode = ref<'owner' | 'member'>(props.memberEntry ? 'member' : 'owner')
const count = ref('3')
const poll = ref<Poll>()
const savedIds = ref<string[]>([])
const invitationNumber = ref(0)
const invite = ref<Invitation>()
const marks = ref('')
const day = ref('')
const output = ref<{ code: string, withdrawn: boolean }>()
const info = ref('')
const checkedAt = ref(Date.now())
const prefilling = ref(false)
const voteRoot = ref<ComponentPublicInstance | HTMLElement>()
const newPollOpen = ref(false)
const ownerStep = ref<'invite' | 'receive' | ''>('')
const inviteFormOpen = ref(false)
const inviteDraft = ref('')
const resumeUntil = ref(0)
const canResume = computed(() => !invite.value && !inviteDraft.value.trim() && checkedAt.value < resumeUntil.value)
const inviteCodeVisible = ref(false)
const replyCodeVisible = ref(false)
let deadlineTimer: ReturnType<typeof setTimeout> | undefined
let prefillRevision = 0
let viewedBallot: Ballot | undefined
const deadline = computed(() => poll.value && pollDeadline(poll.value.range, poll.value.expires))
const openPoll = computed(() => !!poll.value && !poll.value.closed && checkedAt.value < (deadline.value ?? 0))
const openInvite = computed(() => !!invite.value && checkedAt.value < invite.value.expires)
const results = computed(() => poll.value && pollResults(poll.value))
const supported = computed(() => results.value?.ranked
  .filter(slot => slot.count > 0)
  .map(slot => ({ ...slot, past: slotStart(slot) <= checkedAt.value }))
  .sort((a, b) => Number(a.past) - Number(b.past)) || [])
const inviteCount = computed(() => poll.value?.passes.length ?? 0)
const completeRanges = computed(() => {
  const ranges: CompleteRange[] = []
  if (!results.value || results.value.pending)
    return ranges
  // Equally ranked full-attendance options appear in date and time order.
  for (const slot of supported.value) {
    if (slot.count !== inviteCount.value)
      continue
    const last = ranges[ranges.length - 1]
    if (last && last.past === slot.past && last.date === slot.date && slot.start <= last.end) {
      last.end = slot.end > last.end ? slot.end : last.end
      last.choices.push(slot)
    }
    else {
      ranges.push({ date: slot.date, start: slot.start, end: slot.end, past: slot.past, choices: [slot] })
    }
  }
  return ranges
})
const partialSlots = computed(() => results.value?.pending
  ? supported.value
  : supported.value.filter(slot => slot.count < inviteCount.value))
const selectedInvite = computed(() => poll.value ? inviteCode(poll.value, invitationNumber.value) : '')
const memberTiles = computed(() => invite.value ? tiles(invite.value.range).map((slot, index) => ({ ...slot, index, past: slotStart(slot) <= checkedAt.value })).filter(s => s.date === day.value) : [])
const memberDays = computed(() => invite.value
  ? [...new Set(windows(invite.value.range).filter(s => slotStart(s) > checkedAt.value).map(s => s.date))]
  : [])
const resultLimit = ref(8)
const completeRangeLimit = ref(8)
const exactLimit = ref(8)
const expandedRange = ref('')
const partialOpen = ref(false)
const receiptNumber = ref(0)
const pollLabels = computed(() => savedIds.value.map((_, i) => `投票 ${savedIds.value.length - i}`))
const inviteLabels = computed(() => poll.value?.passes.map((_, i) => `匿名邀请 ${i + 1}`) || [])
const ownerKey = computed(() => `nanyue:availability:owner:${props.scope}`)
const lastInviteKey = computed(() => `nanyue:availability:last-invite:${props.scope}`)

function memberKey(i: Invitation) {
  return `nanyue:availability:member:${props.scope}:${i.poll}:${i.pass}`
}

function refreshDeadline() {
  clearTimeout(deadlineTimer)
  checkedAt.value = Date.now()
  if (props.picked && slotStart(props.picked) <= checkedAt.value)
    emit('invalidateChoice')
  const future = [
    deadline.value,
    invite.value?.expires,
    resumeUntil.value,
    ...(results.value?.ranked.map(slotStart) || []),
    ...(invite.value ? tiles(invite.value.range).map(slotStart) : []),
  ]
    .filter((value): value is number => typeof value === 'number' && value > checkedAt.value)
  if (future.length)
    deadlineTimer = setTimeout(refreshDeadline, Math.min(Math.min(...future) - checkedAt.value, 2147483647))
}

function cancelPrefill() {
  prefillRevision++
  prefilling.value = false
}

watch([poll, invite, resumeUntil], refreshDeadline)
const dayColumns = computed(() => Math.min(4, Math.max(1, memberDays.value.length)))
const dayIndex = computed(() => memberDays.value.indexOf(day.value))
watch(memberDays, (days) => {
  if (days.length && !days.includes(day.value))
    day.value = days[0]!
})
watch([poll, newPollOpen], () => {
  emit('invalidateChoice')
  completeRangeLimit.value = 8
  exactLimit.value = 8
  expandedRange.value = ''
  partialOpen.value = false
  resultLimit.value = 8
})
onUnmounted(() => {
  cancelPrefill()
  poll.value = undefined
  clearTimeout(deadlineTimer)
})

function act(fn: () => void) {
  info.value = ''
  try {
    fn()
  }
  catch (error) {
    info.value = error instanceof Error ? error.message : '本机读写失败，请重试。'
  }
}

function loadOwner(id: string) {
  poll.value = uni.getStorageSync(`${ownerKey.value}:${id}`) || undefined
  invitationNumber.value = 0
  ownerStep.value = ''
  inviteCodeVisible.value = false
}

function saveOwner(p: Poll) {
  uni.setStorageSync(`${ownerKey.value}:${p.id}`, p)
  if (!savedIds.value.includes(p.id)) {
    const existing = uni.getStorageSync(ownerKey.value) || []
    const ids = [p.id, ...existing]
    uni.setStorageSync(ownerKey.value, ids)
    savedIds.value = ids
  }
  poll.value = p
}

watch(() => props.scope, () => {
  cancelPrefill()
  poll.value = undefined
  savedIds.value = []
  invite.value = undefined
  viewedBallot = undefined
  marks.value = ''
  output.value = undefined
  newPollOpen.value = false
  inviteFormOpen.value = false
  replyCodeVisible.value = false
  inviteDraft.value = ''
  resumeUntil.value = 0
  act(() => {
    const ids = uni.getStorageSync(ownerKey.value)
    if (Array.isArray(ids)) {
      savedIds.value = ids
      if (ids.length)
        loadOwner(ids[0])
    }
    // A link for a new invitation must not silently select the previous poll.
    if (props.memberEntry) {
      const code = lastInviteCode()
      if (code) {
        try {
          resumeUntil.value = parseInvite(code, Date.now()).expires
        }
        catch {
          info.value = '上次邀请已失效，请粘贴新邀请码。'
        }
      }
    }
  })
}, { immediate: true })

function lastInviteCode() {
  const code: unknown = uni.getStorageSync(lastInviteKey.value)
  return typeof code === 'string' ? code : ''
}

function resumeInvite() {
  if (inviteDraft.value.trim())
    return
  act(() => {
    const saved = lastInviteCode()
    if (saved) {
      openMemberInvite(saved)
    }
    else if (canResume.value) {
      resumeUntil.value = 0
      info.value = '上次邀请已清除，请重新粘贴邀请码。'
    }
  })
}

function changeMode(next: 'owner' | 'member') {
  if (next === mode.value)
    return
  cancelPrefill()
  emit('invalidateChoice')
  mode.value = next
  info.value = ''
  if (next === 'member' && !invite.value && !props.memberEntry)
    resumeInvite()
}
function create() {
  act(() => {
    saveOwner(newPoll(props.range, Number(count.value), Date.now()))
    invitationNumber.value = 0
    newPollOpen.value = false
    ownerStep.value = 'invite'
    inviteCodeVisible.value = false
    info.value = '已建立本机投票，请给每位成员单独发送一份不同的邀请。'
  })
}
function copy(code: string, type: 'invite' | 'reply') {
  uni.setClipboardData({
    data: code,
    success: () => { info.value = type === 'invite' ? '已复制。' : '已复制，请交回发起人，收取后才会更新。' },
    fail: () => {
      if (type === 'invite')
        inviteCodeVisible.value = true
      else
        replyCodeVisible.value = true
      info.value = '复制失败，可长按选择完整内容。'
    },
  })
}
function changeOwnerStep(step: 'invite' | 'receive') {
  ownerStep.value = ownerStep.value === step ? '' : step
  info.value = ''
}
function setInvitation(index: string | number) {
  invitationNumber.value = Number(index)
  inviteCodeVisible.value = false
  info.value = ''
}
function switchPoll(index: string | number) {
  act(() => loadOwner(savedIds.value[Number(index)]))
}
async function prefillMine() {
  const current = invite.value
  if (!current || Date.now() >= current.expires || prefilling.value)
    return
  const expected = ++prefillRevision
  prefilling.value = true
  info.value = ''
  try {
    const result = await props.prefill(tiles(current.range))
    if (expected !== prefillRevision || Date.now() >= current.expires)
      return
    marks.value = result.marks
    output.value = undefined
    info.value = result.hasExamData ? '已按本人课表和已发布考试预填。请逐段确认后生成答复码。' : '已按本人课表预填。请核对考试和个人安排，再逐段确认。'
  }
  catch (error) {
    if (expected === prefillRevision)
      info.value = error instanceof Error ? error.message : '暂时无法预填，请自行确认。'
  }
  finally {
    if (expected === prefillRevision)
      prefilling.value = false
  }
}
function openMemberInvite(code: string) {
  const next = parseInvite(code, Date.now())
  const bound = uni.getStorageSync(`nanyue:availability:seat:${props.scope}:${next.poll}`)
  if (bound && bound !== next.pass)
    throw new Error('当前账号已用另一份邀请回答本次投票，请打开原邀请码改答。')
  const prior = uni.getStorageSync(memberKey(next)) as Ballot | undefined
  const recovered = prior ? { code: replyCode(next, prior.revision, prior.marks), withdrawn: prior.marks === 'x' } : undefined
  cancelPrefill()
  invite.value = next
  inviteDraft.value = ''
  viewedBallot = prior
  day.value = next.range.date
  marks.value = prior?.marks && prior.marks !== 'x' ? prior.marks : '0'.repeat(tiles(next.range).length)
  output.value = recovered
  if (recovered)
    info.value = '上次生成的码已恢复。请交回发起人，收取后才会更新。'
  inviteFormOpen.value = false
  replyCodeVisible.value = false
}
function enter(input: unknown) {
  act(() => {
    const code = typeof input === 'string' ? input.trim() : ''
    openMemberInvite(code)
    try {
      uni.setStorageSync(lastInviteKey.value, code)
    }
    catch {
      info.value = '邀请已打开。此设备未能保存邀请码，下次请重新粘贴。'
    }
  })
}
function toggle(index: number) {
  cancelPrefill()
  const chars = Array.from(marks.value)
  chars[index] = chars[index] === '1' ? '0' : '1'
  marks.value = chars.join('')
  output.value = undefined
}
function prepareReply(withdraw = false) {
  if (prefilling.value)
    return
  act(() => {
    const i = invite.value!
    if (Date.now() >= i.expires)
      throw new Error('本次邀请已过期。')
    const storageKey = memberKey(i)
    const previous = uni.getStorageSync(storageKey) as Ballot | undefined
    const next = nextBallot(previous, viewedBallot, withdraw ? 'x' : marks.value)
    const encoded = replyCode(i, next.revision, next.marks)
    const key = `nanyue:availability:seat:${props.scope}:${i.poll}`
    const bound = uni.getStorageSync(key)
    if (bound && bound !== i.pass)
      throw new Error('当前账号已用另一份邀请参加本次投票。')
    if (!bound)
      uni.setStorageSync(key, i.pass)
    if (next !== previous)
      uni.setStorageSync(storageKey, next)
    viewedBallot = next
    output.value = { code: encoded, withdrawn: withdraw }
    replyCodeVisible.value = false
    info.value = withdraw ? '请把撤回码交回发起人，收取后才会撤回。' : '请把答复码交回发起人，收取后汇总才会更新。'
  })
}
function receive(code: unknown) {
  act(() => {
    const current: Poll = uni.getStorageSync(`${ownerKey.value}:${poll.value!.id}`)
    if (!current)
      throw new Error('本次投票已不存在。')
    const updated = collectReply(current, typeof code === 'string' ? code : '', Date.now())
    if (updated !== current) {
      saveOwner(updated)
      info.value = '已核对并汇总答复。'
    }
    else {
      if (JSON.stringify(poll.value) !== JSON.stringify(current))
        poll.value = current
      info.value = '这份答复已收取。'
    }
    receiptNumber.value++
  })
}
function finish() {
  const target = poll.value
  uni.showModal({ title: '结束投票？', content: '结束后仍可查看汇总，将停止收取新的答复。', success: ({ confirm }) => {
    if (confirm && target && target === poll.value) {
      act(() => {
        const latest: Poll = uni.getStorageSync(`${ownerKey.value}:${target.id}`)
        if (!latest || latest.id !== target.id)
          throw new Error('本次投票已不存在。')
        saveOwner({ ...latest, closed: true })
      })
    }
  } })
}

function isPicked(slot: Slot) {
  return props.picked?.date === slot.date && props.picked.start === slot.start && props.picked.end === slot.end
}

function rangeKey(range: Slot) {
  return `${range.date} ${range.start}`
}

function toggleRange(key: string) {
  expandedRange.value = expandedRange.value === key ? '' : key
  exactLimit.value = 8
}

// #ifdef H5
watch([mode, ownerStep, newPollOpen, inviteFormOpen, invite, poll, receiptNumber], () => {
  const root = voteRoot.value
  const element = root instanceof HTMLElement ? root : root?.$el
  for (const wrapper of element?.querySelectorAll('[aria-label]') ?? []) {
    const label = wrapper.getAttribute('aria-label')
    if (label)
      wrapper.querySelector('input, textarea')?.setAttribute('aria-label', label)
  }
}, { immediate: true, flush: 'post' })
// #endif
</script>

<template>
  <view ref="voteRoot" class="vote" :class="{ 'motion-on': !reducedMotion }">
    <view class="roles study-choices">
      <button role="button" tabindex="0" :class="{ selected: mode === 'owner' }" :aria-pressed="mode === 'owner'" @click="changeMode('owner')">
        发起和收票
      </button>
      <button role="button" tabindex="0" :class="{ selected: mode === 'member' }" :aria-pressed="mode === 'member'" @click="changeMode('member')">
        成员填报
      </button>
    </view>
    <template v-if="mode === 'owner'">
      <view v-if="!poll || newPollOpen" class="panel">
        <view class="panel-head">
          <text class="heading">新建投票</text>
          <button v-if="poll" class="subtle" role="button" tabindex="0" @click="newPollOpen = false">
            返回当前投票
          </button>
        </view>
        <slot name="range" />
        <view class="field">
          <text>邀请人数</text><input v-model="count" type="number" :maxlength="2" aria-label="邀请人数">
        </view>
        <button class="primary" role="button" tabindex="0" @click="create">
          按所选时段新建投票
        </button>
        <text class="note">每人一份邀请，答复汇总保存在发起人设备。</text>
        <text v-if="info" role="status" class="notice">{{ info }}</text>
      </view>
      <template v-else-if="poll && results">
        <view class="panel">
          <view class="panel-head">
            <text class="heading">当前投票</text>
            <button class="subtle" role="button" tabindex="0" @click="newPollOpen = true; info = ''">
              新建投票
            </button>
          </view>
          <text class="poll-date">{{ poll.range.date }}{{ poll.range.date === poll.range.through ? '' : ` 至 ${poll.range.through}` }}</text>
          <text class="note">{{ poll.range.start }}–{{ poll.range.end }} · {{ poll.range.duration }} 分钟 · {{ openPoll ? '收票中' : '已截止' }}</text>
          <picker v-if="savedIds.length > 1" :range="pollLabels" @change="switchPoll($event.detail.value)">
            <view class="picker-key switch-poll" role="button" tabindex="0">
              切换已建投票 ›
            </view>
          </picker>
          <view v-if="openPoll" class="steps study-choices">
            <button role="button" tabindex="0" :aria-expanded="ownerStep === 'invite'" :class="{ selected: ownerStep === 'invite' }" @click="changeOwnerStep('invite')">
              发邀请
            </button>
            <button role="button" tabindex="0" :aria-expanded="ownerStep === 'receive'" :class="{ selected: ownerStep === 'receive' }" @click="changeOwnerStep('receive')">
              收答复
            </button>
          </view>
          <template v-if="openPoll && ownerStep === 'invite'">
            <picker :range="inviteLabels" :value="invitationNumber" @change="setInvitation($event.detail.value)">
              <view class="field picker-key" role="button" tabindex="0">
                匿名邀请 {{ invitationNumber + 1 }} / {{ poll.passes.length }} ›
              </view>
            </picker>
            <view class="actions">
              <button class="primary" role="button" tabindex="0" @click="copy(selectedInvite, 'invite')">
                复制这份邀请
              </button>
              <button v-if="invitationNumber + 1 < poll.passes.length" role="button" tabindex="0" @click="setInvitation(invitationNumber + 1)">
                下一份邀请
              </button>
            </view>
            <button class="subtle align-start" role="button" tabindex="0" :aria-expanded="inviteCodeVisible" @click="inviteCodeVisible = !inviteCodeVisible">
              {{ inviteCodeVisible ? '收起邀请码' : '显示邀请码' }}
            </button>
            <text v-if="inviteCodeVisible" class="code" selectable>{{ selectedInvite }}</text>
          </template>
          <form v-else-if="openPoll && ownerStep === 'receive'" @submit="receive($event.detail.value.code)">
            <view class="code-fields">
              <textarea :key="receiptNumber" name="code" class="field" :maxlength="1200" aria-label="成员答复码" placeholder="粘贴成员交回的答复码" />
              <button class="primary" role="button" tabindex="0" form-type="submit">
                收取答复
              </button>
            </view>
          </form>
          <text v-if="info" role="status" class="notice">{{ info }}</text>
        </view>
        <view class="panel">
          <view class="panel-head">
            <text class="heading">答复汇总</text>
            <text class="reply-count">{{ results.replied }} / {{ inviteCount }} 已答</text>
          </view>
          <text v-if="results.pending" class="note">还有 {{ results.pending }} 人未答复。</text>
          <text v-if="results.replied < Math.min(3, inviteCount)" class="note">{{ openPoll ? `收到 ${Math.min(3, inviteCount)} 份答复后展示时段汇总。` : '答复不足，无法展示时段汇总。' }}</text>
          <text v-else-if="!supported.length" class="note">已收到的答复里，暂时没人确认能全程参加。</text>
          <template v-else>
            <template v-if="completeRanges.length">
              <text class="result-heading">全员可到</text>
              <view class="result-list">
                <view v-for="block in completeRanges.slice(0, completeRangeLimit)" :key="rangeKey(block)" class="complete-range">
                  <button class="row range-summary" :class="{ selected: block.choices.some(isPicked) }" role="button" :disabled="block.past" :tabindex="block.past ? -1 : 0" :aria-expanded="expandedRange === rangeKey(block)" @click="toggleRange(rangeKey(block))">
                    <view class="row-time">
                      <text class="note">{{ block.date }}</text>
                      <text class="clock">{{ block.start }}–{{ block.end }}</text>
                    </view>
                    <view class="range-meta">
                      <text>{{ inviteCount }} 人可到</text>
                      <text class="note">{{ block.past ? '开始时间已过' : expandedRange === rangeKey(block) ? '收起时段' : '展开时段' }}</text>
                    </view>
                  </button>
                  <view v-if="!block.past && expandedRange === rangeKey(block)" class="exact-options study-reveal study-choices">
                    <button v-for="s in block.choices.slice(0, exactLimit)" :key="s.index" :class="{ selected: isPicked(s) }" role="button" tabindex="0" :aria-label="`${s.date} ${s.start}–${s.end}`" :aria-pressed="isPicked(s)" @click="emit('choose', s)">
                      {{ s.start }}–{{ s.end }}
                    </button>
                    <button v-if="exactLimit < block.choices.length" class="subtle more-options" role="button" tabindex="0" @click="exactLimit += 8">
                      更多可选时段
                    </button>
                  </view>
                </view>
              </view>
              <button v-if="completeRangeLimit < completeRanges.length" class="subtle" role="button" tabindex="0" @click="completeRangeLimit += 8">
                更多全员空档
              </button>
            </template>
            <text v-else-if="!results.pending" class="note">暂无全员可到的时段。</text>
            <template v-if="partialSlots.length">
              <button class="subtle align-start" role="button" tabindex="0" :aria-expanded="partialOpen" @click="partialOpen = !partialOpen">
                {{ partialOpen ? '收起部分人可到时段' : '查看部分人可到时段' }}
              </button>
              <template v-if="partialOpen">
                <view class="result-list">
                  <button v-for="s in partialSlots.slice(0, resultLimit)" :key="s.index" class="row" :class="{ selected: isPicked(s) }" role="button" :disabled="s.past" :tabindex="s.past ? -1 : 0" :aria-pressed="isPicked(s)" @click="emit('choose', s)">
                    <view class="row-time">
                      <text class="note">{{ s.date }}</text>
                      <text class="clock">{{ s.start }}–{{ s.end }}</text>
                    </view>
                    <text class="row-count">{{ s.count }} 人{{ s.past ? ' · 已过' : '可全程参加' }}</text>
                  </button>
                </view>
                <button v-if="resultLimit < partialSlots.length" class="subtle" role="button" tabindex="0" @click="resultLimit += 8">
                  更多时段
                </button>
              </template>
            </template>
          </template>
        </view>
        <button v-if="openPoll" class="subtle align-start" role="button" tabindex="0" @click="finish">
          结束本次投票
        </button>
      </template>
    </template>
    <template v-else>
      <view v-if="!invite || !openInvite || inviteFormOpen" class="panel">
        <text class="heading">打开邀请</text>
        <text v-if="invite && !openInvite" class="notice">邀请已过期，请向发起人获取新邀请。</text>
        <form @submit="enter($event.detail.value.code)">
          <view class="code-fields">
            <textarea v-model="inviteDraft" name="code" class="field" :maxlength="1200" aria-label="邀请码" placeholder="粘贴发给你的邀请码" />
            <button class="primary" role="button" tabindex="0" form-type="submit">
              打开我的邀请
            </button>
          </view>
        </form>
        <button v-if="canResume" class="subtle" role="button" tabindex="0" @click="resumeInvite">
          继续上次填报
        </button>
        <button v-if="invite && openInvite && inviteFormOpen" class="subtle" role="button" tabindex="0" @click="inviteFormOpen = false; inviteDraft = ''; info = ''">
          返回当前邀请
        </button>
        <text v-if="info" role="status" class="notice">{{ info }}</text>
      </view>
      <view v-else class="panel">
        <view class="panel-head">
          <text class="heading">选能参加的时间</text>
          <button class="subtle" role="button" tabindex="0" @click="inviteFormOpen = true; info = ''">
            更换邀请码
          </button>
        </view>
        <text class="note">每段半小时。没有空档也可确认。</text>
        <view class="member-days" :style="{ gridTemplateColumns: `repeat(${dayColumns}, minmax(0, 1fr))` }">
          <view
            v-if="dayIndex >= 0" class="vote-track" aria-hidden="true"
            :style="{ width: `${100 / dayColumns}%`, transform: `translate(${(dayIndex % dayColumns) * 100}%, ${Math.floor(dayIndex / dayColumns) * 100}%)` }"
          />
          <button v-for="d in memberDays" :key="d" role="button" tabindex="0" :class="{ selected: day === d }" :aria-pressed="day === d" @click="day = d">
            {{ d.slice(5) }}
          </button>
        </view>
        <view class="member-times study-choices">
          <button v-for="t in memberTiles" :key="t.index" role="button" :disabled="t.past" :tabindex="t.past ? -1 : 0" :class="{ selected: !t.past && marks[t.index] === '1' }" :aria-pressed="!t.past && marks[t.index] === '1'" @click="toggle(t.index)">
            <text v-if="t.past">已过 </text>
            <text v-else-if="marks[t.index] === '1'" aria-hidden="true">✓ </text>
            {{ t.start }}–{{ t.end }}
          </button>
        </view>
        <button class="subtle" role="button" :tabindex="prefilling ? -1 : 0" :loading="prefilling" :disabled="prefilling" @click="prefillMine">
          用我的课表预填
        </button>
        <button class="primary" role="button" :tabindex="prefilling ? -1 : 0" :disabled="prefilling" @click="prepareReply()">
          确认并生成答复码
        </button>
        <text v-if="info" role="status" class="notice">{{ info }}</text>
        <view v-if="output" class="reply-box">
          <button class="primary" role="button" tabindex="0" @click="copy(output.code, 'reply')">
            {{ output.withdrawn ? '复制撤回码' : '复制答复码' }}
          </button>
          <button class="subtle align-start" role="button" tabindex="0" :aria-expanded="replyCodeVisible" @click="replyCodeVisible = !replyCodeVisible">
            {{ output.withdrawn ? (replyCodeVisible ? '收起撤回码' : '显示撤回码') : (replyCodeVisible ? '收起答复码' : '显示答复码') }}
          </button>
          <text v-if="replyCodeVisible" class="code" selectable>{{ output.code }}</text>
        </view>
        <button class="subtle align-start" role="button" :tabindex="prefilling ? -1 : 0" :disabled="prefilling" @click="prepareReply(true)">
          生成撤回答复码
        </button>
      </view>
    </template>
  </view>
</template>

<style scoped src="../timetable/section-motion.css"></style>

<style scoped>
.vote, .panel, .code-fields, .reply-box, .result-list { display: flex; flex-direction: column; gap: 16rpx; }
.panel {
  padding: 24rpx;
  border: 1px solid var(--ny-line);
  border-radius: 15px;
  background: var(--ny-surface);
}
.panel-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12rpx;
}
.vote button {
  display: flex;
  min-width: 0;
  min-height: 44px;
  box-sizing: border-box;
  justify-content: center;
  align-items: center;
  margin: 0;
  padding: 12rpx 10rpx;
  border: 1px solid var(--ny-line);
  border-radius: 14rpx;
  background: var(--ny-surface);
  color: var(--ny-ink);
  font-size: 14px;
  font-weight: 600;
  line-height: 1.4;
}
.vote button::after { border: 0; }
.roles, .steps, .actions, .member-times {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10rpx;
}
.actions button:only-child { grid-column: 1 / -1; }
.member-days { position: relative; display: grid; }
.member-days button { height: 44px; padding: 0; margin: 2px; background: transparent; }
.member-days button.selected { background: transparent; border-color: transparent; }
.vote-track { position: absolute; height: 48px; left: 0; top: 0; pointer-events: none; }
.vote-track::before { content: ''; position: absolute; inset: 2px; background: var(--ny-surface-tint); border: 1px solid var(--ny-purple); border-radius: 14rpx; }
.motion-on .vote-track { transition: transform var(--ny-motion-slide, 165ms) var(--ny-motion-ease, cubic-bezier(.22,.75,.25,1)); }
@media (prefers-reduced-motion: reduce) {
  .motion-on .vote-track { transition: none; }
}
.vote .primary {
  border-color: var(--ny-purple);
  background: var(--ny-purple);
  color: var(--wot-button-main-color, #fff);
}
.vote .subtle {
  border-color: transparent;
  color: var(--ny-purple);
  background: transparent;
}
.vote .selected {
  border-color: var(--ny-purple);
  background: var(--ny-surface-tint);
  color: var(--ny-purple);
}
.align-start { align-self: flex-start; }
.heading { font-size: 18px; font-weight: 700; }
.poll-date, .clock { font-size: 17px; font-weight: 680; font-variant-numeric: tabular-nums; }
.field, .switch-poll {
  display: flex;
  min-height: 44px;
  box-sizing: border-box;
  align-items: center;
  gap: 12rpx;
  padding: 14rpx;
  border: 1px solid var(--ny-line);
  border-radius: 12rpx;
  background: var(--ny-surface);
  font-size: 14px;
  line-height: 1.45;
}
.field input { flex: 1; text-align: right; }
textarea.field { display: block; width: 100%; height: 122rpx; }
.note, .code, .notice, .reply-count, .row-count {
  color: var(--ny-ink-secondary);
  line-height: 1.5;
  font-size: 13px;
}
.reply-count { color: var(--ny-purple); font-weight: 650; }
.code, .notice {
  padding: 12rpx 14rpx;
  border-radius: 12rpx;
  background: var(--ny-surface-tint);
}
.code { overflow-wrap: anywhere; word-break: break-all; user-select: all; }
.vote .row {
  justify-content: space-between;
  gap: 12rpx;
  padding: 16rpx;
  text-align: left;
}
.row-time { display: flex; flex-direction: column; gap: 3rpx; }
.result-heading { color: var(--ny-purple); font-size: 14px; font-weight: 700; }
.complete-range {
  overflow: hidden;
  border: 1px solid var(--ny-line);
  border-radius: 16rpx;
}
.vote .range-summary {
  width: 100%;
  border-color: transparent;
  border-radius: 0;
  background: var(--ny-surface-tint);
}
.vote .range-summary.selected { border-color: var(--ny-purple); }
.range-meta { display: flex; flex-shrink: 0; flex-direction: column; gap: 3rpx; color: var(--ny-purple); text-align: right; }
.exact-options {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10rpx;
  padding: 12rpx;
}
.exact-options .more-options { grid-column: 1 / -1; }
@media (max-width: 350px) {
  .vote .range-summary, .vote .exact-options button { padding-right: 4px; padding-left: 4px; }
  .vote .range-summary .clock { font-size: 15px; }
}
.reply-box { padding-top: 10rpx; border-top: 1px solid var(--ny-line); }
</style>
