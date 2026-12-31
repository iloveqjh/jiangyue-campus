<script setup lang="ts">
import type { WorkshopActor } from '../../repositories/materials/workshop'
import type { MaterialProposal } from './proposals'
import { onHide, onLoad, onShow, onUnload } from '@dcloudio/uni-app'
import { computed, nextTick, reactive, ref, watch } from 'vue'
import CampusState from '../../components/CampusState.vue'
import MaterialPlacePhotoGallery from '../../components/MaterialPlacePhotoGallery.vue'
import { PendingRequest } from '../../repositories/community/pending-request'
import { campusMaterialDay } from '../../repositories/materials/availability'
import { isMaterialProposalKind, materialProposalKinds } from '../../repositories/materials/proposal-entry'
import { getWorkshopActor, setWorkshopActor } from '../../repositories/materials/workshop'
import { useCommunityStore } from '../../stores/community'
import { reducedMotion } from '../../utils/motion'
import { placePhotoWorkshop } from './place-photo-workshop'
import { emptyPlaceProposalFields, fieldsForPlaceProposal, isPlaceKind, readPlaceProposalDetails } from './place-proposal.mjs'
import PlacePhotoDraftPreview from './PlacePhotoDraftPreview.vue'
import { proposalSubmissionSource } from './proposal-draft'
import { draftMaterialProposal, materialPlacePhotosEnabled, materialProposalCloudDraftEnabled, materialProposalDraftEnabled, materialProposals, materialProposalsEnabled, materialProposalWorkshop, maxProposalNoticeLength, newProposalRequestId, proposalDestination } from './proposals'

const community = useCommunityStore()
const kinds = materialProposalKinds
const examples = {
  'affair': '校园开源作品马拉松报名。报名截止到周五 18:00。原通知链接：https://example.org/campus-hackathon',
  'course-resource': 'Python 入门练习\n适合刚开始学 Python 的同学，包含练习题和讲解。\n来源链接：https://example.org/python-practice',
  'service': '服务名称：北区共享维修工具角（模拟测试）\n位置：北区生活服务楼一楼，靠近打印店。\n工作日 17:00–20:00 开放。\n怎么办理：现场登记借用，完成后还回。\n服务介绍：提供六角扳手、打气筒和常用维修工具。',
  'nearby': '店名：榕下小碗面（模拟测试）\n就在南门出去沿榕树路走约 300 米。\n推荐：番茄牛肉面和酸豆角。\n人均 18–25 元。\n体验介绍：午饭客人多，14:00 后相对安静。',
}
const notePlaceholders = {
  'affair': '例如报名截止、办理条件或地点',
  'course-resource': '例如适用课程、学习内容或使用方法',
  'service': '例如哪个入口的公告写了开放时间',
  'nearby': '例如什么时候去过，哪些信息还需要核对',
}
const statuses = { pending: '待审核', published: '审核通过', returned: '已退回', withdrawn: '已撤回' }
const form = reactive({ kind: 'affair' as MaterialProposal['kind'], title: '', sourceUrl: '', note: '' })
const places = reactive({ service: emptyPlaceProposalFields(), nearby: emptyPlaceProposalFields() })
const kindOpen = ref(false)
const placeDetailsOpen = ref(false)
const extraOpen = ref(false)
const tab = ref<'submit' | 'mine'>('submit')
const records = ref<MaterialProposal[]>([])
const revisionReason = ref('')
const cursor = ref<string>()
const checking = ref(false)
const reading = ref(false)
const busy = ref(false)
const preparingPhotos = ref(false)
const accountError = ref('')
const listError = ref('')
const actionNotice = ref('')
const actionError = ref('')
const validationError = ref('')
const draftOpen = ref(false)
const draftNotice = ref('')
const organizing = ref(false)
const hasDraft = ref(false)
const draftError = ref('')
const sourceOptions = ref<string[]>([])
const photoEditor = ref<InstanceType<typeof PlacePhotoDraftPreview>>()
const photoScope = ref(0)
const photoReceipt = ref<{ id: string, revision: number, phase: 'loading' | 'ready' | 'error', photos: string[] }>()
const formBusy = computed(() => busy.value || organizing.value || (!materialProposalWorkshop && (checking.value || !!accountError.value)))
const placeKind = computed(() => isPlaceKind(form.kind) ? form.kind : undefined)
const placeForm = computed(() => places[placeKind.value ?? 'service'])
const placeFields = computed(() => placeKind.value ? fieldsForPlaceProposal(placeKind.value) : [])
const basicPlaceFields = computed(() => placeFields.value.filter(field => field.key === 'location' || field.key === 'description'))
const optionalPlaceFields = computed(() => placeFields.value.filter(field => field.key !== 'location' && field.key !== 'description'))
const placeDetailsLabel = computed(() => placeKind.value === 'service' ? '开放时间和办理方式' : '推荐和预算')
const placeProposal = computed(() => !!placeKind.value)
const draftStatus = computed(() => {
  if (!hasDraft.value)
    return ''
  if (!form.sourceUrl.trim() && sourceOptions.value.length)
    return '找到多条公开链接，请在下方选一条来源。'
  if (placeProposal.value)
    return form.title.trim() ? '已整理。请核对名称、位置和介绍。' : '已整理部分内容，请补上名称。'
  return form.sourceUrl.trim() ? '请核对链接和内容，再提交给维护者。' : '请在下方补上公开来源链接。'
})
const showPhotoEditor = computed(() => placeProposal.value && (materialProposalWorkshop || materialPlacePhotosEnabled))
const cloudDraft = computed(() => materialProposalCloudDraftEnabled && !placeProposal.value)
const canSubmit = computed(() => !!form.title.trim() && (!!form.sourceUrl.trim()
  || (placeProposal.value && !!(placeForm.value.location.trim() || placeForm.value.description.trim() || form.note.trim()))))
