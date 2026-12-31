<script setup lang="ts">
import type { ShopMaterialRef, ShopStore, ShopStoreState } from '../../repositories/shops'
import type { CampusMaterial } from '../../types/materials'
import { computed, onMounted, onUnmounted, ref } from 'vue'
import previewStores from '../../data/shop-preview-stores.json'
import { materialsRepository } from '../../repositories/materials'
import { allMaterialPages } from '../../repositories/materials/load-all'
import { shopMutationRequest, shopPreviewActorEvent, shopPreviewEnabled, shopRepository } from '../../repositories/shops'

type StoreScope = ShopStore['scope']
type ShopMaterial = Extract<CampusMaterial, { kind: 'service' | 'nearby' }>
type ManagedStore = ShopStore & { state: ShopStoreState, revision: number }

const stateLabel: Record<ShopStoreState, string> = { draft: '草稿', published: '已发布', paused: '暂停点评', withdrawn: '已撤下' }
const previewBindings = shopPreviewEnabled ? previewStores.flatMap(row => row.materialRefs) : []
const stores = ref<ManagedStore[]>([])
const materials = ref<ShopMaterial[]>([])
const editor = ref(false)
const editing = ref<ManagedStore>()
const scope = ref<StoreScope>('campus')
const campus = ref('')
const category = ref('')
const district = ref('')
const hours = ref('')
const materialRefs = ref<ShopMaterialRef[]>([])
const verified = ref(false)
const loading = ref(false)
const busy = ref(false)
const error = ref('')
const actionError = ref('')
const notice = ref('')
const mutation = shopMutationRequest()
let identity = 0
let latestRead = 0

const availableMaterials = computed(() => materials.value.filter((material) => {
  const claimed = previewBindings.some(ref => ref.kind === material.kind && ref.materialId === material.id)
    || stores.value.some(store => store.id !== editing.value?.id && store.materialRefs?.some(ref => ref.kind === material.kind && ref.materialId === material.id))
  return !claimed && !materialRefs.value.some(ref => ref.kind === material.kind && ref.materialId === material.id)
}))
const canSave = computed(() => verified.value && !!campus.value.trim() && !!category.value.trim()
  && materialRefs.value.length > 0 && materialRefs.value.every(ref => materials.value.some(material => material.id === ref.materialId && material.kind === ref.kind)))

function isShopMaterial(row: CampusMaterial): row is ShopMaterial {
  if (row.state !== 'published')
    return false
  return row.kind === 'service'
    ? ['dining', 'living', 'express'].includes(row.content.category)
    : row.kind === 'nearby' && ['food', 'errands'].includes(row.content.category)
}

function label(material: ShopMaterial) {
  return [material.content.name, material.content.location || material.applicableTo, material.kind === 'service' ? '校内资料' : '周边资料'].filter(Boolean).join(' · ')
}

function refLabel(ref: ShopMaterialRef) {
  const material = materials.value.find(row => row.kind === ref.kind && row.id === ref.materialId)
  return material ? label(material) : `资料不可用 · ${ref.materialId}`
}

function isManagedStore(row: ShopStore): row is ManagedStore {
  return !!row.state && Object.hasOwn(stateLabel, row.state) && Number.isSafeInteger(row.revision)
}

async function refresh() {
  const token = ++latestRead
  const current = () => token === latestRead
  loading.value = true
  error.value = ''
  try {
    const managed = await allMaterialPages(cursor => shopRepository.listManagedStores({ cursor }), current)
    if (!current())
      return
    if (!managed.every(isManagedStore))
      throw new Error('门店管理回执缺少状态或版本，请重试。')
    const facts = await allMaterialPages(cursor => materialsRepository.listPublished(cursor), current)
    if (current()) {
      stores.value = managed
      materials.value = facts.filter(isShopMaterial)
    }
  }
  catch (cause) {
    if (current()) {
      stores.value = []
      materials.value = []
      error.value = cause instanceof Error ? cause.message : '门店管理读取失败，请重试。'
    }
  }
  finally {
    if (current())
      loading.value = false
  }
}

function openEditor(row?: ManagedStore) {
  editing.value = row
  editor.value = true
  scope.value = row?.scope ?? 'campus'
  campus.value = row?.campus ?? ''
  category.value = row?.category ?? ''
  district.value = row?.district ?? ''
  hours.value = row?.hours ?? ''
  materialRefs.value = [...(row?.materialRefs ?? [])]
  const primaryIndex = materialRefs.value.findIndex(ref => ref.kind === row?.primaryMaterial?.kind && ref.materialId === row.primaryMaterial.materialId)
  if (primaryIndex > 0)
    setPrimary(primaryIndex)
  verified.value = false
  actionError.value = ''
  notice.value = ''
  mutation.clear()
}

