const assert = require('node:assert/strict')
const { mkdir, writeFile } = require('node:fs/promises')
const path = require('node:path')
const process = require('node:process')
const { setTimeout: wait } = require('node:timers/promises')
const { userKey } = require('../cloudfunctions/communityApi/lib/auth')
const { startPreview } = require('./serve-shops-preview.cjs')

const storeId = 'shop_campus_demo'
const reviewCount = 31
const pageSize = 12
const reviewPrefix = 'shop-review-'
const replyText = '合成旧点评的讨论回复，供回跳核验。'
const injectedError = '合成续页读取故障，请重试。'

async function seedReviews({ api, db }) {
  async function call(openid, input) {
    const result = await api({ action: 'shops', input }, openid)
    assert.equal(result.ok, true, JSON.stringify({ op: input.op, error: result.error }))
    return result.data
  }
  const reviews = []
  for (let index = 0; index < reviewCount; index++) {
    const label = String(index + 1).padStart(2, '0')
    const openid = `shop-capacity-fixture-${label}`
    await db.set('users', userKey(openid), {
      openid,
      publicUserId: `shop_capacity_fixture_${label}`,
      displayName: `合成同学 ${label}`,
      role: 'user',
    })
    // Advance the fixture's publication times so recent and old scores form distinct pages.
    const previous = reviews.at(-1)?.publishedAt
    if (previous !== undefined)
      await wait(2)
    const score = index < reviewCount - pageSize ? 3 : 5
    const content = `容量验收合成点评 ${label}`
    const row = await call(openid, { op: 'submit', storeId, requestId: `shop_capacity_submit_${label}`, expectedRevision: 0, score, content })
    assert.equal(row.status, 'public')
    assert.equal(row.score, score)
    assert.equal(row.content, content)
    assert.ok(Number.isFinite(row.publishedAt) && (previous === undefined || row.publishedAt > previous))
    reviews.push(row)
  }
  const first = reviews[0]
  const latest = reviews.at(-1)
  const reply = await call('shop-preview-b', { op: 'reply', reviewId: first.id, expectedPublicRevision: first.publicRevision, requestId: 'shop_capacity_reply', content: replyText })
  assert.equal(reply.content, replyText)
  async function withdrawLatest() {
    const withdrawn = await call(`shop-capacity-fixture-${reviewCount}`, { op: 'withdraw', reviewId: latest.id, expectedRevision: latest.revision, requestId: 'shop_capacity_withdraw' })
    assert.equal(withdrawn.status, 'withdrawn')
  }
  return { reviews: reviews.reverse(), targetReview: first, targetReply: reply, withdrawLatest }
}