const titleLabel = computed(() => placeKind.value === 'service' ? '服务名称' : placeKind.value === 'nearby' ? '店名或地点名称' : '资料标题')
const actor = computed(() => materialProposalWorkshop ? getWorkshopActor() : undefined)
const accountBlocked = computed(() => !materialProposalWorkshop && ['absent', 'deleting'].includes(community.accountState))
const canUse = computed(() => materialProposalsEnabled && (materialProposalWorkshop
  ? actor.value === 'student-a' || actor.value === 'student-b'
  : community.loaded && community.accountState === 'active'))
const submitRequest = new PendingRequest(newProposalRequestId)
const withdrawRequest = new PendingRequest(newProposalRequestId)
let viewRevision = 0
let readRevision = 0
let identityRevision = 0
let draftRevision = 0
let photoReadRevision = 0

function clearPhotoReceipt() {
  photoReadRevision++
  photoReceipt.value = undefined
}

function cancelDraft() {
  draftRevision++
  organizing.value = false
}

function clearDraft() {
  cancelDraft()
  draftOpen.value = false
  draftNotice.value = ''
  hasDraft.value = false
  draftError.value = ''
  sourceOptions.value = []
}

function clearForm() {
  photoScope.value++
  revisionReason.value = ''
  form.title = ''
  form.sourceUrl = ''
  form.note = ''
  kindOpen.value = false
  placeDetailsOpen.value = false
  extraOpen.value = false
  Object.assign(places.service, emptyPlaceProposalFields())
  Object.assign(places.nearby, emptyPlaceProposalFields())
}

function resetIdentity() {
  identityRevision++
  readRevision++
  records.value = []
  cursor.value = undefined
  reading.value = false
  busy.value = false
  preparingPhotos.value = false
  clearPhotoReceipt()
  clearForm()
  accountError.value = ''
  listError.value = ''
  actionNotice.value = ''
  actionError.value = ''
  validationError.value = ''
  clearDraft()
  submitRequest.abandon()
  withdrawRequest.abandon()
}

watch(() => materialProposalWorkshop ? [actor.value] : [community.accountRevision, community.currentUser.id], resetIdentity, { flush: 'sync' })
watch(() => [form.kind, form.title, form.sourceUrl, form.note, placeForm.value.location, placeForm.value.description], () => validationError.value = '', { flush: 'sync' })
watch(() => form.kind, () => {
  kindOpen.value = false
  placeDetailsOpen.value = false
  extraOpen.value = placeProposal.value && !!(form.sourceUrl.trim() || form.note.trim())
  sourceOptions.value = []
  hasDraft.value = false
})
watch(records, () => {
  const open = photoReceipt.value
  if (open && !records.value.some(item => item.id === open.id && item.revision === open.revision && canSeeReceiptPhotos(item)))
    clearPhotoReceipt()
}, { flush: 'sync' })

onLoad((query) => {
  if (isMaterialProposalKind(query?.kind))
    form.kind = query.kind
  if (query?.tab === 'mine')
    tab.value = 'mine'
})

function detailMessage(error: unknown, fallback: string) {
  if (!materialProposalWorkshop)
    community.handleAccountError(error)
  return error instanceof Error ? error.message : fallback
}

async function refresh() {
  if (!materialProposalsEnabled)
    return
  const view = ++viewRevision
  checking.value = true
  accountError.value = ''
  try {
    if (!materialProposalWorkshop) {
      await community.refreshOwnDataStatus()
      if (view !== viewRevision || accountBlocked.value)
        return
      await community.initialize()
    }
    if (view === viewRevision && tab.value === 'mine' && canUse.value)
      await readHistory()
  }
  catch (error) {
    if (view === viewRevision)
      accountError.value = detailMessage(error, '暂时无法确认社区账号状态。')
  }
  finally {
    if (view === viewRevision)
      checking.value = false
  }
}

function cancelRead() {
  viewRevision++
  readRevision++
  checking.value = false
  reading.value = false
  clearPhotoReceipt()
  cancelDraft()
}

onShow(() => void refresh())
onHide(cancelRead)
onUnload(() => {
  cancelRead()
  identityRevision++
})