function selectMaterial(index: number) {
  const chosen = availableMaterials.value[index - 1]
  if (!chosen || materialRefs.value.length >= 8)
    return
  if (!editing.value && !materialRefs.value.length)
    scope.value = chosen.kind === 'service' ? 'campus' : 'nearby'
  materialRefs.value.push({ kind: chosen.kind, materialId: chosen.id })
}

function setPrimary(index: number) {
  const row = materialRefs.value[index]
  materialRefs.value.splice(index, 1)
  materialRefs.value.unshift(row)
}

async function perform(work: () => Promise<unknown>, message: string, close = false) {
  if (busy.value)
    return
  const token = identity
  busy.value = true
  actionError.value = ''
  notice.value = ''
  try {
    await work()
    if (token !== identity)
      return
    mutation.clear()
    if (close)
      editor.value = false
    notice.value = message
    await refresh()
  }
  catch (cause) {
    if (token !== identity)
      return
    actionError.value = cause instanceof Error ? cause.message : '处理失败，请重试。'
    if ((cause as { code?: string })?.code === 'CONFLICT')
      await refresh()
  }
  finally {
    if (token === identity)
      busy.value = false
  }
}

function save(state: ShopStoreState) {
  if (!canSave.value)
    return
  const row = editing.value
  const input = {
    storeId: row?.id,
    expectedRevision: row?.revision ?? 0,
    state,
    verifiedShop: true as const,
    scope: scope.value,
    campus: campus.value.trim(),
    category: category.value.trim(),
    district: scope.value === 'nearby' ? district.value.trim() || undefined : undefined,
    hours: hours.value.trim() || undefined,
    materialRefs: [...materialRefs.value],
  }
  void perform(() => shopRepository.saveStore({ ...input, requestId: mutation.id(['edit', input]) }), row ? '已保存门店资料。' : state === 'draft' ? '已保存门店草稿。' : '门店已发布。', true)
}

async function changeState(row: ManagedStore, state: ShopStoreState) {
  if (busy.value)
    return
  const token = identity
  if (state !== 'published') {
    const withdraw = state === 'withdrawn'
    try {
      const answer = await uni.showModal({
        title: withdraw ? '撤下这家门店？' : '暂停这家店的点评？',
        content: withdraw ? '学生将无法从目录和旧链接查看此门店及点评。恢复后可重新查看。' : '学生可继续查看门店和已有点评，暂停期间无法提交新点评或改评。',
        confirmText: withdraw ? '撤下' : '暂停',
      })
      if (!answer.confirm || token !== identity || busy.value)
        return
    }
    catch {
      if (token === identity)
        actionError.value = '未能打开确认，请重试。'
      return
    }
  }
  const input = { storeId: row.id, expectedRevision: row.revision, state }
  void perform(() => shopRepository.setStoreReviewAvailability({ ...input, requestId: mutation.id(['state', input]) }), state === 'published' ? '门店已开放。' : state === 'paused' ? '点评已暂停。' : '门店已撤下。')
}

function reset() {
  ++identity
  editor.value = false
  busy.value = false
  stores.value = []
  materials.value = []
  notice.value = ''
  actionError.value = ''
  mutation.clear()
  void refresh()
}

onMounted(() => {
  if (shopPreviewEnabled)
    uni.$on(shopPreviewActorEvent, reset)
  void refresh()
})
onUnmounted(() => {
  ++identity
  ++latestRead
  if (shopPreviewEnabled)
    uni.$off(shopPreviewActorEvent, reset)
})
</script>

