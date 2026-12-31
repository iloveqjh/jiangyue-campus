<script setup lang="ts">
import type { CampusMaterial, MaterialKind } from '../../types/materials'
import type { ServiceImageKey } from '../../types/services'
import type { MaterialProposal } from './proposals'
import type { ShopDraft } from './shop-drafts'
import { onHide, onLoad, onShow } from '@dcloudio/uni-app'
import { computed, nextTick, ref, watch } from 'vue'
import CampusHeader from '../../components/CampusHeader.vue'
import CampusState from '../../components/CampusState.vue'
import MaterialPlacePhotoGallery from '../../components/MaterialPlacePhotoGallery.vue'
// #ifndef MP-WEIXIN
import { createResourcePreview } from '../../components/resource-preview'
// #endif
// #ifdef MP-WEIXIN
import ServicePhotoViewer from '../../components/ServicePhotoViewer.vue'
// #endif
import { materialsRepository } from '../../repositories/materials'
import { campusMaterialDay, materialAvailability } from '../../repositories/materials/availability'
import { allMaterialPages } from '../../repositories/materials/load-all'
import { materialPlacePhotosEnabled, readMaterialPlacePhotos } from '../../repositories/materials/place-photos'
import { materialProposalKinds } from '../../repositories/materials/proposal-entry'
import { getWorkshopActor, setWorkshopActor } from '../../repositories/materials/workshop'
import { useCommunityStore } from '../../stores/community'
import { useMaterialsStore } from '../../stores/materials'
import { useProposalReviewBadge } from '../../stores/proposal-review-badge'
import { createCopyAction } from '../../utils/clipboard'
import { reducedMotion } from '../../utils/motion'
import { materialTitle, NEARBY_EVIDENCE } from '../../utils/nearby'
import { editorPhotoUrl, SERVICE_IMAGES } from '../../utils/service-images'
import { affairIntakePrompt, parseAffairIntakeDraft } from './affair-intake'
import { newId, useEditorDrafts } from './editor-drafts'
import { useInitialServiceImport } from './initial-service-import'
import { blankForm, useMaterialEditor } from './material-editor'
import { placePhotoWorkshop } from './place-photo-workshop'
import ProposalReview from './ProposalReview.vue'
import { materialProposalsEnabled, materialProposalWorkshop, withWorkshopPublication } from './proposals'
import { generatePublicationDraft } from './publication-intake'
import ResourceIntake from './ResourceIntake.vue'
import { useReviewPhotos } from './review-photos'
import { saveShopDraft, shopDraftKey } from './shop-drafts'