async function readHistory(append = false) {
  if (!canUse.value || reading.value || (append && !cursor.value))
    return
  const revision = ++readRevision
  const identity = identityRevision
  reading.value = true
  listError.value = ''
  try {
    const page = await materialProposals.list('mine', append ? cursor.value : undefined)
    if (revision !== readRevision || identity !== identityRevision)
      return
    const prior = append ? records.value : []
    const seen = new Set(prior.map(item => item.id))
    records.value = [...prior, ...page.items.filter(item => !seen.has(item.id))]
    cursor.value = page.hasMore ? page.cursor : undefined
  }
  catch (error) {
    if (revision === readRevision && identity === identityRevision)
      listError.value = detailMessage(error, '暂时无法读取投稿，请重试。')
  }
  finally {
    if (revision === readRevision && identity === identityRevision)
      reading.value = false
  }
}

function selectTab(option: 'submit' | 'mine') {
  clearPhotoReceipt()
  if (option === 'mine')
    cancelDraft()
  tab.value = option
  actionNotice.value = ''
  actionError.value = ''
  validationError.value = ''
  if (option === 'mine')
    void readHistory()
}

function selectKind(kind: MaterialProposal['kind']) {
  if (form.kind !== kind)
    revisionReason.value = ''
  form.kind = kind
  kindOpen.value = false
}

async function reviseProposal(item: MaterialProposal) {
  const identity = identityRevision
  const view = viewRevision
  const current = () => identity === identityRevision && view === viewRevision && canUse.value
    && tab.value === 'mine' && item.status === 'returned' && records.value.includes(item)
  if (formBusy.value || reading.value || !current())
    return
  busy.value = true
  try {
    // The place editor stays mounted while viewing receipts and may hold unsent photos.
    if (form.title || form.sourceUrl || form.note || draftNotice.value || photoEditor.value?.hasSelection
      || readPlaceProposalDetails('service', places.service) || readPlaceProposalDetails('nearby', places.nearby)) {
      const choice = await uni.showModal({
        title: '替换当前投稿草稿？',
        content: '当前表单、粘贴的原文和已选照片将被清空。退回稿只带回文字，核对后再提交。',
        confirmText: '替换草稿',
        cancelText: '保留草稿',
      })
      if (!choice.confirm || !current())
        return
    }
    clearForm()
    clearDraft()
    Object.assign(form, { kind: item.kind, title: item.title, sourceUrl: item.sourceUrl, note: item.note })
    if (isPlaceKind(item.kind))
      Object.assign(places[item.kind], item.placeDetails)
    revisionReason.value = item.reason || '请核对资料后重投。'
    selectTab('submit')
    await nextTick()
    if (identity === identityRevision && view === viewRevision && tab.value === 'submit') {
      placeDetailsOpen.value = optionalPlaceFields.value.some(field => !!placeForm.value[field.key])
      extraOpen.value = placeProposal.value && !!(form.sourceUrl || form.note)
      uni.pageScrollTo({ scrollTop: 0, duration: 0 })
    }
  }
  catch (error) {
    if (current())
      actionError.value = error instanceof Error ? error.message : '未能载入退回稿，当前草稿已保留。'
  }
  finally {
    if (identity === identityRevision)
      busy.value = false
  }
}

function fillExample() {
  draftNotice.value = examples[form.kind]
  draftError.value = ''
}

async function organizeProposal() {
  if (!(materialProposalDraftEnabled || placeProposal.value) || !canUse.value || !draftOpen.value || tab.value !== 'submit' || formBusy.value)
    return
  const notice = draftNotice.value.trim()
  if (!notice || notice.length > maxProposalNoticeLength) {
    draftError.value = `请粘贴公开原文，最多 ${maxProposalNoticeLength} 字。`
    return
  }
  const revision = ++draftRevision
  const identity = identityRevision
  const isCurrent = () => revision === draftRevision && identity === identityRevision && canUse.value && tab.value === 'submit'
  organizing.value = true
  draftError.value = ''
  try {
    const { draft, sourceOptions: candidates = [] } = await draftMaterialProposal({ kind: form.kind, notice })
    if (!isCurrent())
      return
    if (form.title.trim() || form.sourceUrl.trim() || (!placeProposal.value && form.note.trim()) || readPlaceProposalDetails(form.kind, placeForm.value)) {
      const choice = await uni.showModal({
        title: '更新投稿表单？',
        content: '用这次整理结果替换表单。整理结果里缺少的项目需要补齐。',
        confirmText: '更新草稿',
      })
      if (!isCurrent() || !choice.confirm)
        return
    }
    form.title = draft.title || form.title
    revisionReason.value = ''
    form.sourceUrl = draft.sourceUrl
    if (placeProposal.value) {
      Object.assign(placeForm.value, emptyPlaceProposalFields(), draft.placeDetails)
      placeDetailsOpen.value = optionalPlaceFields.value.some(field => !!placeForm.value[field.key])
    }
    else {
      form.note = draft.note
    }
    sourceOptions.value = candidates.length > 1 ? candidates : []
    hasDraft.value = true
    if (placeProposal.value && (draft.sourceUrl || sourceOptions.value.length || form.note.trim()))
      extraOpen.value = true
    actionError.value = ''
    draftOpen.value = false
    await nextTick()
    if (isCurrent())
      uni.pageScrollTo({ selector: '#proposal-form', duration: 150 })
  }
  catch (error) {
    if (isCurrent()) {
      const message = detailMessage(error, '暂时无法整理，请重试或手动填写。')
      if (isCurrent())
        draftError.value = `${message}原文和表单已保留。`
    }
  }
  finally {
    if (revision === draftRevision)
      organizing.value = false
  }
}

