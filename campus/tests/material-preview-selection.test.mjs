import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import process from 'node:process'
// eslint-disable-next-line test/no-import-node-test -- This suite runs with node --test.
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const busId = 'material_initial_campus-bus-907'
const serviceShopId = 'material_initial_shop_preview_campus'
const nearbyShopId = 'preview_shop_nearby'
const isolatedNearbyId = 'preview_nearby_reading'
const script = `
  import { register } from 'node:module'
  globalThis.__testMaterialBuildEnv = JSON.parse(process.argv[1])
  register('data:text/javascript,' + encodeURIComponent(\`
    export async function load(url, context, nextLoad) {
      const loaded = await nextLoad(url, context)
      const paths = ['materials/index.ts', 'shops.ts', 'community/runtime.ts']
      if (!paths.some(path => url.endsWith('/src/repositories/' + path))) return loaded
      return { ...loaded, source: loaded.source.replaceAll('import.meta.env', 'globalThis.__testMaterialBuildEnv') }
    }
  \`))
  const { materialsRepository: repo } = await import('./src/repositories/materials/index.ts')
  if (repo.mode !== 'local') {
    console.log(JSON.stringify({ mode: repo.mode }))
  }
  else {
    const { createCampusSearch } = await import('./src/utils/search.ts')
    const storage = new Map()
    globalThis.uni = {
      getStorageSync: key => structuredClone(storage.get(key) ?? ''),
      setStorageSync: (key, value) => storage.set(key, structuredClone(value)),
    }
    const first = (await repo.listPublished()).items
    let persistedWorkshopId
    if (repo.workshop) {
      const { setWorkshopActor } = await import('./src/repositories/materials/workshop.ts')
      setWorkshopActor('maintainer')
      const entry = await repo.save({ kind: 'service', content: { category: 'study', name: '合成自定义资料' } }, 'preview-seed-test-draft')
      persistedWorkshopId = entry.id
    }
    const second = (await repo.listPublished()).items
    const search = createCampusSearch(second)
    const bus = await repo.get('${busId}')
    const shop = await repo.get('${serviceShopId}')
    const savedIds = [...storage.values()].flatMap(value => (value.materials ?? []).map(row => row.id))
    console.log(JSON.stringify({
      mode: repo.mode, first: first.map(row => row.id), second: second.map(row => row.id),
      bus, shop, savedIds, persistedWorkshopId,
      busSearch: search('907'), shopSearch: search('青禾饭铺'),
    }))
  }
`

function loadBuild(env, platform = 'h5') {
  const result = spawnSync(process.execPath, ['--import', './tests/helpers/app-loader.mjs', '--input-type=module', '-e', script, JSON.stringify(env)], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, UNI_PLATFORM: platform },
  })
  assert.equal(result.status, 0, result.stderr)
  return JSON.parse(result.stdout)
}

test('unified H5 preview keeps real 907 and synthetic shops beside the persisted materials workshop', () => {
  const result = loadBuild({ VITE_COMMUNITY_BACKEND: 'local', VITE_SHOPS_PREVIEW: '1', VITE_MATERIALS_WORKSHOP: '1', DEV: true, VITE_MATERIALS_PREVIEW: 'isolated-nearby' })
  assert.ok(result.first.includes(busId), 'shop preview must retain the base 907 material')
  assert.ok(result.first.includes(serviceShopId))
  assert.ok(result.first.includes(nearbyShopId))
  assert.ok(result.first.includes(isolatedNearbyId))
  assert.equal(result.bus.material.content.dataStatus, 'collected')
  assert.equal(result.shop.material.content.dataStatus, 'demo')
  assert.equal(result.busSearch.find(match => match.sourceId === busId)?.badge, '作者整理')
  for (const id of [serviceShopId, nearbyShopId]) {
    const match = result.shopSearch.find(row => row.sourceId === id)
    assert.equal(match?.badge, '本机演示资料')
    assert.equal(match.metadata.some(text => text.includes('核对')), false)
  }
  assert.equal(new Set(result.first).size, result.first.length)
  assert.deepEqual(result.second.filter(id => id !== result.persistedWorkshopId), result.first)
  assert.ok(result.persistedWorkshopId)
  assert.ok(result.savedIds.includes(result.persistedWorkshopId))
  assert.equal(result.savedIds.some(id => [busId, serviceShopId, nearbyShopId, isolatedNearbyId].includes(id)), false)
})

test('local default, invalid mini-program preview origin and cloud do not load synthetic materials', () => {
  const defaultBuild = loadBuild({ VITE_COMMUNITY_BACKEND: 'local' })
  const previewOff = loadBuild({ VITE_COMMUNITY_BACKEND: 'local', VITE_SHOPS_PREVIEW: '1' }, 'mp-weixin')
  assert.deepEqual(previewOff.first, defaultBuild.first)
  assert.ok(defaultBuild.first.includes(busId))
  assert.equal(defaultBuild.first.some(id => [serviceShopId, nearbyShopId, isolatedNearbyId].includes(id)), false)
  assert.deepEqual(defaultBuild.savedIds, [])

  const miniBuild = loadBuild({ VITE_COMMUNITY_BACKEND: 'local', VITE_SHOPS_PREVIEW: '1', VITE_SHOPS_MINI_PREVIEW_URL: 'http://127.0.0.1:41790' }, 'mp-weixin')
  assert.ok(miniBuild.first.includes(busId))
  assert.ok(miniBuild.first.includes(serviceShopId))
  assert.ok(miniBuild.first.includes(nearbyShopId))
  assert.deepEqual(loadBuild({ VITE_COMMUNITY_BACKEND: 'cloud', VITE_SHOPS_PREVIEW: '1' }), { mode: 'cloud' })
})