async function verify() {
  const [build, evidenceDirectory] = process.argv.slice(2)
  if (!build || !evidenceDirectory)
    throw new Error('用法：node scripts/verify-shop-capacity-h5.cjs <H5 构建目录> <本轮证据目录>')
  const { chromium } = require(process.env.JY_PLAYWRIGHT || 'playwright')
  const evidence = path.resolve(evidenceDirectory)
  await mkdir(evidence, { recursive: true })

  let fixture
  const { server, url: origin } = await startPreview(build, 0, async (ports) => {
    fixture = await seedReviews(ports)
  })
  const { reviews, targetReview, targetReply, withdrawLatest } = fixture
  const average = (reviews.reduce((total, row) => total + row.score, 0) / reviewCount).toFixed(1)
  assert.notEqual(average, '5.0', '首屏的分数应与整店均分不同')
  const expectedIds = reviews.map(row => row.id)
  const results = []
  const failures = []
  const continuationRequests = []
  let browser
  let page
  try {
    browser = await chromium.launch({ headless: true, executablePath: process.env.JY_TEST_CHROME || process.env.JY_CHROMIUM || undefined })
    page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
    page.setDefaultTimeout(13_000)
    page.on('pageerror', error => failures.push(error.message))
    await page.route('**/*', async (route) => {
      const request = route.request()
      const url = request.url()
      if (!url.startsWith(`${origin}/`) && !/^(?:blob:|data:)/.test(url))
        return route.abort()
      if (url === `${origin}/__shops/api` && request.method() === 'POST') {
        const input = request.postDataJSON()?.input
        if (input?.op === 'getStore' && input.storeId === storeId && typeof input.cursor === 'string') {
          continuationRequests.push({ cursor: input.cursor, limit: input.limit })
          if (continuationRequests.length === 1) {
            return route.fulfill({
              status: 200,
              json: { ok: false, error: { code: 'UNAVAILABLE', message: injectedError } },
            })
          }
        }
      }
      return route.continue()
    })

    const active = () => page.locator('uni-page:visible').last()
    const text = label => active().getByText(label, { exact: true }).filter({ visible: true }).first()
    const button = label => active().locator('uni-button:visible, button:visible').filter({ hasText: new RegExp(`^\\s*${label}\\s*$`) }).first()
    const cards = () => active().locator(`[id^="${reviewPrefix}"]:visible`)
    async function assertCards(ids) {
      await cards().nth(ids.length - 1).waitFor()
      const actual = await cards().evaluateAll((elements, prefix) => elements.map(node => node.id.slice(prefix.length)), reviewPrefix)
      assert.deepEqual(actual, ids)
      assert.equal(new Set(actual).size, actual.length)
    }
    async function assertRating(count = reviewCount, score = average) {
      await text(`${count} 人评价`).waitFor()
      assert.equal((await active().locator('.rating:visible').textContent()).trim(), `${score} 分`)
    }
    async function capture(step, visibleCards, rating = { count: reviewCount, average: Number(average) }) {
      const screenshot = `${step}.png`
      await page.screenshot({ path: path.join(evidence, screenshot) })
      results.push({ step, visibleCards, rating, screenshot })
      console.log('PASS', step)
    }

    const detail = `${origin}/#/pages/shops/detail?id=${storeId}`
    await page.goto(detail, { waitUntil: 'domcontentloaded' })
    await assertRating()
    await assertCards(expectedIds.slice(0, pageSize))
    await capture('01-首屏显示整店人数和均分', pageSize)

    await button('加载更多评价').click()
    await text(injectedError).waitFor()
    await button('重试加载更多').waitFor()
    await assertRating()
    await assertCards(expectedIds.slice(0, pageSize))
    assert.equal(continuationRequests.length, 1)
    await capture('02-续页失败保留原十二条', pageSize)

    await button('重试加载更多').click()
    await assertCards(expectedIds.slice(0, pageSize * 2))
    await assertRating()
    await button('加载更多评价').waitFor()
    assert.deepEqual(continuationRequests[1], continuationRequests[0])
    await capture('03-同一游标重试成功', pageSize * 2)

    await button('加载更多评价').click()
    await assertCards(expectedIds)
    await assertRating()
    await button('加载更多评价').waitFor({ state: 'hidden' })
    assert.equal(continuationRequests.length, 3)
    assert.ok(continuationRequests.every(request => request.limit === pageSize))
    assert.notEqual(continuationRequests[2].cursor, continuationRequests[1].cursor)
    await capture('04-第二次续页到末尾且无重复', reviewCount)

    await page.goto('about:blank')
    await page.goto(`${detail}&reviewId=${encodeURIComponent(targetReview.id)}&replyId=${encodeURIComponent(targetReply.id)}`, { waitUntil: 'domcontentloaded' })
    const target = active().locator(`[id="${reviewPrefix}${targetReview.id}"]:visible`)
    await target.locator('.reply.highlighted:visible').filter({ hasText: replyText }).waitFor()
    await assertCards([targetReview.id, ...expectedIds.slice(0, pageSize)])
    await assertRating()
    await capture('05-旧评价和回复从深链直接定位', pageSize + 1)

    await page.goto('about:blank')
    await page.goto(detail, { waitUntil: 'domcontentloaded' })
    await assertCards(expectedIds.slice(0, pageSize))
    await assertRating()
    await withdrawLatest()
    const stalePage = page.waitForResponse((response) => {
      const request = response.request()
      return response.url() === `${origin}/__shops/api` && request.method() === 'POST'
        && request.postDataJSON()?.input?.cursor === continuationRequests[0].cursor
    })
    await button('加载更多评价').click()
    assert.equal((await (await stalePage).json()).error.code, 'CONFLICT')
    await button('评价有更新，重新加载').waitFor()
    await cards().first().waitFor({ state: 'hidden' })
    await text(`${reviewCount} 人评价`).waitFor({ state: 'hidden' })
    await active().locator('.rating:visible').waitFor({ state: 'hidden' })
    assert.equal(await text('还没有公开评价。').count(), 0)
    assert.deepEqual(continuationRequests[3], continuationRequests[0])
    await capture('06-真实撤评使旧游标失效并收起旧评价', 0, null)

    await button('评价有更新，重新加载').click()
    const remaining = reviews.slice(1)
    const refreshedAverage = (remaining.reduce((sum, row) => sum + row.score, 0) / remaining.length).toFixed(1)
    await assertRating(remaining.length, refreshedAverage)
    await assertCards(expectedIds.slice(1, pageSize + 1))
    await capture('07-重新加载后显示三十人及新评分', pageSize, { count: remaining.length, average: Number(refreshedAverage) })
    assert.deepEqual(failures, [])
  }
  catch (error) {
    if (page)
      await page.screenshot({ path: path.join(evidence, '失败现场.png') }).catch(() => {})
    throw error
  }
  finally {
    await browser?.close()
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    await writeFile(path.join(evidence, '探店容量H5验收.json'), `${JSON.stringify({ synthetic: true, reviewCount, pageSize, passed: results.length, continuationRequests, pageErrors: failures, results }, null, 2)}\n`)
  }
}

verify().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