function chooseSource(source: string) {
  form.sourceUrl = source
  actionError.value = ''
}

function chooseActor(value: WorkshopActor) {
  if (!materialProposalWorkshop || value === 'maintainer')
    return
  setWorkshopActor(value)
  void refresh()
}

function retainReceipt(receipt: MaterialProposal) {
  readRevision++
  reading.value = false
  const existing = records.value.find(item => item.id === receipt.id)
  records.value = existing ? records.value.map(item => item.id === receipt.id ? receipt : item) : [receipt, ...records.value]
}

function canSeeReceiptPhotos(item: MaterialProposal) {
  return item.status === 'pending' && isPlaceKind(item.kind) && (materialProposalWorkshop
    || (materialPlacePhotosEnabled && !!item.placePhotoCount))
}

async function readReceiptPhotos(item: MaterialProposal) {
  const active = photoReceipt.value
  if (!canUse.value || !canSeeReceiptPhotos(item) || active?.id !== item.id || active.revision !== item.revision)
    return []
  const revision = photoReadRevision
  const identity = identityRevision
  const isCurrent = () => revision === photoReadRevision && identity === identityRevision && canUse.value
  try {
    const photos = materialProposalWorkshop ? placePhotoWorkshop.read(item.id) : await materialProposals.readPlacePhotos(item.id)
    return isCurrent() ? photos : []
  }
  catch (error) {
    if (!isCurrent())
      return []
    if (!materialProposalWorkshop) {
      if (community.handleAccountError(error))
        return []
      if (error && typeof error === 'object' && 'code' in error && ['NOT_FOUND', 'FORBIDDEN', 'UNAUTHORIZED'].includes(String(error.code))) {
        clearPhotoReceipt()
        readRevision++
        reading.value = false
        void readHistory()
        return []
      }
    }
    throw error
  }
}

async function toggleReceiptPhotos(item: MaterialProposal) {
  if (!canUse.value || busy.value || !canSeeReceiptPhotos(item))
    return
  if (photoReceipt.value?.id === item.id && photoReceipt.value.phase !== 'error') {
    clearPhotoReceipt()
    return
  }
  const revision = ++photoReadRevision
  photoReceipt.value = { id: item.id, revision: item.revision, phase: 'loading', photos: [] }
  try {
    const photos = await readReceiptPhotos(item)
    if (revision === photoReadRevision)
      photoReceipt.value = { id: item.id, revision: item.revision, phase: 'ready', photos }
  }
  catch (error) {
    if (revision === photoReadRevision) {
      if (!materialProposalWorkshop)
        community.handleAccountError(error)
      if (revision === photoReadRevision)
        photoReceipt.value = { id: item.id, revision: item.revision, phase: 'error', photos: [] }
    }
  }
}

async function submit() {
  if (!canUse.value || formBusy.value)
    return
  actionError.value = ''
  actionNotice.value = ''
  validationError.value = ''
  const placeDetails = readPlaceProposalDetails(form.kind, placeForm.value)
  const input = { kind: form.kind, title: form.title.trim(), sourceUrl: '', note: form.note.trim(), ...(placeDetails && { placeDetails }) }
  if (!input.title) {
    validationError.value = `请填写${titleLabel.value}。`
    return
  }
  try {
    input.sourceUrl = proposalSubmissionSource(form.sourceUrl, input.note, placeProposal.value, placeDetails)
  }
  catch (error) {
    if (placeProposal.value && form.sourceUrl.trim())
      extraOpen.value = true
    validationError.value = error instanceof Error ? error.message : '请核对来源信息。'
    return
  }
  form.sourceUrl = input.sourceUrl
  const identity = identityRevision
  const view = viewRevision
  const photoOwner = materialProposalWorkshop && placeProposal.value ? actor.value : undefined
  const sendCloudPhotos = materialPlacePhotosEnabled && placeProposal.value
  busy.value = true
  try {
    let photos: string[] = []
    let photoError = false
    if (showPhotoEditor.value && photoEditor.value) {
      preparingPhotos.value = true
      try {
        photos = await photoEditor.value.capture()
      }
      catch (error) {
        if (identity !== identityRevision || view !== viewRevision)
          return
        if (sendCloudPhotos) {
          actionError.value = error instanceof Error ? error.message : '暂时无法处理照片，可以重试或换一张。'
          return
        }
        photoError = true
      }
      finally {
        if (identity === identityRevision)
          preparingPhotos.value = false
      }
      if (identity !== identityRevision || view !== viewRevision)
        return
    }
    const payload = { ...input, ...(sendCloudPhotos && photos.length > 0 && { placePhotos: photos }) }
    const key = JSON.stringify(payload)
    const clientRequestId = submitRequest.requestId(key)
    const receipt = await materialProposals.submit({ ...payload, clientRequestId })
    if (identity !== identityRevision)
      return
    submitRequest.succeeded(key, clientRequestId)
    if (photoOwner && photos.length) {
      photoError = view !== viewRevision
      if (!photoError) {
        try {
          placePhotoWorkshop.save(receipt.id, photoOwner, photos)
        }
        catch {
          photoError = true
        }
      }
    }
    clearForm()
    clearDraft()
    retainReceipt(receipt)
    tab.value = 'mine'
    actionNotice.value = photoError ? '投稿已提交，照片未能保存在这台设备。' : '已提交，等待维护者核对。'
    void nextTick(() => {
      if (view === viewRevision && identity === identityRevision && tab.value === 'mine')
        uni.pageScrollTo({ scrollTop: 0, duration: 0 })
    })
    void readHistory()
  }
  catch (error) {
    if (identity === identityRevision)
      actionError.value = detailMessage(error, '暂时无法确认投稿是否送达，请重试。')
  }
  finally {
    if (identity === identityRevision)
      busy.value = false
  }
}

