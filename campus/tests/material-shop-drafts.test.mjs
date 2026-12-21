/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import test from 'node:test'
import { listShopDrafts, removeShopDraft, saveShopDraft, shopDraftKey } from '../src/pages/materials/shop-drafts.ts'

function storage() {
  const disk = new Map()
  globalThis.uni = {
    getStorageInfoSync: () => ({ keys: [...disk.keys()] }),
    getStorageSync: key => structuredClone(disk.get(key)),
    setStorageSync: (key, value) => disk.set(key, structuredClone(value)),
  }
  return disk
}

function newShop(id, title, kind = 'service') {
  return { id, kind, category: kind === 'nearby' ? 'food' : 'living', form: { title }, sections: [] }
}

test('只填名称可存多家，账号和环境隔离，同名店分别修改和删除', () => {
  storage()
  const key = shopDraftKey('qa:dev', 'admin-A')
  const b = shopDraftKey('qa:dev', 'admin-B')
  const prod = shopDraftKey('prod', 'admin-A')
  assert.notEqual(shopDraftKey('qa', 'dev:admin-A'), key)
  assert.throws(() => shopDraftKey('prod', ' '), /确认维护账号/)
  assert.throws(() => shopDraftKey('', 'admin-A'), /环境/)
  saveShopDraft(key, newShop('store-A', '同名饭馆'))
  const [second, first] = saveShopDraft(key, newShop('store-B', '同名饭馆', 'nearby'))
  assert.deepEqual([second.localRevision, first.localRevision], [1, 1])
  assert.deepEqual(listShopDrafts(b), [])
  saveShopDraft(b, newShop('store-A', '乙的草稿'))
  assert.deepEqual(listShopDrafts(prod), [])
  first.form.summary = '待补充原料来源'
  const [changed] = saveShopDraft(key, first)
  assert.equal(changed.localRevision, 2)
  assert.deepEqual(listShopDrafts(key).map(draft => draft.id), ['store-A', 'store-B'])
  assert.deepEqual(removeShopDraft(key, second.id, 1), [changed])
  assert.deepEqual(listShopDrafts(b).map(draft => draft.form.title), ['乙的草稿'])
})

test('原版店铺草稿和竞赛事务草稿在同一维护空间各自恢复，迟到回执不影响新版本', () => {
  const disk = storage()
  const key = shopDraftKey('preview', 'A')
  const oldService = { ...newShop('store-a', '打印店'), localRevision: 2 }
  const oldNearby = { ...newShop('store-b', '校外文具店', 'nearby'), localRevision: 1 }
  disk.set(key, { version: 1, drafts: [oldService, oldNearby] })

  const draft = {
    id: 'affair-a',
    kind: 'affair',
    category: 'competition',
    form: { title: '演示黑客松报名', source: '演示组公告', deadline: '', longTerm: false },
    sections: [],
    publishRequest: { id: 'affair_request_1', input: '{"kind":"affair"}' },
  }
  assert.throws(() => saveShopDraft(key, { ...draft, kind: 'resource' }), /表单/)
  assert.throws(() => saveShopDraft(key, { ...draft, form: { ...draft.form, source: 42 } }), /表单/)
  const [first] = saveShopDraft(key, draft)
  assert.deepEqual(listShopDrafts(key), [{ ...draft, localRevision: 1 }, oldService, oldNearby])
  assert.deepEqual(listShopDrafts(shopDraftKey('preview', 'B')), [])
  assert.deepEqual(listShopDrafts(shopDraftKey('prod', 'A')), [])

  const [latest] = saveShopDraft(key, { ...first, form: { ...first.form, deadline: '2026-12-30' } })
  assert.equal(latest.localRevision, 2)
  assert.deepEqual(latest.publishRequest, draft.publishRequest)
  assert.throws(() => removeShopDraft(key, first.id, first.localRevision), /保留最新草稿/)
  assert.deepEqual(listShopDrafts(key), [latest, oldService, oldNearby])
})

test('恢复待审核的办事草稿时保留同一投稿和版本', () => {
  storage()
  const oldKey = `${shopDraftKey('preview', 'A')}:affair`
  const key = `${oldKey}:proposal`
  const [old] = saveShopDraft(oldKey, newShop('old-draft', '校园活动', 'affair'))
  const draft = { ...newShop('from-proposal', '校园活动', 'affair'), proposal: { id: 'proposal_1', revision: 2 } }
  const [saved] = saveShopDraft(key, draft)
  assert.deepEqual(listShopDrafts(key), [saved])
  const [edited] = saveShopDraft(key, { ...saved, form: { ...saved.form, summary: '补充说明' } })
  assert.deepEqual(edited.proposal, draft.proposal)
  assert.throws(() => saveShopDraft(key, { ...edited, kind: 'service' }), /表单/)
  assert.throws(() => saveShopDraft(key, { ...edited, proposal: { id: 'proposal_1', revision: 0 } }), /表单/)
  const [second] = saveShopDraft(key, { ...newShop('another-review', '校园活动', 'affair'), proposal: { id: 'proposal_2', revision: 1 } })
  assert.deepEqual(removeShopDraft(key, edited.id, edited.localRevision), [second])
  assert.deepEqual(listShopDrafts(oldKey), [old])
})

