import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { parseAst } from 'rollup/parseAst'
import { verifyTabbar } from './verify-tabbar.mjs'
import { verifyMaterialJourney } from './verify-weixin-materials.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const require = createRequire(import.meta.url)
const syntheticEnv = 'isolated-build-regression'
const shopsDisabled = { shopFeatureAvailable: () => false }
const placePhotosDisabled = { materialPlacePhotosEnabled: false, readMaterialPlacePhotos: () => assert.fail('legacy material detail must not request proposal photos') }

export function verifyCompiledBackend(output, backend) {
  assert.ok(['local', 'cloud'].includes(backend))
  const other = backend === 'local' ? 'cloud' : 'local'
  for (const domain of ['community', 'materials']) {
    const code = readFileSync(path.join(output, 'repositories', domain, 'index.js'), 'utf8')
    const imports = [...code.matchAll(/\brequire\(\s*["']([^"']+)["']\s*\)/g)].map(match => match[1])
    assert.ok(imports.includes(`./${backend}.js`), `${domain} must use the ${backend} repository`)
    assert.ok(!imports.includes(`./${other}.js`), `${domain} should not load the unused ${other} repository`)
  }
}

export function verifyDetailAsyncBindings(output) {
  const tree = parseAst(readFileSync(path.join(output, 'pages/community/post-detail.js'), 'utf8'))
  const imports = new Set(tree.body.flatMap((statement) => {
    if (statement.type !== 'VariableDeclaration')
      return []
    return statement.declarations.filter(node => node.id.type === 'Identifier' && node.init?.type === 'CallExpression' && node.init.callee.name === 'require').map(node => node.id.name)
  }))
  assert.ok(imports.size > 0, 'compiled detail imports were found')
  function visit(node, inAsync = false) {
    if (typeof node?.type !== 'string')
      return
    const asyncScope = inAsync || node.async === true
    if (asyncScope && node.type === 'VariableDeclarator' && node.id.type === 'Identifier')
      assert.ok(!imports.has(node.id.name), `WeChat async lowering can shadow the detail import ${node.id.name}`)
    for (const child of Object.values(node)) {
      if (Array.isArray(child))
        child.forEach(item => visit(item, asyncScope))
      else
        visit(child, asyncScope)
    }
  }
  visit(tree)
}

function compiledModule(output, relative, dependency, globals = {}) {
  const module = { exports: {} }
  vm.runInNewContext(readFileSync(path.join(output, relative), 'utf8'), {
    module,
    exports: module.exports,
    require: dependency,
    console,
    ...globals,
  }, { filename: relative })
  return module.exports
}

function compiledMaterialCopy(output, vendor) {
  const clipboard = compiledModule(output, 'utils/clipboard.js', (specifier) => {
    if (specifier.endsWith('/common/vendor.js'))
      return vendor
    throw new Error(`Unexpected compiled clipboard dependency: ${specifier}`)
  })
  return compiledModule(output, 'utils/material-copy.js', (specifier) => {
    if (specifier === './clipboard.js')
      return clipboard
    throw new Error(`Unexpected compiled material copy dependency: ${specifier}`)
  })
}

function compiledMaterialAvailability(output) {
  return compiledModule(output, 'repositories/materials/availability.js', (specifier) => {
    throw new Error(`Unexpected compiled material availability dependency: ${specifier}`)
  })
}

function compiledMaterialDisplay(output, availability) {
  return compiledModule(output, 'utils/material-display.js', (specifier) => {
    if (specifier === '../repositories/materials/availability.js')
      return availability
    throw new Error(`Unexpected compiled material display dependency: ${specifier}`)
  })
}

function loadTransport(output, sdk) {
  class CommunityApiError extends Error {
    constructor(code, message) {
      super(message)
      this.code = code
    }
  }
  return compiledModule(output, 'repositories/community/runtime.js', (specifier) => {
    if (specifier.endsWith('/common/vendor.js'))
      return { wx$1: { cloud: sdk } }
    if (specifier === './contract.js')
      return { CommunityApiError }
    if (specifier === './moderation.js')
      return { MODERATION_MESSAGES: {} }
    throw new Error(`Unexpected compiled transport dependency: ${specifier}`)
  }, { wx: { cloud: sdk }, setTimeout, clearTimeout })
}