async function withdraw(item: MaterialProposal) {
  if (!canUse.value || formBusy.value || item.status !== 'pending')
    return
  const identity = identityRevision
  const view = viewRevision
  busy.value = true
  actionError.value = ''
  actionNotice.value = ''
  try {
    const choice = await uni.showModal({ title: '撤回这条投稿？', content: '撤回后这条投稿会结束审核。', confirmText: '撤回' })
    if (!choice.confirm || identity !== identityRevision || view !== viewRevision || !canUse.value)
      return
    if (photoReceipt.value?.id === item.id)
      clearPhotoReceipt()
    const key = `${item.id}:${item.revision}`
    const clientRequestId = withdrawRequest.requestId(key)
    const receipt = await materialProposals.withdraw({ proposalId: item.id, expectedRevision: item.revision, clientRequestId })
    if (identity !== identityRevision)
      return
    withdrawRequest.succeeded(key, clientRequestId)
    if (materialProposalWorkshop && isPlaceKind(receipt.kind)) {
      try {
        placePhotoWorkshop.remove(receipt.id)
      }
      catch {
        // A withdrawn proposal can no longer expose its locally retained photos.
      }
    }
    retainReceipt(receipt)
    actionNotice.value = '投稿已撤回。'
  }
  catch (error) {
    if (identity === identityRevision) {
      actionError.value = detailMessage(error, '暂时无法确认是否撤回，请重试。')
      void readHistory()
    }
  }
  finally {
    if (identity === identityRevision)
      busy.value = false
  }
}

function openPublished(item: MaterialProposal) {
  if (!canUse.value)
    return
  const url = proposalDestination(item)
  if (url)
    uni.navigateTo({ url })
}

function goAccount() {
  uni.navigateTo({ url: '/pages/profile/data' })
}
</script>