test('校园服务和周边推荐分别存审核草稿、保留私密备注且不可改绑', () => {
  storage()
  const oldKey = shopDraftKey('preview', 'A')
  const serviceKey = shopDraftKey('preview', 'A', 'service', true)
  const nearbyKey = shopDraftKey('preview', 'A', 'nearby', true)
  assert.equal(shopDraftKey('preview', 'A', 'nearby'), oldKey)
  assert.equal(shopDraftKey('preview', 'A', 'affair', true), `${oldKey}:affair:proposal`)
  assert.notEqual(serviceKey, nearbyKey)
  const [ordinary] = saveShopDraft(oldKey, newShop('old-1', '普通旧草稿'))
  const proposal = { id: 'proposal_service_1', revision: 1, note: '请审核员核对地点' }
  const [saved] = saveShopDraft(serviceKey, { ...newShop('review-1', '校园打印点'), proposal })
  const [nearby] = saveShopDraft(nearbyKey, { ...newShop('review-2', '校外书店', 'nearby'), proposal: { id: 'proposal_nearby_1', revision: 2 } })
  assert.deepEqual(listShopDrafts(serviceKey)[0].proposal, proposal)
  assert.deepEqual(listShopDrafts(nearbyKey), [nearby])
  assert.throws(() => saveShopDraft(serviceKey, { ...saved, proposal: { ...proposal, revision: 2 } }), /审核表单/)
  assert.throws(() => saveShopDraft(serviceKey, { ...saved, materialId: 'existing_1', expectedRevision: 1 }), /表单/)
  assert.deepEqual(listShopDrafts(oldKey), [ordinary])
})

test('保留未填完的字段、说明段落和原店版本，发布重试意图可跨重开恢复', () => {
  storage()
  const key = shopDraftKey('preview', 'A')
  const draft = {
    ...newShop('edit-1', '打印店'),
    materialId: 'material-1',
    expectedRevision: 13,
    sections: [{ title: '单双面价格', text: '' }, { title: '', text: '需要带 U 盘', images: [] }],
    publishRequest: { id: 'materials_retry_1', input: '{"kind":"service"}' },
  }
  draft.form.opening = '星期一时间还未问清'
  saveShopDraft(key, draft)
  const [stored] = listShopDrafts(key)
  assert.deepEqual(stored, { ...draft, localRevision: 1 })
  assert.deepEqual(stored.sections, draft.sections)
  assert.throws(() => saveShopDraft(key, { ...draft, expectedRevision: undefined }), /表单/)
  assert.throws(() => saveShopDraft(key, newShop('blank', '  ')), /请先填写/)
})

test('较旧的保存和发布回包不会覆盖或清掉更新后的本机草稿', () => {
  storage()
  const key = shopDraftKey('dev', 'A')
  const [v1] = saveShopDraft(key, newShop('draft-1', '面包店'))
  const [v2] = saveShopDraft(key, { ...v1, form: { title: '面包店本周' } })
  assert.throws(() => saveShopDraft(key, { ...v1, form: { title: '另一页迟到的修改' } }), /草稿已变更/)
  assert.throws(() => removeShopDraft(key, v1.id, v1.localRevision), /保留最新草稿/)
  assert.deepEqual(listShopDrafts(key), [v2])
  assert.deepEqual(removeShopDraft(key, v2.id, v2.localRevision), [])
  assert.deepEqual(removeShopDraft(key, v2.id, v2.localRevision), [])
  assert.throws(() => saveShopDraft(key, v2), /草稿已变更/)
})

test('未知版本和损坏内容均显式报错，保存与删除不会重置原有数据', () => {
  const disk = storage()
  const key = shopDraftKey('dev', 'A')
  const draft = { ...newShop('a', '复印店'), localRevision: 1 }
  for (const stored of [
    { version: 2, drafts: [draft] },
    { version: 1, drafts: [draft, draft] },
    { version: 1, drafts: [{ ...draft, form: { title: '复印店', opening: false } }] },
    { version: 1, drafts: [{ ...draft, sections: [{}] }] },
    '',
  ]) {
    disk.set(key, stored)
    assert.throws(() => listShopDrafts(key), /原记录已保留/)
    assert.throws(() => saveShopDraft(key, newShop('b', '甲乙店')), /原记录已保留/)
    assert.throws(() => removeShopDraft(key, draft.id, 1), /原记录已保留/)
    assert.deepEqual(disk.get(key), stored)
  }
})

test('无法读写本机存储时不得把失败当作空列表或保存成功', () => {
  const disk = storage()
  const key = shopDraftKey('dev', 'A')
  const [draft] = saveShopDraft(key, newShop('a', '打印店'))
  uni.setStorageSync = () => {
    throw new Error('quota')
  }
  assert.throws(() => removeShopDraft(key, draft.id, draft.localRevision), /未保存/)
  assert.throws(() => saveShopDraft(key, { ...draft, form: { title: '修改后的店名' } }), /未保存/)
  assert.deepEqual(disk.get(key).drafts, [draft])
  uni.getStorageSync = () => {
    throw new Error('read failed')
  }
  assert.throws(() => listShopDrafts(key), /无法读取/)
  assert.throws(() => saveShopDraft(key, newShop('b', '咖啡店')), /无法读取/)
})