export async function verifyTransport(output, expectedEnvironment = syntheticEnv) {
  const initialized = []
  const calls = []
  let failCall = false
  const cloud = {
    init: options => initialized.push(options),
    callFunction: async (options) => {
      calls.push(options)
      if (failCall)
        throw new Error('isolated network failure')
      return { result: { ok: true, data: { test: 'compiled-cloud-call' } } }
    },
  }
  const load = sdk => loadTransport(output, sdk)
  const runtime = load(cloud)
  assert.equal(runtime.communityBackend, 'cloud')
  assert.equal(runtime.communityEnvId, expectedEnvironment)
  assert.equal((await runtime.cloudTransport('bootstrapCurrentUser', {})).data.test, 'compiled-cloud-call')
  await runtime.cloudTransport('listNotifications', { limit: 20 })
  assert.equal(initialized.length, 1, 'Cloud initializes once across calls')
  assert.equal(initialized[0].env, expectedEnvironment)
  assert.equal(initialized[0].traceUser, true)
  assert.equal(calls.length, 2, 'the actual compiled transport reaches the SDK')
  assert.equal(calls[0].name, 'communityApi')
  assert.equal(calls[1].name, 'communityApi')
  assert.equal(calls[0].data.action, 'bootstrapCurrentUser')
  assert.equal(calls[1].data.input.limit, 20)
  failCall = true
  await assert.rejects(runtime.cloudTransport('bootstrapCurrentUser', {}), { code: 'NETWORK_ERROR' })
  await assert.rejects(load(undefined).cloudTransport('bootstrapCurrentUser', {}), { code: 'CLOUD_NOT_CONFIGURED' })
}