<template>
  <view class="shop-panel">
    <view class="shop-entry-heading">
      <text class="shop-section-title">门店资料</text>
      <button v-if="!editor && !error" class="shop-button" :disabled="loading || busy || !materials.length" @click="openEditor()">
        添加门店
      </button>
    </view>
    <text v-if="notice" class="shop-muted" role="status">{{ notice }}</text>
    <text v-if="actionError" class="shop-error" role="alert">{{ actionError }}</text>
    <text v-if="loading" class="shop-muted ny-await" role="status">正在读取门店资料</text>
    <view v-else-if="error" class="shop-actions">
      <text class="shop-error" role="alert">{{ error }}</text>
      <button class="shop-button" @click="refresh">
        重试
      </button>
    </view>
    <template v-else-if="editor">
      <view class="shop-entry">
        <text class="shop-section-title">{{ editing ? '修改门店关联' : '添加门店' }}</text>
        <text class="shop-muted">请选择能确认同一家门店的已发布资料。名称和地址取自主资料。</text>
        <view v-for="(reference, index) in materialRefs" :key="reference.materialId" class="material-row">
          <text>{{ index === 0 ? '主资料 · ' : '' }}{{ refLabel(reference) }}</text>
          <view class="shop-actions">
            <button v-if="index > 0" class="shop-link" :disabled="busy" @click="setPrimary(index)">
              设为主资料
            </button>
            <button class="shop-link" :disabled="busy" @click="materialRefs.splice(index, 1)">
              移除
            </button>
          </view>
        </view>
        <picker
          v-if="availableMaterials.length && materialRefs.length < 8"
          mode="selector" :range="['选择已发布资料', ...availableMaterials.map(label)]" :value="0" :disabled="busy"
          @change="selectMaterial(Number($event.detail.value))"
        >
          <view class="material-picker" role="button">
            选择已发布资料
          </view>
        </picker>
        <text v-else-if="!materialRefs.length" class="shop-muted">暂无可关联资料，请先发布店铺资料。</text>
        <view class="shop-actions">
          <button class="shop-button" :class="{ 'shop-primary': scope === 'campus' }" :aria-pressed="scope === 'campus'" :disabled="busy" @click="scope = 'campus'">
            校内
          </button>
          <button class="shop-button" :class="{ 'shop-primary': scope === 'nearby' }" :aria-pressed="scope === 'nearby'" :disabled="busy" @click="scope = 'nearby'">
            校外
          </button>
        </view>
        <view class="form-field">
          <text>所属校区</text><input v-model="campus" :disabled="busy" :maxlength="60" aria-label="所属校区">
        </view>
        <view class="form-field">
          <text>门店类别</text><input v-model="category" :disabled="busy" :maxlength="40" aria-label="门店类别">
        </view>
        <view v-if="scope === 'nearby'" class="form-field">
          <text>商圈</text><input v-model="district" :disabled="busy" :maxlength="80" aria-label="商圈">
        </view>
        <view class="form-field">
          <text>营业信息</text><input v-model="hours" :disabled="busy" :maxlength="1000" aria-label="营业信息" placeholder="选填">
        </view>
        <button class="shop-button" :class="{ 'shop-primary': verified }" :aria-pressed="verified" :disabled="busy" @click="verified = !verified">
          {{ verified ? '已核实实体门店与关联资料' : '确认已核实实体门店与关联资料' }}
        </button>
        <view class="shop-actions">
          <button v-if="editing" class="shop-button shop-primary" :disabled="busy || !canSave" @click="save(editing.state)">
            保存关联
          </button>
          <template v-else>
            <button class="shop-button shop-primary" :disabled="busy || !canSave" @click="save('published')">
              发布门店
            </button>
            <button class="shop-button" :disabled="busy || !canSave" @click="save('draft')">
              存为草稿
            </button>
          </template>
          <button class="shop-button" :disabled="busy" @click="editor = false">
            取消
          </button>
        </view>
      </view>
    </template>
    <template v-else>
      <text v-if="!stores.length" class="shop-muted">{{ materials.length ? '暂未登记门店。' : '暂无可关联资料，请先发布店铺资料。' }}</text>
      <view v-for="store in stores" :key="store.id" class="shop-entry">
        <view class="shop-entry-heading">
          <text>{{ store.name }}</text><text>{{ stateLabel[store.state] }}</text>
        </view>
        <text class="shop-muted">{{ [store.campus, store.location].filter(Boolean).join(' · ') }}</text>
        <view class="shop-actions">
          <button class="shop-button" :disabled="busy" @click="openEditor(store)">
            修改关联
          </button>
          <button v-if="store.state === 'published'" class="shop-button" :disabled="busy" @click="changeState(store, 'paused')">
            暂停点评
          </button>
          <button v-else class="shop-button shop-primary" :disabled="busy" @click="changeState(store, 'published')">
            {{ store.state === 'draft' ? '发布' : '恢复' }}
          </button>
          <button v-if="store.state === 'published' || store.state === 'paused'" class="shop-button shop-danger" :disabled="busy" @click="changeState(store, 'withdrawn')">
            撤下
          </button>
        </view>
      </view>
    </template>
  </view>
</template>

<style scoped src="./shop-page.css"></style>

<style scoped>
.material-row { display: grid; gap: 8rpx; padding: 12rpx 0; border-bottom: 1rpx solid var(--ny-line); font-size: 25rpx; overflow-wrap: anywhere; }
.material-picker { min-height: 72rpx; padding: 12rpx 18rpx; border: 1rpx solid var(--ny-line); border-radius: 10rpx; color: var(--ny-purple); font-size: 26rpx; line-height: 48rpx; }
.form-field { display: grid; gap: 8rpx; font-size: 25rpx; }
.form-field input { box-sizing: border-box; min-height: 72rpx; padding: 0 18rpx; border: 1rpx solid var(--ny-line); border-radius: 10rpx; color: var(--ny-ink); background: var(--ny-bg); font-size: 27rpx; }
</style>
