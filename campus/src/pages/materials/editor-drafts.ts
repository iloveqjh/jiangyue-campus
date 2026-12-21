import type { Ref } from 'vue'
import type { CampusMaterial, MaterialInput, MaterialKind } from '../../types/materials'
import type { useMaterialEditor } from './material-editor'
import type { ShopDraft } from './shop-drafts'
import { ref } from 'vue'
import { materialProposalsEnabled } from '../../repositories/materials/proposal-entry'
import { listShopDrafts, removeShopDraft, saveShopDraft } from './shop-drafts'

export const newId = () => `materials_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`

interface DraftContext {
  busy: Ref<boolean>
  canManage: Ref<boolean>
  entries: Ref<CampusMaterial[]>
  actionMessage: Ref<string>
  currentAdmin: () => () => boolean
  draftStorageKey: (kind: MaterialKind, linked?: boolean) => string
}

export function useEditorDrafts(editor: ReturnType<typeof useMaterialEditor>, context: DraftContext) {
  const { busy, canManage, entries, actionMessage, currentAdmin, draftStorageKey } = context
  const { selected, kind, category, sections, form, resetFields } = editor
  const reviewingMaterial = ref<ShopDraft['proposal']>()
  const intakeMessage = ref('')
  const drafts = ref<ShopDraft[]>([])
  const draftId = ref('')
  const currentDraft = ref<ShopDraft>()
  const draftError = ref('')
  let pendingKey = ''
  let pendingId = ''

  function requestId(key: string) {
    if (key !== pendingKey) {
      pendingKey = key
      pendingId = newId()
    }
    return pendingId
  }

  function clearRequest() {
    pendingKey = ''
    pendingId = ''
  }

  function fresh() {
    intakeMessage.value = ''
    reviewingMaterial.value = undefined
    draftId.value = ''
    currentDraft.value = undefined
    clearRequest()
    resetFields()
  }

  function readDrafts() {
    draftError.value = ''
    const saved: ShopDraft[] = []
    const sources = [['affair', false], ['service', false]] as [MaterialKind, boolean][]
    if (materialProposalsEnabled)
      sources.push(['affair', true], ['service', true], ['nearby', true])
    for (const [kind, linked] of sources) {
      try {
        saved.push(...listShopDrafts(draftStorageKey(kind, linked)))
      }
      catch (cause) {
        draftError.value ||= cause instanceof Error ? cause.message : '无法读取本机草稿。'
      }
    }
    drafts.value = saved
  }

  function storeEditor(id: string, publishRequest?: ShopDraft['publishRequest']) {
    const draft: ShopDraft = {
      id,
      kind: kind.value,
      category: category.value,
      form: { ...form },
      sections: sections.value.map(section => ({ ...section, images: section.images ? [...section.images] : undefined })),
      materialId: selected.value?.id || currentDraft.value?.materialId,
      expectedRevision: currentDraft.value?.expectedRevision ?? selected.value?.revision,
      publishRequest,
      localRevision: currentDraft.value?.localRevision,
      ...(reviewingMaterial.value && { proposal: reviewingMaterial.value }),
    }
    const saved = saveShopDraft(draftStorageKey(draft.kind, !!draft.proposal), draft)
    draftId.value = id
    currentDraft.value = saved[0]
    readDrafts()
  }

  function removeEditorDraft(draft: ShopDraft) {
    removeShopDraft(draftStorageKey(draft.kind, !!draft.proposal), draft.id, draft.localRevision)
    readDrafts()
  }

  function keepEditsAfterPublication(saved: CampusMaterial, submittedDraft: ShopDraft, revision: number) {
    reviewingMaterial.value = undefined
    selected.value = saved
    if (submittedDraft.proposal) {
      currentDraft.value = undefined
      storeEditor(newId())
      removeEditorDraft(submittedDraft)
    }
    else {
      currentDraft.value = { ...submittedDraft, materialId: saved.id, expectedRevision: revision }
      storeEditor(submittedDraft.id)
    }
  }

  function keepDraft() {
    if (busy.value || !canManage.value)
      return
    try {
      if (!form.title.trim())
        throw new Error('先填写名称。')
      storeEditor(draftId.value || newId(), currentDraft.value?.publishRequest)
      actionMessage.value = '已存本机草稿，公开版本保持原样。'
    }
    catch (cause) {
      actionMessage.value = cause instanceof Error ? cause.message : '本机草稿保存失败，表单已保留。'
    }
  }

  function restoreDraft(draft: ShopDraft) {
    if (busy.value || !canManage.value)
      return
    const entry = draft.materialId ? entries.value.find(item => item.id === draft.materialId) : undefined
    fresh()
    selected.value = entry
    draftId.value = draft.id
    currentDraft.value = draft
    kind.value = draft.kind
    category.value = draft.category
    reviewingMaterial.value = draft.proposal
    Object.assign(form, draft.form)
    sections.value = draft.sections.map(section => ({ ...section, images: section.images ? [...section.images] : undefined }))
    actionMessage.value = draft.materialId && entry?.revision !== draft.expectedRevision
      ? '原资料的版本已变化。可查看这份草稿，发布前请打开最新条目核对。'
      : '已打开本机草稿。'
  }

  function showDraft(draft: ShopDraft) {
    restoreDraft(draft)
    uni.pageScrollTo({ scrollTop: 0, duration: 150 })
  }

  function discardDraft(draft: ShopDraft) {
    if (!canManage.value || busy.value)
      return
    const stillMine = currentAdmin()
    uni.showModal({
      title: '移除本机草稿？',
      content: draft.form.title,
      success: (result) => {
        if (!result.confirm || !stillMine() || busy.value)
          return
        try {
          removeEditorDraft(draft)
          if (currentDraft.value?.kind === draft.kind && draftId.value === draft.id)
            fresh()
          actionMessage.value = '已移除本机草稿。'
        }
        catch (cause) {
          actionMessage.value = cause instanceof Error ? cause.message : '草稿移除失败。'
        }
      },
    })
  }

  // A retried creation reuses the original id until its outcome is known.
  // An edit can only replay the exact request if the original revision changed.
  function preparePublication(input: MaterialInput) {
    const staleDraft = currentDraft.value?.materialId && selected.value?.revision !== currentDraft.value.expectedRevision
    const json = JSON.stringify(input)
    const previous = currentDraft.value?.publishRequest
    if (staleDraft && previous?.input !== json)
      throw new Error('原条目已更新或移除，请打开维护目录中的最新资料核对。')
    const id = previous && (!input.materialId || previous.input === json) ? previous.id : requestId(json)
    if (draftId.value || !input.materialId)
      storeEditor(draftId.value || newId(), { id, input: json })
    const submittedDraft = currentDraft.value
    return { id, submittedDraft }
  }

  return {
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
  }
}