<template>
  <view class="proposal-page">
    <CampusState v-if="!materialProposalsEnabled" title="资料推荐暂未开放" />
    <CampusState v-else-if="accountBlocked" :title="community.accountState === 'deleting' ? '正在处理你的社区数据' : '先开通校园社区'" description="开通后可以推荐资料、查看自己的投稿进度。">
      <button class="ny-button-secondary" @click="goAccount">
        {{ community.accountState === 'deleting' ? '继续处理我的数据' : '查看并开通社区' }}
      </button>
    </CampusState>
    <CampusState v-else-if="accountError && !canUse" title="暂时无法确认社区账号" :description="accountError" tone="error">
      <button class="ny-button-secondary" @click="refresh">
        重试
      </button>
    </CampusState>
    <template v-else>
      <view v-if="materialProposalWorkshop" class="proposal-section demo">
        <text>本机演示，请使用虚构内容。</text>
        <view class="proposal-actions">
          <button class="ny-link" :aria-pressed="actor === 'student-a'" :disabled="actor === 'student-a'" @click="chooseActor('student-a')">
            同学甲
          </button>
          <button class="ny-link" :aria-pressed="actor === 'student-b'" :disabled="actor === 'student-b'" @click="chooseActor('student-b')">
            同学乙
          </button>
        </view>
      </view>
      <CampusState v-if="checking && !canUse && !materialProposalWorkshop" title="正在读取社区账号" tone="loading" />
      <template v-else-if="canUse">
        <view v-if="accountError" class="proposal-section">
          <text class="action-error" role="alert">{{ accountError }}</text>
          <button class="ny-link" @click="refresh">
            重新确认账号
          </button>
        </view>
        <view class="proposal-tabs resource-tabs" :class="{ 'mine': tab === 'mine', 'tab-motion': !reducedMotion }">
          <button :class="{ active: tab === 'submit' }" :aria-pressed="tab === 'submit'" :disabled="busy" @click="selectTab('submit')">
            <text class="choice-label">新投稿</text>
          </button>
          <button :class="{ active: tab === 'mine' }" :aria-pressed="tab === 'mine'" :disabled="busy" @click="selectTab('mine')">
            <text class="choice-label">我的投稿</text>
          </button>
        </view>

        <view v-if="tab === 'submit' || showPhotoEditor" id="proposal-form" :hidden="tab !== 'submit'" class="proposal-section">
          <view v-if="revisionReason" class="draft-status" role="status">
            <text>退回原因 · {{ revisionReason }}</text>
            <text class="body">核对后作为新投稿提交，原回执保留。</text>
          </view>
          <button class="kind-toggle" :aria-expanded="kindOpen" :disabled="formBusy" @click="kindOpen = !kindOpen">
            <text class="kind-prompt">投稿类型</text>
            <text class="kind-current">{{ kinds[form.kind] }}</text>
            <text class="disclosure-symbol" aria-hidden="true">{{ kindOpen ? '−' : '+' }}</text>
          </button>
          <view v-if="kindOpen" class="kind-options" :class="{ 'kind-motion': !reducedMotion }">
            <button v-for="(label, kind) in kinds" :key="kind" :class="{ selected: form.kind === kind }" :aria-pressed="form.kind === kind" :disabled="formBusy" @click="selectKind(kind)">
              <text class="choice-label">{{ label }}</text>
            </button>
          </view>

          <view v-if="materialProposalDraftEnabled || placeProposal" class="draft-panel">
            <button class="draft-entry" :aria-expanded="draftOpen" :disabled="formBusy" @click="draftOpen = !draftOpen">
              <text>{{ cloudDraft ? '粘贴原文，AI 整理' : '粘贴原文，自动整理' }}</text>
              <text class="draft-entry-mark" aria-hidden="true">{{ draftOpen ? '−' : '+' }}</text>
            </button>
            <view v-if="draftOpen" class="draft-body">
              <text class="helper">{{ placeProposal ? '可粘贴服务说明或探店体验，最多 6000 字。' : '可粘贴公开通知或课程介绍，最多 6000 字。核对草稿后再提交。' }}</text>
              <text v-if="cloudDraft" class="helper">整理时会将这段原文发送给 AI，请勿粘贴私人信息。</text>
              <textarea v-model="draftNotice" class="draft-input" :maxlength="maxProposalNoticeLength" :disabled="formBusy" aria-label="待整理的原文" placeholder="粘贴公开原文，可以连同来源链接一起贴进来" />
              <view class="draft-controls">
                <button v-if="materialProposalWorkshop && !draftNotice" class="ny-link" :disabled="formBusy" @click="fillExample">
                  试填一段示例
                </button>
                <text class="draft-count">{{ draftNotice.length }} / {{ maxProposalNoticeLength }}</text>
              </view>
              <button class="ny-button submit" :disabled="formBusy || !draftNotice.trim()" @click="organizeProposal">
                {{ organizing ? '正在整理…' : '整理成投稿草稿' }}
              </button>
              <text v-if="draftError" class="action-error" role="alert">{{ draftError }}</text>
            </view>
          </view>

          <view class="proposal-form">
            <text v-if="draftStatus" class="draft-status" role="status">{{ draftStatus }}</text>
            <text class="form-label">{{ titleLabel }}</text>
            <input v-model="form.title" :maxlength="100" :disabled="formBusy" :aria-label="titleLabel" aria-required="true" :placeholder="`填写${titleLabel}`">
            <view v-if="placeProposal" id="place-proposal-fields" class="place-structured">
              <text class="place-field-hint">位置和介绍，填一项即可。</text>
              <view v-for="field in basicPlaceFields" :key="field.key">
                <text class="form-label">{{ field.label }}</text>
                <textarea v-if="field.long" v-model="placeForm[field.key]" class="place-description" :maxlength="field.limit" :disabled="formBusy" :aria-label="field.label" :placeholder="field.placeholder" />
                <input v-else v-model="placeForm[field.key]" :maxlength="field.limit" :disabled="formBusy" :aria-label="field.label" :placeholder="field.placeholder">
              </view>
            </view>
            <view v-if="showPhotoEditor" class="place-photo-section">
              <text v-if="revisionReason" class="helper">重投只带回文字，如需附图请重新选择。</text>
              <PlacePhotoDraftPreview ref="photoEditor" :scope="`${photoScope}:${placeKind}`" :cloud="materialPlacePhotosEnabled" :disabled="formBusy" />
            </view>
            <text v-else-if="revisionReason && placeProposal" class="helper">重投只带回文字，暂时无法附图。</text>
            <view v-if="placeProposal" class="optional-place">
              <button class="optional-toggle" :aria-expanded="placeDetailsOpen" :disabled="formBusy" @click="placeDetailsOpen = !placeDetailsOpen">
                <text>{{ placeDetailsLabel }}（选填）</text>
                <text class="disclosure-symbol" aria-hidden="true">{{ placeDetailsOpen ? '−' : '+' }}</text>
              </button>
              <view v-if="placeDetailsOpen" class="place-structured optional-fields">
                <view v-for="field in optionalPlaceFields" :key="field.key">
                  <text class="form-label">{{ field.label }}</text>
                  <textarea v-if="field.long" v-model="placeForm[field.key]" :maxlength="field.limit" :disabled="formBusy" :aria-label="field.label" :placeholder="field.placeholder" />
                  <input v-else v-model="placeForm[field.key]" :maxlength="field.limit" :disabled="formBusy" :aria-label="field.label" :placeholder="field.placeholder">
                </view>
              </view>
            </view>
            <button v-if="placeProposal" class="optional-toggle" :aria-expanded="extraOpen" :disabled="formBusy" @click="extraOpen = !extraOpen">
              <text>来源和私密备注（选填）</text>
              <text class="disclosure-symbol" aria-hidden="true">{{ extraOpen ? '−' : '+' }}</text>
            </button>
            <view v-if="!placeProposal || extraOpen" id="proposal-additional">
              <text class="form-label">公开来源链接{{ placeProposal ? '（选填）' : '' }}</text>
              <input v-model="form.sourceUrl" :maxlength="500" :disabled="formBusy" aria-label="公开来源链接" placeholder="https://">
              <view v-if="sourceOptions.length" class="source-options">
                <text class="helper">原文中的链接</text>
                <button v-for="source in sourceOptions" :key="source" class="source-option" :aria-pressed="form.sourceUrl === source" :disabled="formBusy" @click="chooseSource(source)">
                  {{ source }}
                </button>
              </view>
              <text class="form-label">{{ placeProposal ? '给审核者的私密备注' : '备注（仅审核可见）' }}</text>
              <textarea v-model="form.note" :maxlength="500" :disabled="formBusy" aria-label="备注" :placeholder="notePlaceholders[form.kind]" />
            </view>
            <text v-if="!placeProposal" class="helper">维护者核对后发布。请勿填写私人联系方式。</text>
            <text v-if="validationError || actionError" class="action-error" role="alert">{{ validationError || actionError }}</text>
            <button class="ny-button submit" :disabled="formBusy || !canSubmit" @click="submit">
              {{ preparingPhotos ? '正在处理照片…' : busy ? '正在提交…' : placeProposal ? '提交审核' : '提交推荐' }}
            </button>
          </view>
        </view>

        <template v-if="tab === 'mine'">
          <view v-if="actionNotice || actionError" class="proposal-section list-feedback">
            <text v-if="actionError" class="action-error" role="alert">{{ actionError }}</text>
            <text v-else role="status">{{ actionNotice }}</text>
          </view>
          <CampusState v-if="reading && !records.length" title="正在读取投稿" tone="loading" />
          <CampusState v-else-if="!records.length && !listError" title="还没有投稿">
            <button class="ny-button-secondary" @click="selectTab('submit')">
              推荐一条资料
            </button>
          </CampusState>
          <view v-for="item in records" :key="item.id" class="proposal-section receipt">
            <view class="receipt-heading">
              <text class="receipt-title">{{ item.title }}</text>
              <text class="receipt-status" :class="`receipt-status--${item.status}`">{{ statuses[item.status] }}</text>
            </view>
            <text class="helper">{{ kinds[item.kind] }} · {{ campusMaterialDay(item.createdAt) }}</text>
            <text v-if="item.status === 'returned' && item.reason" class="body">退回原因 · {{ item.reason }}</text>
            <view v-if="canSeeReceiptPhotos(item)" class="receipt-photos">
              <button class="ny-link" :aria-expanded="photoReceipt?.id === item.id" :disabled="busy" @click="toggleReceiptPhotos(item)">
                {{ photoReceipt?.id !== item.id ? '查看投稿照片' : photoReceipt.phase === 'error' ? '重试读取照片' : '收起投稿照片' }}
              </button>
              <template v-if="photoReceipt?.id === item.id">
                <text v-if="photoReceipt.phase === 'loading'" class="helper ny-await" role="status">正在读取照片…</text>
                <text v-else-if="photoReceipt.phase === 'error'" class="action-error" role="alert">暂时无法读取照片，请重试。</text>
                <MaterialPlacePhotoGallery v-else-if="photoReceipt.photos.length" :photos="photoReceipt.photos" preview-label="查看投稿照片" :authorize-preview="() => readReceiptPhotos(item)" />
                <text v-else class="helper">这条投稿暂无可查看的照片。</text>
              </template>
            </view>
            <button v-if="item.status === 'pending'" class="ny-link" :disabled="formBusy" @click="withdraw(item)">
              撤回投稿
            </button>
            <button v-else-if="item.status === 'returned'" class="ny-link revise-proposal" :disabled="formBusy || reading" @click="reviseProposal(item)">
              修改后重投
            </button>
            <button v-else-if="proposalDestination(item)" class="ny-link" @click="openPublished(item)">
              查看资料状态
            </button>
          </view>
          <view v-if="cursor || listError" class="proposal-section list-feedback">
            <text v-if="listError" class="action-error" role="alert">{{ listError }}</text>
            <button class="ny-link" :disabled="reading || busy" @click="readHistory(!listError)">
              {{ reading ? '正在读取…' : listError ? '重新读取' : '查看更早的投稿' }}
            </button>
          </view>
        </template>
      </template>
    </template>
  </view>