async function verifyNearbyNavigation(output) {
  const vue = require('vue')
  const hooks = {}
  const opened = []
  let component
  const fixtureId = 'navigation-fixture'
  const material = {
    id: fixtureId,
    kind: 'nearby',
    state: 'published',
    applicableTo: '隔离测试',
    content: {
      id: fixtureId,
      name: '合成导航资料',
      category: 'weekend',
      summary: '',
      source: '隔离测试',
      evidence: 'public-source',
      verifiedAt: '2026-10-09',
      location: '合成地址',
      locationVerified: true,
      coordinates: { latitude: 23, longitude: 113, system: 'gcj02' },
    },
  }
  const share = compiledModule(output, 'utils/share.js', (specifier) => {
    throw new Error(`Unexpected compiled share dependency: ${specifier}`)
  })
  const vendor = {
    ...vue,
    onLoad: fn => (hooks.load = fn),
    onShow: fn => (hooks.show = fn),
    onHide: fn => (hooks.hide = fn),
    onUnload: fn => (hooks.unload = fn),
    onShareAppMessage: fn => (hooks.share = fn),
    onShareTimeline: fn => (hooks.timeline = fn),
    e: (...args) => Object.assign({}, ...args),
    f: (items, callback) => Array.from(items || [], callback),
    o: fn => fn,
    p: props => props,
    t: value => String(value),
    _export_sfc: value => value,
    index: { openLocation: options => opened.push(options) },
  }
  const materialCopy = compiledMaterialCopy(output, vendor)
  const availability = compiledMaterialAvailability(output)
  const materialDisplay = compiledMaterialDisplay(output, availability)
  const placePhotoRead = compiledModule(output, 'components/material-place-photo-read.js', (specifier) => {
    throw new Error(`Unexpected compiled place photo read dependency: ${specifier}`)
  })
  const nearby = compiledModule(output, 'utils/nearby.js', (specifier) => {
    throw new Error(`Unexpected compiled nearby utility dependency: ${specifier}`)
  })
  const days = compiledModule(output, 'utils/spark-days.js', (specifier) => {
    if (specifier.endsWith('/common/vendor.js'))
      return vendor
    throw new Error(`Unexpected compiled date dependency: ${specifier}`)
  })
  const timers = new Set()
  const dayRefresh = compiledModule(output, 'utils/day-refresh.js', (specifier) => {
    if (specifier.endsWith('/common/vendor.js'))
      return vendor
    if (specifier === './spark-days.js')
      return days
    throw new Error(`Unexpected compiled refresh dependency: ${specifier}`)
  }, {
    setTimeout(callback, ms) {
      assert.ok(ms > 0 && ms <= 86400000)
      timers.add(callback)
      return callback
    },
    clearTimeout: callback => timers.delete(callback),
  })
  compiledModule(output, 'pages/nearby/detail.js', (specifier) => {
    if (specifier.endsWith('/utils/day-refresh.js'))
      return dayRefresh
    if (specifier.endsWith('/common/vendor.js'))
      return vendor
    if (specifier.endsWith('/components/material-place-photo-read.js'))
      return placePhotoRead
    if (specifier.endsWith('/repositories/materials/availability.js'))
      return availability
    if (specifier.endsWith('/repositories/materials/discussions.js'))
      return { materialDiscussionsAvailable: false }
    if (specifier.endsWith('/repositories/materials/index.js'))
      return { materialsPreviewEnabled: false }
    if (specifier.endsWith('/repositories/materials/place-photos.js'))
      return placePhotosDisabled
    if (specifier.endsWith('/repositories/shops.js'))
      return shopsDisabled
    if (specifier.endsWith('/stores/home-preferences.js'))
      return { useHomePreferences: () => ({ refresh() {} }) }
    if (specifier.endsWith('/stores/materials.js'))
      return { useMaterialsStore: () => ({ detail: async (_id, receive) => receive({ state: 'published', material }) }) }
    if (specifier.endsWith('/utils/nearby.js'))
      return nearby
    if (specifier.endsWith('/utils/material-copy.js'))
      return materialCopy
    if (specifier.endsWith('/utils/material-display.js'))
      return materialDisplay
    if (specifier.endsWith('/utils/share.js'))
      return share
    throw new Error(`Unexpected compiled nearby dependency: ${specifier}`)
  }, { wx: { createPage: value => (component = value) } })
  assert.ok(component?.setup, 'the built WeChat page registers')
  const scope = vue.effectScope()
  const render = scope.run(() => component.setup())
  hooks.load({ id: material.id })
  hooks.show()
  assert.equal(timers.size, 1, 'a visible detail schedules one campus date refresh')
  await Promise.resolve()
  assert.equal(hooks.timeline().query, `id=${encodeURIComponent(material.id)}`, 'timeline shares keep the stable nearby ID')
  const wxml = readFileSync(path.join(output, 'pages/nearby/detail.wxml'), 'utf8')
  const buttons = [...wxml.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)]
    .filter(match => match[2].replace(/<[^>]+>/g, '').replace(/\s+/g, '') === '打开位置导航')
  assert.equal(buttons.length, 1, 'the actual WXML has one position-navigation button')
  const button = buttons[0]
  function binding(attributes, name) {
    const match = new RegExp(`${name}="\\{\\{\\s*([\\w$]+)\\s*\\}\\}"`).exec(attributes)
    assert.ok(match, `the compiled ${name} must reference a render-state field`)
    return match[1]
  }
  const buttonGate = binding(button[1], 'wx:if')
  const buttonHandler = binding(button[1], 'bindtap')
  // Read the guard on the compiled action group independently of the optional
  // address hint's wording. Both guards participate in actual button visibility.
  const parentStart = wxml.lastIndexOf('<view', button.index)
  const parentBodyStart = wxml.indexOf('>', parentStart) + 1
  const parentBodyEnd = wxml.indexOf('</view>', parentBodyStart)
  assert.ok(parentStart >= 0 && parentBodyEnd >= 0 && button.index >= parentBodyStart && button.index < parentBodyEnd, 'the navigation button belongs to the address action group')
  const addressGate = binding(wxml.slice(parentStart, parentBodyStart), 'wx:if')
  function navigation() {
    const state = render({}, {})
    return {
      visible: !!state[addressGate] && !!state[buttonGate],
      handler: state[buttonHandler],
    }
  }
  const pin = /<home-pin-button\b([^>]*)>/.exec(wxml)
  assert.ok(pin, 'nearby details have a home shortcut action')
  const nearbyTarget = render({}, {})[binding(pin[1], 'u-p')].target
  assert.equal(nearbyTarget.kind, 'nearby')
  assert.equal(nearbyTarget.id, material.id)
  const verified = navigation()
  assert.equal(verified.visible, true, 'verified coordinates expose the actual WeChat navigation button')
  assert.equal(typeof verified.handler, 'function', 'the visible navigation button has an event handler')
  verified.handler()
  assert.equal(opened.length, 1, 'verified coordinates expose working WeChat navigation')
  assert.equal(opened[0].latitude, 23)
  assert.equal(opened[0].longitude, 113)
  material.content.locationVerified = false
  const unverified = navigation()
  assert.equal(unverified.visible, false, 'the address-verification parent hides unverified navigation')
  if (typeof unverified.handler === 'function')
    unverified.handler()
  assert.equal(opened.length, 1, 'unverified location cannot invoke navigation')
  material.content.locationVerified = true
  material.content.location = ''
  assert.equal(navigation().visible, false, 'a sparse place with no address hides navigation')
  verified.handler()
  assert.equal(opened.length, 1, 'a previously rendered button cannot navigate after the address is cleared')
  material.content.location = '合成地址'
  material.content.coordinates = undefined
  const withoutCoordinates = navigation()
  assert.equal(withoutCoordinates.visible, false, 'the actual button gate hides navigation without coordinates')
  if (typeof withoutCoordinates.handler === 'function')
    withoutCoordinates.handler()
  assert.equal(opened.length, 1, 'missing coordinates cannot invoke navigation')
  hooks.hide()
  assert.equal(timers.size, 0, 'hidden details cancel date refresh')
  hooks.show()
  assert.equal(timers.size, 1)
  hooks.unload()
  assert.equal(timers.size, 0, 'unloaded details cancel date refresh')
  scope.stop()
}