const community = useCommunityStore()
const materials = useMaterialsStore()
const reviewBadge = useProposalReviewBadge()
const canManage = computed(() => materialsRepository.workshop ? getWorkshopActor() === 'maintainer' : community.currentUser.role === 'admin' && materialsRepository.mode === 'cloud')
const directoryOpen = ref(false)
function draftStorageKey(kind: MaterialKind, linked = false) {
  if (!canManage.value)
    throw new Error('需要资料维护权限。')
  return materialsRepository.workshop
    ? shopDraftKey('workshop', 'demo-editor', kind, linked)
    : shopDraftKey(community.backendEnvironment, community.currentUser.id, kind, linked)
}
const entries = ref<CampusMaterial[]>([])
const loading = ref(false)
const busy = ref(false)
const editor = useMaterialEditor(busy)
const {
  selected,
  group,
  kind,
  category,
  categories,
  evidenceOptions,
  sections,
  form,
  scheduling,
  loadFields,
  prefillProposal,
  addSection,
  moveSection,
  toggleImage,
  chooseCategory,
  chooseEvidence,
  publicationDates,
  publicationInput,
} = editor
const error = ref('')
const actionMessage = ref('')
const aiIntakeOpen = ref(false)
const resourceIntakeOpen = ref(false)
const proposalReviewOpen = ref(false)
const {
  reviewingMaterial,
  intakeMessage,
  drafts,
  draftId,
  currentDraft,
  draftError,
  readDrafts,
  fresh,
  restoreDraft,
  keepDraft,
  showDraft,
  discardDraft,
  keepEditsAfterPublication,
  removeEditorDraft,
  requestId,
  clearRequest,
  preparePublication,
} = useEditorDrafts(editor, { busy, canManage, entries, actionMessage, currentAdmin, draftStorageKey })
const {
  reviewPhotoCount,
  reviewPhotos,
  reviewPhotoLoading,
  reviewPhotoError,
  publishPlacePhotos,
  clearReviewPhotos,
  loadReviewPhotos,
  recheckReviewPhotos,
} = useReviewPhotos(reviewingMaterial, currentAdmin, materialPlacePhotosEnabled, readMaterialPlacePhotos)
const resourceProposal = ref<MaterialProposal>()
const aiJsonOpen = ref(false)
const aiIntakeText = ref('')
const affairNotice = ref('')
const generatingDraft = ref(false)
const intakePending = ref(false)
const copyIntakePrompt = createCopyAction()
const workshopNotice = `标题：开源校园助手黑客松报名
发布单位：合成校园开源社
来源：开源校园助手黑客松演示公告
原通知链接：https://hackathon.example.invalid/announcement
报名开始：2026-12-07
报名截止：2026-12-15T18:00:00+08:00
适用对象：在校学生，1 至 3 人组队
简介：用一件可演示的小作品解决校园里的实际问题。本通知为测试样例。
报名步骤：准备队名、成员和 200 字创意简介。`
const { importResults, confirmImport } = useInitialServiceImport({
  repository: materialsRepository,
  busy,
  canManage,
  actionMessage,
  currentAdmin,
  onImported() {
    materials.invalidate()
    return refresh()
  },
})
// #ifndef MP-WEIXIN
const album = createResourcePreview()
// #endif
// #ifdef MP-WEIXIN
const previewUrl = ref('')
// #endif
const imageOptions: { value: ServiceImageKey, label: string }[] = [
  { value: 'gate3', label: '三号门岗' },
  { value: 'yield-sign', label: '让字牌候车地标' },
  { value: 'bus-board', label: '907路站牌' },
]
let refreshToken = 0
let requestedMaterialId = ''
let adminSession = 0
const statusLabels = { 'published': '当期', 'withdrawn': '已撤下', 'not-yet-effective': '待生效', 'expired': '已过期' } as const
const materialStatus = (material: CampusMaterial) => statusLabels[materialAvailability(material)]
function currentAdmin() {
  const session = adminSession
  return () => canManage.value && session === adminSession
}
function select(entry: CampusMaterial) {
  fresh()
  loadFields(entry)
}
function showEntry(entry: CampusMaterial) {
  actionMessage.value = ''
  select(entry)
  uni.pageScrollTo({ scrollTop: 0, duration: 150 })
}
function startKind(next: MaterialKind) {
  if (kind.value !== next) {
    kind.value = next
    fresh()
  }
}
async function openIntakeEditor(apply: () => void, replaceResource = false) {
  if (!canManage.value || busy.value || intakePending.value)
    return
  const stillMine = currentAdmin()
  const token = refreshToken
  intakePending.value = true
  try {
    if (JSON.stringify(form) !== JSON.stringify(blankForm()) || sections.value.length || (replaceResource && resourceIntakeOpen.value)) {
      const before = editorSnapshot()
      const choice = await uni.showModal({
        title: '打开新的录入表单？',
        content: '当前未保存的输入会从表单移除，已经保存的草稿可以稍后打开。',
      })
      if (!choice.confirm || editorSnapshot() !== before)
        return
    }
    if (stillMine() && refreshToken === token && !busy.value)
      apply()
  }
  catch (cause) {
    if (stillMine() && refreshToken === token)
      intakeMessage.value = cause instanceof Error ? cause.message : '暂时无法打开录入表单，请重试。'
  }
  finally {
    if (stillMine())
      intakePending.value = false
  }
}
function startCompetition() {
  intakeMessage.value = ''
  return openIntakeEditor(() => {
    kind.value = 'affair'
    fresh()
    category.value = 'competition'
    aiIntakeOpen.value = false
    resourceIntakeOpen.value = false
    resourceProposal.value = undefined
    proposalReviewOpen.value = false
    actionMessage.value = ''
    uni.pageScrollTo({ selector: '#material-editor', duration: 150 })
  })
}
function toggleAiIntake() {
  resourceIntakeOpen.value = false
  resourceProposal.value = undefined
  proposalReviewOpen.value = false
  aiIntakeOpen.value = !aiIntakeOpen.value
  intakeMessage.value = ''
}
function toggleResources() {
  aiIntakeOpen.value = false
  proposalReviewOpen.value = false
  resourceIntakeOpen.value = !resourceIntakeOpen.value
  resourceProposal.value = undefined
  intakeMessage.value = ''
}
function openProposal(proposal: MaterialProposal) {
  if (!materialProposalsEnabled || !canManage.value || busy.value || proposal.status !== 'pending')
    return
  const destination = proposal.kind === 'course-resource' ? '#proposal-resource-editor' : '#material-editor'
  const existing = proposal.kind === 'course-resource' ? resourceProposal.value : reviewingMaterial.value
  if (existing?.id === proposal.id && existing.revision === proposal.revision) {
    proposalReviewOpen.value = false
    void nextTick(() => uni.pageScrollTo({ selector: destination, duration: 150 }))
    return
  }
  return openIntakeEditor(() => {
    proposalReviewOpen.value = false
    aiIntakeOpen.value = false
    if (proposal.kind === 'course-resource') {
      resourceProposal.value = proposal
      resourceIntakeOpen.value = true
    }
    else {
      resourceIntakeOpen.value = false
      resourceProposal.value = undefined
      const saved = drafts.value.find(draft => draft.kind === proposal.kind && draft.proposal?.id === proposal.id && draft.proposal.revision === proposal.revision)
      if (saved) {
        restoreDraft(saved)
      }
      else {
        kind.value = proposal.kind
        fresh()
        prefillProposal(proposal)
      }
      reviewingMaterial.value = { id: proposal.id, revision: proposal.revision, note: proposal.note, placePhotoCount: proposal.placePhotoCount }
    }
    void nextTick(() => uni.pageScrollTo({ selector: destination, duration: 150 }))
  }, true)
}
async function generateAffairDraft() {
  if (!canManage.value || busy.value || intakePending.value || generatingDraft.value)
    return
  const stillMine = currentAdmin()
  const token = refreshToken
  const notice = affairNotice.value
  const valid = () => stillMine() && refreshToken === token && aiIntakeOpen.value && notice === affairNotice.value
  generatingDraft.value = true
  intakeMessage.value = ''
  try {
    const draft = await generatePublicationDraft('affair', notice, !!materialsRepository.workshop)
    if (valid())
      await importAiDraft(JSON.stringify(draft), valid)
  }
  catch (cause) {
    if (valid())
      intakeMessage.value = cause instanceof Error ? cause.message : '草稿生成失败，原通知已保留。'
  }
  finally {
    if (stillMine())
      generatingDraft.value = false
  }
}
function importAiDraft(input = aiIntakeText.value, valid = () => aiIntakeText.value === input) {
  if (!canManage.value || busy.value || intakePending.value)
    return
  intakeMessage.value = ''
  try {
    const { category: draftCategory, requirements, materials: materialsList, process, aliases, ...fields } = parseAffairIntakeDraft(input)
    return openIntakeEditor(() => {
      if (!valid())
        return
      const draft: ShopDraft = {
        id: newId(),
        kind: 'affair',
        category: draftCategory,
        form: {
          ...blankForm(),
          ...fields,
          requirements: requirements.join('\n'),
          materials: materialsList.join('\n'),
          process: process.join('\n'),
          aliases: aliases.join('\n'),
        },
        sections: [],
      }
      const saved = saveShopDraft(draftStorageKey(draft.kind), draft)
      readDrafts()
      restoreDraft(saved[0])
      aiIntakeText.value = ''
      affairNotice.value = ''
      aiIntakeOpen.value = false
      actionMessage.value = ''
      intakeMessage.value = '已存为本机草稿。发布前请核对来源、适用范围和截止日期。'
      uni.pageScrollTo({ selector: '#material-editor', duration: 150 })
    })
  }
  catch (cause) {
    intakeMessage.value = cause instanceof Error ? cause.message : '草稿无法读取，请检查内容后重试。'
  }
}
// Discard the previous user's editor as soon as a known identity loses access.
watch(() => [community.accountRevision, community.currentUser.id, canManage.value] as const, ([revision, user, allowed], [oldRevision, oldUser, oldAllowed]) => {
  if (!oldAllowed && revision === oldRevision)
    return
  if (revision !== oldRevision || user !== oldUser || !allowed) {
    adminSession++
    refreshToken++
    busy.value = false
    loading.value = false
    entries.value = []
    drafts.value = []
    fresh()
    actionMessage.value = ''
    draftError.value = ''
    aiIntakeOpen.value = false
    aiJsonOpen.value = false
    resourceIntakeOpen.value = false
    resourceProposal.value = undefined
    proposalReviewOpen.value = false
    affairNotice.value = ''
    generatingDraft.value = false
    aiIntakeText.value = ''
    intakeMessage.value = ''
    intakePending.value = false
    importResults.value = []
    error.value = materialsRepository.workshop ? '' : '账号状态已变化，请重新读取维护目录。'
  }
}, { flush: 'sync' })
async function refresh() {
  const token = ++refreshToken
  loading.value = true
  entries.value = []
  error.value = ''
  try {
    if (!materialsRepository.workshop)
      await community.initialize()
    if (token !== refreshToken)
      return
    if (canManage.value) {
      readDrafts()
      const latest = await allMaterialPages(cursor => materialsRepository.listManaged(cursor), () => token === refreshToken)
      if (token === refreshToken) {
        entries.value = latest
        if (requestedMaterialId) {
          const entry = latest.find(row => row.id === requestedMaterialId)
          if (!entry)
            throw new Error('维护目录中未找到这条纠错对应的资料，可返回纠错记录核对。')
          select(entry)
          requestedMaterialId = ''
        }
      }
    }
  }
  catch (cause) {
    if (token === refreshToken)
      error.value = cause instanceof Error ? cause.message : '维护目录读取失败'
  }
  finally {
    if (token === refreshToken)
      loading.value = false
  }
}
async function refreshPublishedEntries() {
  const isAdmin = currentAdmin()
  const token = refreshToken
  const isCurrent = () => isAdmin() && token === refreshToken
  materials.invalidate()
  try {
    const latest = await allMaterialPages(cursor => materialsRepository.listManaged(cursor), isCurrent)
    if (isCurrent())
      entries.value = latest
  }
  catch {
    if (isCurrent())
      actionMessage.value = '资料已发布，维护目录暂未刷新。'
  }
}
function enterWorkshopMaintenance() {
  setWorkshopActor('maintainer')
  void reviewBadge.refresh()
  return refresh()
}
onLoad((query) => {
  requestedMaterialId = typeof query?.id === 'string' ? query.id : ''
})
onShow(() => {
  void reviewBadge.refresh()
  void refresh()
  if (!reviewPhotos.value.length)
    void loadReviewPhotos()
})
onHide(() => {
  // #ifndef MP-WEIXIN
  album.close()
  // #endif
  refreshToken++
  loading.value = false
  clearReviewPhotos()
  // #ifdef MP-WEIXIN
  previewUrl.value = ''
  // #endif
})
function editorSnapshot() {
  return JSON.stringify({ kind: kind.value, category: category.value, id: selected.value?.id, revision: selected.value?.revision, proposal: reviewingMaterial.value, publishPlacePhotos: publishPlacePhotos.value, form, sections: sections.value })
}
function previewImage(key: ServiceImageKey) {
  // #ifdef MP-WEIXIN
  previewUrl.value = editorPhotoUrl(key)
  // #endif
  // #ifndef MP-WEIXIN
  album.open({ urls: [editorPhotoUrl(key)], current: editorPhotoUrl(key) })
  // #endif
}
function startImport() {
  if (busy.value || !canManage.value)
    return
  const stillMine = currentAdmin()
  uni.showModal({
    title: '录入已收集的七项校园资料？',
    content: '将作者整理的服务时间和公交图文发布到云端。目录中已经存在的条目（包括已撤下）会跳过，保留管理员当前修改，不会覆盖。',
    success: result => result.confirm && stillMine() && void confirmImport(),
  })
}
async function save() {
  if (busy.value || !canManage.value)
    return
  busy.value = true
  actionMessage.value = ''
  const stillMine = currentAdmin()
  const submittedEditor = editorSnapshot()
  const proposal = reviewingMaterial.value
  try {
    const dates = publicationDates()
    if (proposal) {
      const today = campusMaterialDay()
      if (!materialProposalsEnabled || selected.value || currentDraft.value?.materialId)
        throw new Error('这份推荐暂不可发布，请从待审核推荐重新打开。')
      if ((dates.effectiveFrom && dates.effectiveFrom > today) || (dates.effectiveThrough && dates.effectiveThrough < today))
        throw new Error('收录推荐时，资料需要立即生效。请核对生效日期。')
      if (reviewPhotoCount.value && publishPlacePhotos.value === undefined)
        throw new Error('请选择本次是否一同发布投稿照片。')
      if (publishPlacePhotos.value && reviewPhotos.value.length !== reviewPhotoCount.value)
        throw new Error('请先读取照片并核对。')
      const page = refreshToken
      const choice = await uni.showModal({
        title: '确认发布这份推荐？',
        content: publishPlacePhotos.value ? `资料与 ${reviewPhotoCount.value} 张照片将一同公开，投稿人会收到审核通过的回执。` : '公开资料后，投稿人会收到审核通过的回执。',
      })
      if (!choice.confirm || !stillMine() || page !== refreshToken || editorSnapshot() !== submittedEditor)
        return
    }
    const input = publicationInput(dates, {
      draft: currentDraft.value,
      proposal,
      hasPhotos: reviewPhotoCount.value > 0,
      publishPhotos: publishPlacePhotos.value,
      workshop: !!materialsRepository.workshop,
    })
    const { id, submittedDraft } = preparePublication(input)
    let saved: CampusMaterial
    try {
      const publish = () => materialsRepository.save(input, id)
      saved = materialProposalWorkshop && proposal
        ? await withWorkshopPublication({ ...proposal, kind: input.kind }, publish, material => materialAvailability(material) === 'published' ? { materialId: material.id } : {})
        : await publish()
    }
    catch (cause) {
      if (!stillMine() || !submittedDraft || input.materialId || (cause as { code?: string })?.code !== 'CONFLICT')
        throw cause
      // Read the same admin's accepted creation without submitting an older form.
      saved = await materialsRepository.getCreatedByRequestId(id)
      if (!stillMine())
        return
      if (proposal && !materialProposalWorkshop)
        reviewBadge.refreshAfterReview()
      keepEditsAfterPublication(saved, submittedDraft, 1)
      actionMessage.value = saved.state === 'withdrawn'
        ? '已找到原资料，但已被撤下。草稿已保留，请打开最新条目核对。'
        : saved.revision === 1 ? '上次新增已发布。本次修改已保留在草稿，核对后可更新原资料。' : '已找到原资料，其他维护操作已更新版本。草稿已保留，请打开最新条目核对。'
      await refresh()
      return
    }
    if (!stillMine())
      return
    if (proposal && !materialProposalWorkshop)
      reviewBadge.refreshAfterReview()
    clearRequest()
    materials.invalidate()
    const unchanged = editorSnapshot() === submittedEditor
    let cleanupIssue = ''
    if (unchanged && submittedDraft) {
      try {
        removeEditorDraft(submittedDraft)
      }
      catch {
        cleanupIssue = ' 本机草稿未移除，请核对后手动移除。'
      }
    }
    if (unchanged) {
      fresh()
    }
    else if (submittedDraft) {
      try {
        keepEditsAfterPublication(saved, submittedDraft, (input.expectedRevision ?? 0) + 1)
      }
      catch {
        cleanupIssue = ' 最新输入暂存在当前页面，本机草稿未更新。'
      }
    }
    if (materialProposalWorkshop && proposal && (input.kind === 'service' || input.kind === 'nearby')) {
      try {
        placePhotoWorkshop.remove(proposal.id)
      }
      catch {
        cleanupIssue += ' 本机样稿照片未能清理，将在到期后失效。'
      }
    }
    actionMessage.value = saved.state === 'withdrawn'
      ? '已找到保存记录，但资料当前已撤下。'
      : saved.effectiveFrom && saved.effectiveFrom > campusMaterialDay()
        ? `排期已保存，新版本将在 ${saved.effectiveFrom} 生效。`
        : `保存请求已处理，最新版本${materialStatus(saved) === '当期' ? '已生效' : '已过有效期'}。`
    if (!unchanged)
      actionMessage.value += ' 提交之后的输入已保留，未包含在这次保存中；请核对最新版本后再提交。'
    actionMessage.value += cleanupIssue
    await refresh()
  }
  catch (cause) {
    if (stillMine())
      actionMessage.value = `${cause instanceof Error ? cause.message : '保存失败'} 表单已保留；如提示版本冲突，请重新选择最新条目后核对。`
  }
  finally {
    if (stillMine())
      busy.value = false
  }
}
function withdraw(entry: CampusMaterial) {
  if (busy.value || !canManage.value)
    return
  const stillMine = currentAdmin()
  uni.showModal({
    title: '撤下这条资料？',
    content: `「${materialTitle(entry)}」将从目录和搜索移除，旧分享会显示已撤下。`,
    success: (result) => {
      if (result.confirm && stillMine() && !busy.value)
        void confirmWithdraw(entry)
    },
  })
}
async function confirmWithdraw(entry: CampusMaterial) {
  const stillMine = currentAdmin()
  busy.value = true
  actionMessage.value = ''
  try {
    const saved = await materialsRepository.withdraw(entry.id, entry.revision, requestId(`withdraw:${entry.id}:${entry.revision}`))
    if (!stillMine())
      return
    clearRequest()
    materials.invalidate()
    if (selected.value?.id === entry.id)
      fresh()
    actionMessage.value = saved.state === 'withdrawn'
      ? '资料已撤下。'
      : '撤下请求已处理，但这条资料当前已重新发布。请核对最新版本后再操作。'
    await refresh()
  }
  catch (cause) {
    if (stillMine())
      actionMessage.value = cause instanceof Error ? cause.message : '撤下失败，原状态尚未确认。'
  }
  finally {
    if (stillMine())
      busy.value = false
  }
}
function openFeedback() {
  uni.navigateTo({
    url: '/pages/materials/feedback?manage=1',
  })
}
</script>