</template>

<style scoped src="../../styles/resource-tabs.css"></style>

<style scoped>
.proposal-page { min-height: 100vh; padding-bottom: calc(24px + env(safe-area-inset-bottom)); background: var(--ny-paper); color: var(--ny-ink); }
.proposal-section { margin: 18rpx 0; padding: 26rpx 16px; background: var(--ny-surface); }
.proposal-section.demo { display: flex; align-items: center; flex-wrap: wrap; justify-content: space-between; margin: 0; padding-block: 4px; background: var(--ny-surface-tint); }
.kind-options { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12rpx; margin: 0 0 18rpx; }
.proposal-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 12rpx; }
.proposal-tabs > button, .kind-options > button { box-sizing: border-box; display: flex; flex: 1 1 0; align-items: center; justify-content: center; min-width: 0; min-height: 44px; margin: 0; padding: 12rpx; color: var(--ny-ink-secondary); background: transparent; font-size: 15px; line-height: 1.45; text-align: center; }
.choice-label { min-width: 0; white-space: normal; }
.proposal-tabs > button { border: 0; border-bottom: 4rpx solid transparent; border-radius: 0; }
.proposal-tabs > button.active { color: var(--ny-purple); font-weight: 650; }
.kind-options > button { border: 1rpx solid var(--ny-line); border-radius: 10rpx; }
.kind-motion > button { transition: background-color var(--ny-motion-fast) var(--ny-motion-out); }
.kind-options > button.selected { border-color: var(--ny-purple); color: var(--ny-purple); background: var(--ny-surface-tint); font-weight: 600; }
.kind-toggle, .optional-toggle { display: flex; align-items: center; justify-content: space-between; gap: 12rpx; width: 100%; min-height: 44px; margin: 0; padding: 8rpx 0; border: 0; background: transparent; color: var(--ny-purple); font-size: 14px; font-weight: 600; line-height: 1.5; text-align: left; }
.kind-prompt { color: var(--ny-ink-secondary); font-weight: 500; }
.kind-current { margin-left: auto; }
.disclosure-symbol { flex: none; font-size: 31rpx; }
.form-label { display: block; margin: 22rpx 0 10rpx; font-size: 14px; font-weight: 650; line-height: 1.45; }
.form-label:first-child { margin-top: 0; }
#proposal-additional { margin-top: 16px; }
input, textarea { background: var(--ny-paper); box-sizing: border-box; display: block; width: 100%; min-height: 44px; padding: 10px 12px; border: 1rpx solid var(--ny-line); border-radius: 10px; color: var(--ny-ink); font-size: 15px; line-height: 1.5; }
textarea { min-height: 148rpx; }
.place-structured { display: grid; gap: 20rpx; margin-top: 20rpx; }
.place-structured textarea { height: 148rpx; }
.place-structured .place-description { height: 162rpx; }
.place-field-hint { color: var(--ny-ink-secondary); font-size: 13px; line-height: 1.5; }
.optional-place { margin-top: 16rpx; }
.optional-toggle { border-bottom: 1rpx solid var(--ny-line); }
.optional-fields { margin: 14rpx 0; }
.place-photo-section { margin-top: 24rpx; padding-top: 18rpx; border-top: 1rpx solid var(--ny-line); }
.helper, .demo, .list-feedback, .action-error, .body { display: block; color: var(--ny-ink-secondary); font-size: 13px; line-height: 1.6; overflow-wrap: anywhere; }
.helper, .action-error, .body { margin: 12rpx 0 0; }
.action-error { color: var(--ny-danger); }
.draft-panel { margin: 8px 0 16px; border: 1rpx solid var(--ny-line); border-radius: 14px; background: var(--ny-surface-tint); }
.draft-entry { display: flex; align-items: center; justify-content: space-between; gap: 12rpx; width: 100%; min-height: 44px; margin: 0; padding: 12rpx 20rpx; border: 0; background: transparent; color: var(--ny-purple); font-size: 15px; font-weight: 650; text-align: left; line-height: 1.45; }
.draft-entry-mark { flex: none; font-size: 32rpx; }
.draft-body { padding: 0 20rpx 20rpx; }
.draft-input { min-height: 230rpx; margin: 16rpx 0 0; background: var(--ny-surface); }
.draft-controls { display: flex; align-items: center; justify-content: space-between; gap: 12rpx; }
.draft-count { margin-left: auto; color: var(--ny-ink-secondary); font-size: 23rpx; white-space: nowrap; }
.draft-status { display: block; padding: 14rpx 16rpx; border-radius: 8rpx; background: var(--ny-surface-tint); color: var(--ny-ink); font-size: 13px; line-height: 1.6; }
.source-options { display: grid; gap: 10rpx; }
.source-option { min-width: 0; min-height: 44px; margin: 0; padding: 12rpx 16rpx; border: 1rpx solid var(--ny-line); border-radius: 8rpx; background: transparent; color: var(--ny-purple); font-size: 24rpx; line-height: 1.5; text-align: left; white-space: normal; overflow-wrap: anywhere; word-break: break-all; }
.source-option[aria-pressed='true'] { border-color: var(--ny-purple); background: var(--ny-surface-tint); }
.submit { width: 100%; min-height: 44px; margin: 20rpx 0 0; }
.receipt-heading { display: flex; align-items: baseline; gap: 20rpx; }
.receipt-title { flex: 1; min-width: 0; font-size: 29rpx; font-weight: 650; line-height: 1.45; overflow-wrap: anywhere; }
.receipt-photos { margin-top: 8rpx; }
.receipt-status { flex: none; color: var(--ny-ink-secondary); font-size: 24rpx; }
.receipt-status--pending, .receipt-status--published { color: var(--ny-purple); }
.proposal-page .ny-link { min-height: 44px; margin: 0; padding: 6rpx 12rpx 6rpx 0; text-align: left; background: transparent; line-height: 1.45; }
.proposal-actions button[disabled] { color: var(--ny-ink-secondary); }
button::after { border: 0; }
</style>