export async function verifyCampusServices(output) {
  const unexpected = (specifier) => {
    throw new Error(`Unexpected compiled service dependency: ${specifier}`)
  }
  // The cloud build only needs the author's import inputs. Supply a published
  // response for each one through the page's existing simulated transport.
  const { CAMPUS_SERVICE_INPUTS: inputs } = compiledModule(output, 'data/campus-services.js', unexpected)
  const services = Array.from(inputs, ({ input }) => ({ ...input, id: input.content.id, revision: 1, state: 'published' }))
  // Provide a number only to the simulated transport. No shipped item can dial it.
  const station = services.find(row => row.id === 'material_initial_jd-express')
  assert.equal(station.content.phone, undefined)
  station.content = { ...station.content, phone: '00000000000' }
  const { SERVICE_IMAGES: images, editorPhotoUrl } = compiledModule(output, 'utils/service-images.js', unexpected)
  for (const [key, asset] of Object.entries(images)) {
    const editorPath = editorPhotoUrl(key)
    assert.ok(editorPath.startsWith('/pages/materials/static/'), 'the editor owns its photos even before visiting services')
    const original = readFileSync(path.join(root, 'src', asset.url.slice(1)))
    for (const url of [asset.url, editorPath])
      assert.ok(readFileSync(path.join(output, url.slice(1))).equals(original), 'each package contains the original photograph')
  }
  const serviceLabels = compiledModule(output, 'data/services.js', unexpected)
  const serviceContent = compiledModule(output, 'utils/service-content.js', unexpected)
  const serviceUtils = compiledModule(output, 'utils/services.js', unexpected)
  const expectedKeys = ['campus-coffee', 'yihetang', 'campus-library', 'jd-express', 'jd-shop', 'campus-canteen', 'campus-bus-907']
  assert.deepEqual(Array.from(services, item => item.id), expectedKeys.map(key => `material_initial_${key}`), 'the compiled build contains all seven author-collected entries')
  const app = JSON.parse(readFileSync(path.join(output, 'app.json'), 'utf8'))
  const routes = [
    ...app.pages,
    ...(app.subPackages ?? app.subpackages ?? []).flatMap(({ root, pages }) => pages.map(page => `${root}/${page}`)),
  ]
  assert.ok(routes.includes('pages/services/detail'), 'service detail is registered in the actual WeChat app')
  const vue = require('vue')
  const hooks = {}
  const openedPhotos = []
  const calls = []
  const copies = []
  const copyToasts = []
  let component
  let selected
  let statusCalculations = 0
  const share = compiledModule(output, 'utils/share.js', (specifier) => {
    throw new Error(`Unexpected compiled share dependency: ${specifier}`)
  })
  const vendor = {
    ...vue,
    onLoad: fn => (hooks.load = fn),
    onShow: fn => (hooks.show = fn),
    onHide: fn => (hooks.hide = fn),
    onUnload: fn => (hooks.unload = fn),
    onShareAppMessage: fn => (hooks.share = fn),
    onShareTimeline: fn => (hooks.timeline = fn),
    e: (...args) => Object.assign({}, ...args),
    f: (items, callback) => Array.from(items || [], callback),
    o: fn => fn,
    p: props => props,
    t: value => String(value),
    _export_sfc: value => value,
    index: {
      makePhoneCall: options => calls.push(options),
      setClipboardData: (options) => {
        copies.push(options)
        options.success()
      },
      showToast: options => copyToasts.push(options),
      previewImage: () => assert.fail('packaged WeChat service photos must use the page viewer'),
    },
  }
  const materialCopy = compiledMaterialCopy(output, vendor)
  const availability = compiledMaterialAvailability(output)
  const materialDisplay = compiledMaterialDisplay(output, availability)
  const placePhotoRead = compiledModule(output, 'components/material-place-photo-read.js', (specifier) => {
    throw new Error(`Unexpected compiled place photo read dependency: ${specifier}`)
  })
  const motion = compiledModule(output, 'utils/motion.js', (specifier) => {
    if (specifier === '../common/vendor.js')
      return vendor
    return unexpected(specifier)
  })
  compiledModule(output, 'pages/services/detail.js', (specifier) => {
    if (specifier.endsWith('/common/vendor.js'))
      return vendor
    if (specifier === '../../utils/motion.js')
      return motion
    if (specifier.endsWith('/components/material-place-photo-read.js'))
      return placePhotoRead
    if (specifier.endsWith('/data/services.js'))
      return serviceLabels
    if (specifier.endsWith('/repositories/materials/availability.js'))
      return availability
    if (specifier.endsWith('/repositories/materials/discussions.js'))
      return { materialDiscussionsAvailable: false }
    if (specifier.endsWith('/repositories/materials/place-photos.js'))
      return placePhotosDisabled
    if (specifier.endsWith('/repositories/shops.js'))
      return shopsDisabled
    if (specifier.endsWith('/stores/home-preferences.js'))
      return { useHomePreferences: () => ({ refresh() {} }) }
    if (specifier.endsWith('/stores/materials.js')) {
      return { useMaterialsStore: () => ({
        backendMode: 'cloud',
        async detail(id, receive) {
          assert.equal(id, selected.id)
          receive({ state: 'published', material: selected })
        },
      }) }
    }
    if (specifier.endsWith('/utils/service-content.js'))
      return serviceContent
    if (specifier.endsWith('/utils/service-images.js'))
      return { SERVICE_IMAGES: images }
    if (specifier.endsWith('/utils/share.js'))
      return share
    if (specifier.endsWith('/utils/material-copy.js'))
      return materialCopy
    if (specifier.endsWith('/utils/material-display.js'))
      return materialDisplay
    if (specifier.endsWith('/utils/services.js')) {
      return {
        ...serviceUtils,
        openingStatus(...args) {
          statusCalculations += 1
          return serviceUtils.openingStatus(...args)
        },
      }
    }
    return unexpected(specifier)
  }, { wx: { createPage: value => (component = value) }, setInterval: () => 1, clearInterval: () => {} })
  assert.ok(component?.setup, 'the built WeChat service page registers a working setup')
  const render = component.setup()
  const wxml = readFileSync(path.join(output, 'pages/services/detail.wxml'), 'utf8')
  function expression(attributes, name) {
    const match = new RegExp(`${name}="\\{\\{\\s*([\\w$.]+)\\s*\\}\\}"`).exec(attributes)
    assert.ok(match, `service ${name} must reference actual compiled render state`)
    return match[1]
  }
  function value(state, expr, scope = {}) {
    const [first, ...rest] = expr.split('.')
    return rest.reduce((current, key) => current?.[key], Object.hasOwn(scope, first) ? scope[first] : state[first])
  }
  function openingGate(label) {
    const nested = label === '每周开放时间' ? '<view\\b[^>]*>\\s*' : ''
    const match = new RegExp(`<view\\b([^>]*)>\\s*${nested}<text\\b[^>]*>\\s*${label}\\s*</text>`).exec(wxml)
    assert.ok(match, `${label} must have an actual WXML visibility gate`)
    return expression(match[1], 'wx:if')
  }
  const homePin = /<home-pin-button\b([^>]*)>/.exec(wxml)
  assert.ok(homePin, 'service details have a home shortcut action')
  const pinField = expression(homePin[1], 'u-p')
  const nativeStatusGate = openingGate('开放安排')
  const weeklyGate = openingGate('每周开放时间')
  const phoneGate = openingGate('联系电话')
  const views = [...wxml.matchAll(/<view\b([^>]*)>/g)]
  const openingPanel = views.find(match => match[1].includes('opening-panel'))
  const texts = [...wxml.matchAll(/<text\b([^>]*)>\s*\{\{\s*([\w$.]+)\s*\}\}\s*<\/text>/g)]
  const openingText = texts.find(match => match[1].includes('opening-text'))
  assert.ok(openingPanel && openingText, 'the compiled page renders the original free-text time field')
  const buttons = [...wxml.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)]
  function button(label) {
    const matches = buttons.filter(match => match[2].replace(/<[^>]+>/g, '').replace(/\s+/g, '') === label)
    assert.equal(matches.length, 1, `the actual WXML has one ${label} button`)
    return matches[0]
  }
  const callBinding = expression(button('拨打电话')[1], 'bindtap')
  const copyBinding = expression(button('复制号码')[1], 'bindtap')
  assert.match(button('分享当前资料')[1], /open-type="share"/, 'sharing uses the native WeChat share action')
  const sectionLoop = views.find(match => match[1].includes('content-section'))
  assert.ok(sectionLoop)
  const sectionField = expression(sectionLoop[1], 'wx:for')
  const sectionName = /wx:for-item="([\w$]+)"/.exec(sectionLoop[1])?.[1]
  assert.ok(sectionName)
  const imageLoop = [...wxml.matchAll(/<block\b([^>]*)>/g)].find(match => match[1].includes(`{{${sectionName}.`))
  const photo = buttons.find(match => match[1].includes('photo-button'))
  assert.ok(imageLoop && photo, 'photos belong to actual section and image loops')
  const imageField = expression(imageLoop[1], 'wx:for')
  const imageName = /wx:for-item="([\w$]+)"/.exec(imageLoop[1])?.[1]
  const photoImage = /<image\b([^>]*)>/.exec(photo[2])
  assert.ok(imageName && photoImage)
  const photoUrl = expression(photoImage[1], 'src')
  const photoReady = expression(photoImage[1], 'bindload')
  const photoHandler = expression(photo[1], 'bindtap')
  const photoGate = expression(photo[1], 'wx:if')
  const viewerTag = /<service-photo-viewer\b([^>]*)>/.exec(wxml)
  assert.ok(viewerTag, 'the photo viewer is attached to the actual service page')
  const viewerProps = expression(viewerTag[1], 'u-p')
  const viewerUpdate = expression(viewerTag[1], 'bindupdateActiveUrl')
  const expectedUrls = ['gate3', 'yield-sign', 'bus-board'].map(key => images[key].url)
  for (const page of ['pages/services/detail', 'pages/materials/manage']) {
    const config = JSON.parse(readFileSync(path.join(output, `${page}.json`), 'utf8'))
    assert.equal(config.usingComponents['service-photo-viewer'], '../../components/ServicePhotoViewer')
  }
  for (const item of services) {
    selected = item
    assert.equal(item.content.openingHours, undefined, 'collected text does not invent precise weekday rules')
    hooks.load({ id: item.id })
    hooks.show()
    await Promise.resolve()
    const state = render({}, {})
    assert.equal(value(state, pinField).target.kind, 'service')
    assert.equal(value(state, pinField).target.id, item.id)
    assert.ok(!value(state, nativeStatusGate), `${item.id} cannot show a computed open/closed state`)
    assert.ok(!value(state, weeklyGate), `${item.id} cannot show invented weekly hours`)
    assert.equal(!!value(state, expression(openingPanel[1], 'wx:if')), !!item.content.openingText)
    if (item.content.openingText)
      assert.equal(value(state, openingText[2]), item.content.openingText, 'WeChat displays the unmodified textual time')
    assert.equal(hooks.share().path, `/pages/services/detail?id=${encodeURIComponent(item.id)}`, 'shares retain the stable material ID')
    assert.equal(hooks.share().title, item.content.name)
    assert.equal(hooks.timeline().query, `id=${encodeURIComponent(item.id)}`, 'timeline shares keep the same stable material ID')
    assert.equal(!!value(state, phoneGate), !!item.content.phone)
    if (item.content.phone) {
      assert.equal(item.content.phone, '00000000000')
      assert.equal(typeof value(state, callBinding), 'function')
      assert.equal(typeof value(state, copyBinding), 'function')
      value(state, callBinding)()
      await value(state, copyBinding)()
    }
    for (const section of value(state, sectionField)) {
      const sectionScope = { [sectionName]: section }
      for (const image of value(state, imageField, sectionScope) || []) {
        const scope = { ...sectionScope, [imageName]: image }
        assert.ok(value(state, photoGate, scope), 'the compiled photo button is visible')
        const url = value(state, photoUrl, scope)
        assert.ok(url.startsWith('/pages/services/static/'), 'the image is packaged with the service detail that displays it')
        const bytes = readFileSync(path.join(output, url.slice(1)))
        assert.ok(bytes.length > 100 && bytes[0] === 0xFF && bytes[1] === 0xD8, 'the full JPEG asset exists in the build')
        assert.equal(typeof value(state, photoHandler, scope), 'function')
        assert.equal(typeof value(state, photoReady, scope), 'function')
        value(state, photoReady, scope)()
        value(state, photoHandler, scope)()
        const openState = render({}, {})
        const props = value(openState, viewerProps)
        assert.equal(props['active-url'], url, 'the rendered viewer opens the tapped full-size image')
        assert.deepEqual(Array.from(props.urls), expectedUrls, 'the viewer keeps all original photos in order')
        openedPhotos.push(url)
        value(openState, viewerUpdate)('')
        assert.equal(value(render({}, {}), viewerProps)['active-url'], '', 'close resets the parent viewer input')
      }
    }
    hooks.hide()
  }
  assert.equal(statusCalculations, 0, 'none of the seven author-collected entries calculates a precise open/closed state')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].phoneNumber, '00000000000', 'the native phone event uses the source number')
  assert.equal(copies.length, 1)
  assert.equal(copies[0].data, '00000000000', 'the native copy event uses the source number')
  assert.equal(copies[0].showToast, true, 'WeChat owns the success notification')
  assert.equal(copyToasts.length, 0, 'the app does not stack a toast over native success')
  assert.deepEqual(openedPhotos, expectedUrls, 'each original photo opens through its compiled page binding')

  let viewer
  compiledModule(output, 'components/ServicePhotoViewer.js', (specifier) => {
    if (specifier === '../common/vendor.js')
      return vendor
    if (specifier === '../utils/motion.js')
      return motion
    return unexpected(specifier)
  }, { wx: { createComponent: value => (viewer = value) } })
  const markup = readFileSync(path.join(output, 'components/ServicePhotoViewer.wxml'), 'utf8')
  const container = /<page-container\b([^>]*)>/.exec(markup)
  const swiper = /<swiper\b([^>]*)>/.exec(markup)
  const swipeItem = /<swiper-item\b([^>]*)>/.exec(markup)
  const image = /<image\s([^>]*wx:else[^>]*)>/.exec(markup)
  const zoomImage = /<movable-view\b[^>]*>\s*<image\b([^>]*)>/.exec(markup)
  assert.ok(viewer?.setup && container && swiper && swipeItem && image && zoomImage)
  const props = vue.reactive({ urls: expectedUrls, activeUrl: expectedUrls[1] })
  const draw = viewer.setup(props, { emit(event, url) {
    assert.equal(event, 'update:activeUrl')
    props.activeUrl = url
  } })
  const renderViewer = () => draw(props, {})
  const visibility = expression(container[1], 'show')
  const current = expression(swiper[1], 'current')
  assert.equal(value(renderViewer(), expression(swiper[1], 'duration')), 180)
  const itemList = expression(swipeItem[1], 'wx:for')
  const itemName = /wx:for-item="([\w$]+)"/.exec(swipeItem[1])?.[1]
  assert.ok(itemName)
  const liveImage = expression(image[1], 'src')
  const imageError = expression(image[1], 'binderror')
  const currentImages = () => value(renderViewer(), itemList)
  function viewerTap(label) {
    const node = [...markup.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)].find(match => match[2].trim() === label)
    assert.ok(node, `viewer button ${label} compiles to WXML`)
    value(renderViewer(), expression(node[1], 'bindtap'))()
  }
  assert.equal(value(renderViewer(), visibility), true)
  assert.equal(value(renderViewer(), current), 1, 'a non-first thumbnail opens at its own index')
  assert.deepEqual(Array.from(currentImages(), item => value({}, liveImage, { [itemName]: item })), expectedUrls)
  viewerTap('下一张')
  assert.equal(props.activeUrl, expectedUrls[2])
  const session = value(renderViewer(), expression(swiper[1], 'data-session'))
  const slide = value(renderViewer(), expression(swiper[1], 'bindchange'))
  const swipe = { currentTarget: { dataset: { session } }, detail: { current: 0, source: 'touch' } }
  slide(swipe)
  assert.equal(props.activeUrl, expectedUrls[0], 'horizontal swipe changes the selected original')
  await vue.nextTick()
  const zoom = /<button\b([^>]*)>\s*\{\{\s*[\w$.]+\s*\}\}\s*<\/button>/.exec(markup)
  assert.ok(zoom && /scale-value="\{\{2\}\}"/.test(markup))
  value(renderViewer(), expression(zoom[1], 'bindtap'))()
  assert.equal(value(renderViewer(), expression(zoomImage[1], 'src')), expectedUrls[0], 'zoom uses the same full-size asset')
  value(renderViewer(), expression(zoom[1], 'bindtap'))()
  const firstPhoto = { [itemName]: currentImages()[0] }
  const dataset = {
    session: value({}, expression(image[1], 'data-session'), firstPhoto),
    photo: value({}, expression(image[1], 'data-photo'), firstPhoto),
  }
  assert.deepEqual(dataset, { session, photo: 0 })
  const reportError = value({}, imageError, firstPhoto)
  reportError({ currentTarget: { dataset } })
  assert.equal(value({}, liveImage, { [itemName]: currentImages()[0] }), undefined, 'image errors show the failure branch instead of a perpetual loading screen')
  assert.match(markup, /图片暂时无法打开/)
  value(renderViewer(), expression(container[1], 'bindbeforeleave'))()
  assert.equal(value(renderViewer(), visibility), false, 'the platform back event closes the viewer')
  await vue.nextTick()
  props.activeUrl = expectedUrls[0]
  assert.equal(value({}, liveImage, { [itemName]: currentImages()[0] }), expectedUrls[0], 'reopening retries the packaged asset')
  assert.notEqual(value(renderViewer(), expression(swiper[1], 'data-session')), session)
  slide({ ...swipe, detail: { current: 1, source: 'touch' } })
  reportError({ currentTarget: { dataset } })
  assert.equal(props.activeUrl, expectedUrls[0], 'a previous viewer swipe cannot turn the new page')
  assert.equal(value({}, liveImage, { [itemName]: currentImages()[0] }), expectedUrls[0], 'a delayed failure must not disable the new preview')
  viewerTap('关闭')
  assert.equal(value(renderViewer(), visibility), false)
}