<template>
  <view class="maintenance-page">
    <CampusHeader title="维护校园资料" description="核对真实来源后发布，沿用同一条资料更新或撤下。" />
    <view v-if="materialsRepository.workshop && !canManage" class="section">
      <button class="ny-button" @click="enterWorkshopMaintenance">
        以演示维护者身份进入
      </button>
    </view>
    <CampusState v-if="loading" title="正在读取维护权限与目录" tone="loading" />
    <CampusState v-else-if="error" title="维护目录读取失败" :description="error" tone="error">
      <button class="ny-button" @click="refresh">
        重试
      </button>
    </CampusState>
    <CampusState v-else-if="!canManage && !materialsRepository.workshop" title="仅云端资料维护者可操作" description="需要服务器授予管理员权限。本地模式没有共享维护能力。" />
    <template v-else-if="canManage">
      <view v-if="materialsRepository.workshop" class="section workshop-notice">
        本机资料演示。这里的发布、修改和撤下只在本设备生效。
      </view>
      <view class="section">
        <view class="heading">
          <text>快捷收录</text>
          <button class="ny-link" :disabled="busy" @click="openFeedback">
            处理私密资料纠错
          </button>
        </view>
        <view class="intake-actions" :class="{ 'intake-actions--review': materialProposalsEnabled }">
          <button class="ny-button" :disabled="busy || intakePending" @click="startCompetition">
            录入比赛或活动
          </button>
          <button class="intake-secondary" hover-class="ny-pressed" :aria-expanded="aiIntakeOpen" :disabled="busy || intakePending" @click="toggleAiIntake">
            粘贴通知起草
          </button>
          <button class="intake-secondary" hover-class="ny-pressed" :aria-expanded="resourceIntakeOpen" :disabled="busy || intakePending" @click="toggleResources">
            录入学习资源
          </button>
          <button v-if="materialProposalsEnabled" class="intake-secondary review-entry" hover-class="ny-pressed" :aria-label="reviewBadge.hasPending ? '待审核推荐，有待处理的推荐' : '待审核推荐'" :aria-expanded="proposalReviewOpen" :disabled="busy || intakePending" @click="proposalReviewOpen = !proposalReviewOpen">
            <text>待审核推荐</text>
            <view v-if="reviewBadge.hasPending" class="proposal-review-dot" aria-hidden="true" />
          </button>
        </view>
        <ProposalReview v-if="proposalReviewOpen" :is-current="currentAdmin()" :disabled="busy || intakePending" @open="openProposal" @published="refreshPublishedEntries" />
        <view v-if="aiIntakeOpen" class="intake-panel" :class="{ 'ny-enter': !reducedMotion }">
          <text class="helper">{{ materialsRepository.workshop ? '本机演示会从带字段名的通知提取草稿。' : '粘贴可公开的原通知。起草后请核对来源、报名条件和截止时间。' }}</text>
          <textarea v-model="affairNotice" :disabled="generatingDraft || intakePending" :maxlength="6000" aria-label="原通知" placeholder="粘贴比赛或办事通知原文" />
          <button v-if="materialsRepository.workshop && !affairNotice.trim()" class="ny-link" @click="affairNotice = workshopNotice">
            填入黑客松演示通知
          </button>
          <button class="ny-button" :disabled="busy || intakePending || generatingDraft || !affairNotice.trim()" @click="generateAffairDraft">
            {{ generatingDraft ? '正在生成草稿…' : '生成草稿' }}
          </button>
          <button class="ny-link" :aria-expanded="aiJsonOpen" @click="aiJsonOpen = !aiJsonOpen">
            导入已有 AI 草稿
          </button>
          <template v-if="aiJsonOpen">
            <button class="ny-link" :disabled="busy || intakePending" @click="copyIntakePrompt(affairIntakePrompt, currentAdmin())">
              复制 AI 指令
            </button>
            <textarea v-model="aiIntakeText" :disabled="generatingDraft || busy || intakePending" :maxlength="-1" aria-label="AI 草稿 JSON" placeholder="粘贴 AI 返回的 JSON" />
            <button class="intake-secondary" :disabled="busy || intakePending || generatingDraft || !aiIntakeText.trim()" @click="importAiDraft()">
              导入为本机草稿
            </button>
          </template>
        </view>
        <text v-if="intakeMessage && aiIntakeOpen" class="notice" role="status">{{ intakeMessage }}</text>
        <ResourceIntake v-if="resourceIntakeOpen" id="proposal-resource-editor" :key="resourceProposal ? `${resourceProposal.id}:${resourceProposal.revision}` : 'manual'" :proposal="resourceProposal" :scope="draftStorageKey('service')" :is-current="currentAdmin()" />
      </view>
      <view id="material-editor" class="section">
        <view class="heading">
          <text>{{ reviewingMaterial ? `审核推荐 · ${materialProposalKinds[kind]}` : selected ? '修改原资料' : '新增资料' }}</text><button class="ny-link" :disabled="busy" @click="fresh">
            新建空表单
          </button>
        </view>
        <text v-if="reviewingMaterial?.note" class="helper">投稿备注（仅审核可见）：{{ reviewingMaterial.note }}</text>
        <view v-if="!selected && !draftId && !reviewingMaterial" class="type-row">
          <button :class="{ active: kind === 'service' }" :disabled="busy" @click="startKind('service')">
            校园服务
          </button><button :class="{ active: kind === 'affair' }" :disabled="busy" @click="startKind('affair')">
            学生事务
          </button><button :class="{ active: kind === 'nearby' }" :disabled="busy" @click="startKind('nearby')">
            江粤周边
          </button>
        </view>
        <text class="label">{{ kind === 'affair' ? '事务标题' : kind === 'nearby' ? '校外店名或地点名称' : '校内店名或服务名称' }} *</text><input v-model="form.title" :disabled="busy" :maxlength="100" placeholder="填写真实名称">
        <text class="label">所属分类</text><picker :disabled="busy" :value="categories.findIndex(item => item.value === category)" :range="categories" range-key="label" @change="chooseCategory">
          <view class="picker">
            {{ categories.find(item => item.value === category)?.label }} · 点击选择
          </view>
        </picker>
        <template v-if="kind === 'affair'">
          <text v-if="intakeMessage && !aiIntakeOpen" class="notice" role="status">{{ intakeMessage }}</text>
          <text class="label">发布单位</text><input v-model="form.publisher" :disabled="busy" :maxlength="100" placeholder="填写原通知的发布单位">
          <text class="label">可核对的来源 *</text><textarea v-model="form.source" :disabled="busy" :maxlength="500" placeholder="例如主办方公告、学校通知" auto-height />
          <text class="label">原通知链接（选填）</text><input v-model="form.sourceUrl" :disabled="busy" :maxlength="500" placeholder="https://">
          <text class="label">{{ category === 'competition' ? '报名截止' : '截止日期' }}</text><input v-model="form.deadline" :disabled="busy" :maxlength="40" placeholder="YYYY-MM-DD，可留空">
        </template>
        <template v-if="kind !== 'affair'">
          <text class="label">对外显示的类别（选填）</text>
          <input v-model="form.categoryLabel" :disabled="busy" :maxlength="32" placeholder="例如咖啡店、打印店、手机维修">
          <text class="helper">仅填名称即可存为本机草稿，稍后回来继续补资料。</text>
          <button class="group-toggle" :aria-expanded="group.details" @click="group.details = !group.details">
            基本资料<text>{{ group.details ? '收起' : '展开' }}</text>
          </button>
        </template>
        <template v-if="kind === 'affair' || group.details">
          <text class="label">简介{{ kind === 'affair' ? ' *' : '' }}</text><textarea v-model="form.summary" :disabled="busy" :maxlength="600" auto-height />
          <text class="label">适用范围{{ kind === 'affair' ? ' *' : '' }}</text><textarea v-model="form.applicableTo" :disabled="busy" :maxlength="300" auto-height />
          <template v-if="kind !== 'affair' || group.details">
            <text class="label">地点</text><input v-model="form.location" :disabled="busy" :maxlength="300" placeholder="例如三号门旁">
          </template>
          <template v-if="kind !== 'nearby'">
            <text class="label">{{ kind === 'service' ? '联系电话' : '受理与联系渠道' }}</text><input v-model="form.contact" :disabled="busy" :maxlength="kind === 'service' ? 40 : 300">
          </template>
          <template v-else>
            <label v-if="materialsRepository.workshop" class="check">
              <switch :checked="form.reviewPilot === 'local-demo'" :disabled="busy" @change="form.reviewPilot = $event.detail.value ? 'local-demo' : ''" /> 开启本机店铺点评试点
            </label>
            <text class="label">适合谁</text><textarea v-model="form.suitableFor" :disabled="busy" :maxlength="500" auto-height />
            <text class="label">推荐理由</text><textarea v-model="form.reason" :disabled="busy" :maxlength="1000" auto-height />
          </template>
          <template v-if="kind !== 'affair' || group.details">
            <text class="label">搜索别名</text><textarea v-model="form.aliases" :disabled="busy" :maxlength="1000" placeholder="每行一个" auto-height />
            <text class="label">补充说明</text><textarea v-model="form.notes" :disabled="busy" :maxlength="2000" auto-height />
          </template>
        </template>
        <template v-if="kind === 'service'">
          <button class="group-toggle" :aria-expanded="group.hours" @click="group.hours = !group.hours">
            营业时间<text>{{ group.hours ? '收起' : '展开' }}</text>
          </button>
          <template v-if="group.hours">
            <text class="label">营业时间说明</text><textarea v-model="form.openingText" :disabled="busy" :maxlength="1000" placeholder="例如周末下午营业，节假日看店铺通知" auto-height />
            <text class="label">精确每周时段（选填）</text><textarea v-model="form.opening" :disabled="busy" :maxlength="2000" placeholder="1,2,3,4,5 08:00-12:00,14:00-17:00" auto-height />
            <text class="helper">两种方式任选一种。精确时段可计算营业状态，每行一条，1 为周一，7 为周日。</text>
          </template>
        </template>
        <template v-if="kind === 'nearby'">
          <button class="group-toggle" :aria-expanded="group.route" @click="group.route = !group.route">
            路线与预算<text>{{ group.route ? '收起' : '展开' }}</text>
          </button>
          <template v-if="group.route">
            <text class="label">出发位置</text><input v-model="form.departurePoint" :disabled="busy" :maxlength="300" placeholder="例如学校三号门">
            <text class="label">去程与返程</text><textarea v-model="form.outbound" :disabled="busy" :maxlength="1000" placeholder="怎么去" auto-height /><textarea v-model="form.returnTrip" :disabled="busy" :maxlength="1000" placeholder="怎么回来" auto-height />
            <text class="label">耗时、预算与限制</text><input v-model="form.travelTime" :disabled="busy" :maxlength="300" placeholder="例如步行约十分钟"><textarea v-model="form.budget" :disabled="busy" :maxlength="500" placeholder="参考花费" auto-height /><textarea v-model="form.limitations" :disabled="busy" :maxlength="1000" placeholder="预约、天气等限制" auto-height />
            <view class="check">
              <switch :disabled="busy" :checked="form.locationVerified" @change="form.locationVerified = $event.detail.value" /><text>已核对基本资料中的地址</text>
            </view>
            <text class="label">地图导航坐标（选填）</text><input v-model="form.latitude" :disabled="busy" placeholder="GCJ-02 纬度"><input v-model="form.longitude" :disabled="busy" placeholder="GCJ-02 经度">
          </template>
        </template>
        <template v-if="kind !== 'affair'">
          <button class="group-toggle" :aria-expanded="group.notes" @click="group.notes = !group.notes">
            自定义内容（{{ sections.length }}）<text>{{ group.notes ? '收起' : '展开' }}</text>
          </button>
          <template v-if="group.notes">
            <view class="heading section-heading">
              <text>自定义段落</text>
              <button class="ny-link" :disabled="busy || sections.length >= 8" @click="addSection">
                增加一段
              </button>
            </view>
            <text class="helper">可添加最多八段，例如价目表、预约办法或返程说明。</text>
            <view v-for="(section, index) in sections" :key="index" class="text-section">
              <view class="heading">
                <text>第 {{ index + 1 }} 段</text>
                <button class="ny-link" :disabled="busy || index === 0" @click="moveSection(index, -1)">
                  上移
                </button>
                <button class="ny-link" :disabled="busy || index === sections.length - 1" @click="moveSection(index, 1)">
                  下移
                </button>
                <button class="ny-link" :disabled="busy" @click="sections.splice(index, 1)">
                  移除本段
                </button>
              </view>
              <text class="label">段落标题</text><input v-model="section.title" :disabled="busy" :maxlength="100" placeholder="例如去昌大昌超市">
              <text class="label">段落文字</text><textarea v-model="section.text" :disabled="busy" :maxlength="2000" placeholder="直接填写学生需要的说明" auto-height />
              <template v-if="kind === 'service'">
                <text class="label">选用已接入的照片（可不选）</text>
                <view class="image-options">
                  <button v-for="option in imageOptions" :key="option.value" class="image-option" :class="{ active: section.images?.includes(option.value) }" :disabled="busy" @click="toggleImage(section, option.value)">
                    {{ section.images?.includes(option.value) ? '已选 · ' : '' }}{{ option.label }}
                  </button>
                </view>
                <view v-for="key in section.images" :key="key" class="selected-photo">
                  <image :src="editorPhotoUrl(key)" mode="widthFix" @click="previewImage(key)" />
                  <text>{{ SERVICE_IMAGES[key].caption }} · 点击放大</text>
                </view>
              </template>
            </view>
          </template>
          <button class="group-toggle" :aria-expanded="group.publish" @click="group.publish = !group.publish">
            发布所需资料<text>{{ group.publish ? '收起' : '展开' }}</text>
          </button>
        </template>
        <template v-if="kind === 'affair' || group.publish">
          <template v-if="kind !== 'affair'">
            <text class="label">可核对的来源 *</text><textarea v-model="form.source" :disabled="busy" :maxlength="500" placeholder="例如店内告示、店主提供、实际到访" auto-height />
          </template>
          <template v-if="kind === 'service'">
            <text class="label">资料精度</text>
            <view class="type-row">
              <button :class="{ active: form.dataStatus === 'collected' }" :disabled="busy" @click="form.dataStatus = 'collected'">
                作者整理
              </button>
              <button :class="{ active: form.dataStatus === 'verified' }" :disabled="busy" @click="form.dataStatus = 'verified'">
                已实际核实
              </button>
            </view>
            <text class="label">整理日期{{ form.dataStatus === 'collected' ? ' *' : '' }}</text>
            <picker mode="date" :disabled="busy" :value="form.collectedAt" @change="form.collectedAt = String($event.detail.value)">
              <view class="picker">
                {{ form.collectedAt || '选择资料整理日期' }}
              </view>
            </picker>
            <button v-if="form.collectedAt && form.dataStatus === 'verified'" class="ny-link" :disabled="busy" @click="form.collectedAt = ''">
              清除整理日期
            </button>
          </template>
          <template v-if="kind === 'nearby'">
            <text class="label">资料依据</text><picker :disabled="busy" :value="evidenceOptions.findIndex(item => item.value === form.evidence)" :range="evidenceOptions" range-key="label" @change="chooseEvidence">
              <view class="picker">
                {{ NEARBY_EVIDENCE[form.evidence] }} · 点击选择
              </view>
            </picker>
            <text class="label">来源链接（选填）</text><input v-model="form.sourceUrl" :disabled="busy" :maxlength="500" placeholder="https://">
          </template>
          <text class="label">实际核实日期{{ kind !== 'service' || form.dataStatus === 'verified' ? ' *' : '（选填）' }}</text>
          <picker mode="date" :disabled="busy" :value="form.verifiedAt" @change="form.verifiedAt = String($event.detail.value)">
            <view class="picker">
              {{ form.verifiedAt || '选择实际核实日期' }}
            </view>
          </picker>
          <button v-if="form.verifiedAt && kind === 'service' && form.dataStatus === 'collected'" class="ny-link" :disabled="busy" @click="form.verifiedAt = ''">
            清除核实日期
          </button>
          <template v-if="kind !== 'affair' || group.details">
            <text class="label">公开生效日期（选填）</text>
            <input v-model.trim="form.effectiveFrom" :disabled="busy" :maxlength="10" placeholder="YYYY-MM-DD，留空即刻生效">
            <text class="label">公开有效至（含当天，选填）</text>
            <input v-model.trim="form.effectiveThrough" :disabled="busy" :maxlength="10" placeholder="YYYY-MM-DD，留空不设失效日">
          </template>
        </template>
        <template v-if="kind === 'affair'">
          <button class="group-toggle" :aria-expanded="group.details" @click="group.details = !group.details">
            条件、步骤与其他信息<text>{{ group.details ? '收起' : '展开' }}</text>
          </button>
        </template>
        <template v-if="kind === 'affair' && group.details">
          <text class="label">开始日期</text><input v-model="form.startAt" :disabled="busy" :maxlength="40" placeholder="YYYY-MM-DD，可留空">
          <view class="check">
            <switch :disabled="busy" :checked="form.longTerm" @change="form.longTerm = $event.detail.value" /><text>确认长期办理（不要同时填写起止日期）</text>
          </view>
          <text class="label">时间说明</text><textarea v-model="form.periodText" :disabled="busy" :maxlength="300" auto-height />
          <text class="label">条件 / 材料 / 步骤（每行一项）</text><textarea v-model="form.requirements" :disabled="busy" :maxlength="7500" placeholder="申请条件" auto-height /><textarea v-model="form.materials" :disabled="busy" :maxlength="7500" placeholder="准备材料" auto-height /><textarea v-model="form.process" :disabled="busy" :maxlength="7500" placeholder="办理步骤" auto-height />
          <text class="label">奖励与金额</text><textarea v-model="form.benefit" :disabled="busy" :maxlength="500" placeholder="奖励说明，可留空" auto-height /><input v-model="form.amount" :disabled="busy" :maxlength="100" placeholder="金额，可留空">
          <text class="label">通知原文（选填）</text><textarea v-model="form.originalText" :disabled="busy" :maxlength="4000" placeholder="仅录入获准公开、已与来源核对的原文" auto-height />
          <text class="label">学年、学期与版本</text><input v-model="form.academicYear" :disabled="busy" :maxlength="40" placeholder="学年，可留空"><input v-model="form.term" :disabled="busy" :maxlength="40" placeholder="学期，可留空"><input v-model="form.versionLabel" :disabled="busy" :maxlength="80" placeholder="版本说明，可留空">
        </template>
        <view v-if="reviewPhotoCount" class="review-photo-options">
          <text class="label">投稿照片（{{ reviewPhotoCount }} 张）</text>
          <MaterialPlacePhotoGallery v-if="reviewPhotos.length" :photos="reviewPhotos" :authorize-preview="recheckReviewPhotos" preview-label="查看投稿照片" />
          <text v-if="reviewPhotoLoading" class="helper ny-await" role="status">正在读取投稿照片…</text>
          <template v-if="reviewPhotoError">
            <text class="notice" role="alert">{{ reviewPhotoError }}</text>
            <button class="ny-link" :disabled="busy" @click="loadReviewPhotos">
              重新读取照片
            </button>
          </template>
          <view class="review-photo-choices">
            <button class="ny-button-secondary" :class="{ 'photo-choice-selected': publishPlacePhotos === true }" :aria-pressed="publishPlacePhotos === true" :disabled="busy || reviewPhotos.length !== reviewPhotoCount" @click="publishPlacePhotos = true">
              同时发布照片
            </button>
            <button class="ny-button-secondary" :class="{ 'photo-choice-selected': publishPlacePhotos === false }" :aria-pressed="publishPlacePhotos === false" :disabled="busy" @click="publishPlacePhotos = false">
              仅发布文字
            </button>
          </view>
        </view>
        <text v-if="actionMessage" class="notice" role="status">{{ actionMessage }}</text>
        <view class="editor-actions">
          <button class="ny-button-secondary" :disabled="busy || intakePending" @click="keepDraft">
            存为本机草稿
          </button>
          <button class="ny-button" :disabled="busy" @click="save">
            {{ busy ? '提交中…' : scheduling ? '保存发布排期' : selected?.state === 'withdrawn' ? '核对后重新发布原资料' : '保存并发布' }}
          </button>
        </view>
        <button v-if="selected?.state === 'published'" class="ny-link" :disabled="busy" @click="withdraw(selected)">
          撤下这条资料
        </button>
      </view>
      <view v-if="drafts.length || draftError" class="section">
        <text class="heading">我的本机草稿</text>
        <text v-if="draftError" class="notice" role="alert">{{ draftError }}</text><button v-if="draftError" class="ny-link" @click="readDrafts">
          重新读取
        </button>
        <view v-for="draft in drafts" :key="`${draft.kind}:${draft.id}`" class="entry">
          <button class="entry-title" :disabled="busy" @click="showDraft(draft)">
            {{ draft.form.title }} · {{ draft.kind === 'service' ? '校园服务' : draft.kind === 'affair' ? '学生事务' : '江粤周边' }}
          </button>
          <button class="ny-link" :disabled="busy" @click="discardDraft(draft)">
            移除
          </button>
        </view>
      </view>
      <view class="section">
        <button class="group-toggle" :aria-expanded="directoryOpen" @click="directoryOpen = !directoryOpen">
          维护记录（{{ entries.length }}）<text>{{ directoryOpen ? '收起' : '展开' }}</text>
        </button>
        <template v-if="directoryOpen">
          <view v-if="!materialsRepository.workshop" class="initial-import">
            <text class="import-title">首批校园资料</text>
            <text class="helper">七项作者采集资料只在你确认后录入云端。已存在条目（包括已撤下）保留原版本；不会在启动时自动发布。</text>
            <button class="ny-button" :disabled="busy" @click="startImport">
              手动录入首批七项资料
            </button>
            <view v-for="result in importResults" :key="result.initialKey" class="import-result" :class="{ failed: result.status === 'failed' }">
              <text>{{ result.title }}：{{ result.message }}</text>
            </view>
          </view>
          <text v-if="actionMessage" class="notice" role="status">{{ actionMessage }}</text>
          <view v-for="entry in entries" :key="entry.id" class="entry">
            <button class="entry-title" :disabled="busy" @click="showEntry(entry)">
              {{ materialTitle(entry) }} · {{ materialStatus(entry) }} · 版本 {{ entry.revision }}
            </button>
            <button v-if="entry.state === 'published'" class="ny-link" :disabled="busy" @click="withdraw(entry)">
              撤下
            </button>
          </view>
          <text v-if="!entries.length" class="helper">没有维护资料。可以录入首批已采集资料，或填写来源、适用范围与实际安排后新增。</text>
        </template>
      </view>
    </template>
    <!-- #ifdef MP-WEIXIN -->
    <ServicePhotoViewer v-model:active-url="previewUrl" :urls="[previewUrl]" />
    <!-- #endif -->
  </view>
</template>

<style scoped>
.maintenance-page { min-height: 100vh; padding-bottom: calc(28px + env(safe-area-inset-bottom)); background: var(--ny-paper); color: var(--ny-ink); }
.section { margin: 20rpx 0; padding: 28rpx 16px; background: var(--ny-surface); }
.section.workshop-notice { padding: 20rpx 16px; color: var(--ny-ink-secondary); font-size: 13px; line-height: 1.6; }
.heading, .entry, .type-row, .check { display: flex; align-items: center; gap: 20rpx; }
.heading { justify-content: space-between; font-size: 30rpx; font-weight: 600; line-height: 1.4; }
.section .ny-link { flex-shrink: 0; max-width: 100%; min-height: 44px; margin: 0; padding: 8rpx 0; background: transparent; text-align: left; line-height: 1.45; }
.heading > .ny-link { margin-left: auto; text-align: right; }
.intake-actions { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16rpx; margin-top: 20rpx; }
.intake-actions:not(.intake-actions--review) > button:last-child { grid-column: 1 / -1; }
.intake-actions > button, .intake-panel button.intake-secondary, .editor-actions > button { box-sizing: border-box; display: flex; align-items: center; justify-content: center; width: 100%; min-width: 0; min-height: 44px; margin: 0; padding: 14rpx 12rpx; border-radius: 16rpx; font-size: 14px; font-weight: 600; text-align: center; line-height: 1.45; white-space: normal; }
.intake-secondary { background: var(--ny-surface-tint); color: var(--ny-purple); }
.review-entry { gap: 10rpx; }
.proposal-review-dot { flex: none; width: 14rpx; height: 14rpx; border-radius: 50%; background: var(--ny-danger); }
.intake-secondary[disabled] { background: var(--ny-paper); color: var(--ny-ink-secondary); opacity: 0.6; }
.intake-panel { display: flex; flex-direction: column; align-items: stretch; gap: 10rpx; margin-top: 24rpx; padding: 20rpx; border: 1rpx solid var(--ny-line); border-radius: 12rpx; }
.intake-panel .helper { padding: 0 0 6rpx; }
.intake-panel .ny-link { align-self: flex-start; justify-content: flex-start; }
.intake-panel .ny-button { width: 100%; }
.intake-panel textarea { min-height: 200rpx; margin: 0; }
.entry { padding: 20rpx 0; border-bottom: 1rpx solid var(--ny-line); }
.entry-title { flex: 1; min-width: 0; overflow-wrap: anywhere; margin: 0; padding: 12rpx 0; background: transparent; color: var(--ny-ink); text-align: left; font-size: 14px; line-height: 1.7; }
.label { display: block; margin: 24rpx 0 10rpx; font-size: 14px; font-weight: 600; line-height: 1.45; }
input, textarea, .picker { background: var(--ny-paper); color: var(--ny-ink); box-sizing: border-box; display: block; width: 100%; min-height: 44px; margin-bottom: 12rpx; padding: 16rpx 20rpx; border: 1rpx solid var(--ny-line); border-radius: 12rpx; font-size: 14px; line-height: 1.5; }
.picker { display: flex; align-items: center; }
textarea { min-height: 140rpx; }
.helper, .notice { display: block; padding: 16rpx 0; color: var(--ny-ink-secondary); font-size: 13px; line-height: 1.8; }
.notice { color: var(--ny-purple); }
.type-row { margin-top: 20rpx; }
.type-row button { display: flex; align-items: center; justify-content: center; flex: 1; min-width: 0; min-height: 44px; margin: 0; padding: 10rpx 12rpx; background: var(--ny-paper); color: var(--ny-ink-secondary); font-size: 14px; line-height: 1.45; }
.type-row .active { color: var(--ny-purple); background: var(--ny-surface-tint); }
.check { font-size: 13px; line-height: 1.7; }
.initial-import { padding: 20rpx 0; border-bottom: 1rpx solid var(--ny-line); }
.import-title { font-size: 28rpx; font-weight: 600; }
.import-result { padding: 12rpx 0; color: var(--ny-ink-secondary); font-size: 13px; line-height: 1.7; }
.import-result.failed { color: var(--ny-purple); }
.section-heading { margin-top: 32rpx; }
.text-section { margin-top: 24rpx; padding-top: 24rpx; border-top: 1rpx solid var(--ny-line); }
.image-options { display: flex; flex-wrap: wrap; gap: 12rpx; }
.image-option { margin: 0; padding: 12rpx 18rpx; border: 1rpx solid var(--ny-line); background: var(--ny-paper); color: var(--ny-ink-secondary); font-size: 13px; line-height: 1.7; }
.image-option.active { border-color: var(--ny-purple); color: var(--ny-purple); background: var(--ny-surface-tint); }
.selected-photo { margin-top: 20rpx; }
.selected-photo image { display: block; width: 100%; }
.selected-photo text { display: block; margin-top: 12rpx; color: var(--ny-ink-secondary); font-size: 13px; line-height: 1.7; }
.group-toggle { display: flex; align-items: center; justify-content: space-between; width: 100%; margin: 8rpx 0 0; padding: 18rpx 0; min-height: 44px; border-top: 1rpx solid var(--ny-line); border-radius: 0; color: var(--ny-ink); background: transparent; text-align: left; font-size: 28rpx; font-weight: 600; line-height: 1.45; }
.group-toggle text { color: var(--ny-purple); font-size: 13px; font-weight: 400; }
.editor-actions { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16rpx; margin: 24rpx 0 0; }
.review-photo-options { display: grid; gap: 12rpx; margin-top: 24rpx; }
.review-photo-choices { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16rpx; }
.review-photo-choices > button { min-height: 44px; margin: 0; }
.review-photo-choices > .photo-choice-selected { box-shadow: inset 0 0 0 2rpx var(--ny-purple); }
button::after { border: 0; }
</style>