async function main() {
  const [option, ...extra] = process.argv.slice(2)
  assert.ok(!extra.length && (option === undefined || option === '--ascii-output'), 'expected no arguments or --ascii-output')
  // Stress paths with spaces on every default run, even with an ASCII TEMP.
  const prefix = option ? 'nanyue-weixin-cloud-regression-' : 'nanyue-weixin-cloud-regression-中文 空格-'
  const output = mkdtempSync(path.join(tmpdir(), prefix))
  // unh 0.3.2 splits forwarded arguments on spaces. Use the installed Uni CLI
  // directly so it receives the complete output path and its failures propagate.
  const cli = require.resolve('@dcloudio/vite-plugin-uni/bin/uni.js')
  execFileSync(process.execPath, [cli, 'build', '-p', 'mp-weixin', '--outDir', output], {
    cwd: root,
    // Uni consults the environment before --outDir. Keep both on the fixture.
    env: { ...process.env, UNI_OUTPUT_DIR: output, VITE_COMMUNITY_BACKEND: 'cloud', VITE_CLOUDBASE_ENV_ID: syntheticEnv },
    stdio: 'inherit',
  })
  verifyTabbar(path.join(root, 'src'), output)
  verifyCompiledBackend(output, 'cloud')
  verifyDetailAsyncBindings(output)
  await verifyTransport(output)
  const calls = await verifyMaterialJourney(sdk => loadTransport(output, sdk).cloudTransport, syntheticEnv)
  console.log(`PASS: ${calls} compiled transport calls against the in-memory materials API.`)
  await verifyNearbyNavigation(output)
  await verifyCampusServices(output)
  console.log(`PASS: compiled WeChat Cloud SDK, nearby navigation, seven service details, native phone/share and bus photo previews (${output}).`)
  console.log('This isolated SDK check does not deploy or verify a real Cloud environment.')
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await main()
