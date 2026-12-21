const assert = require('node:assert/strict')
const { mkdir, writeFile } = require('node:fs/promises')
const path = require('node:path')
const process = require('node:process')
const { startPreview } = require('./serve-shops-preview.cjs')

const campusStore = 'shop_campus_demo'
const reviewText = '合成甲点评：下课后取餐，用时约六分钟。'
const firstReply = '合成乙回复一：午饭时取餐也很顺利。'
const secondReply = '合成乙回复二：周末可以提前问营业时间。'
const noticeText = '有同学回复了点评讨论。'

async function verify() {
  const [build, evidenceDirectory] = process.argv.slice(2)
  if (!build || !evidenceDirectory)
    throw new Error('用法：node scripts/verify-shops-unread-h5.cjs <H5 构建目录> <本轮证据目录>')
  const { chromium } = require(process.env.JY_PLAYWRIGHT || 'playwright')
  const evidence = path.resolve(evidenceDirectory)
  await mkdir(evidence, { recursive: true })
  const { server, url: origin } = await startPreview(build)
  const results = []
  const pageErrors = []
  let injected = 0
  let browser
  let page
  try {
    browser = await chromium.launch({ headless: true, executablePath: process.env.JY_TEST_CHROME || process.env.JY_CHROMIUM || undefined })
    page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
    page.setDefaultTimeout(13_000)
    page.on('pageerror', error => pageErrors.push(error.message))
    let failUnreadRead = false
    await page.route('**/*', async (route) => {
      const request = route.request()
      const url = request.url()
      if (!url.startsWith(`${origin}/`) && !/^(?:blob:|data:)/.test(url))
        return route.abort()
      if (failUnreadRead && url === `${origin}/__shops/api` && request.method() === 'POST') {
        const input = request.postDataJSON()
        if (input.actor === 'a' && input.input?.op === 'listNotifications' && input.input.limit === 1) {
          injected++
          return route.fulfill({
            status: 200,
            headers: { 'x-shop-test-failure': '1' },
            json: { ok: false, error: { code: 'UNAVAILABLE', message: '合成读取故障' } },
          })
        }
      }
      return route.continue()
    })

    const active = () => page.locator('uni-page:visible').last()
    const text = label => active().getByText(label, { exact: true }).filter({ visible: true }).first()
    const button = label => active().locator('uni-button:visible, button:visible').filter({ hasText: new RegExp(`^\\s*${label}\\s*$`) }).first()
    const field = label => active().locator(`[aria-label="${label}"] textarea:visible, textarea[aria-label="${label}"]:visible`).first()
    const tab = label => page.locator('.uni-tabbar__item:visible').filter({ hasText: new RegExp(`^${label}$`) }).first()
    const waitPage = route => page.waitForURL(url => url.hash.split('?')[0] === `#/pages/${route}`)
    const unreadRows = () => active().locator('.shop-inbox .shop-notice:has(.shop-notice-unread)')

    async function capture(step) {
      const file = `${step}.png`
      await page.screenshot({ path: path.join(evidence, file) })
      results.push({ step, route: new URL(page.url()).hash, screenshot: file })
      console.log('PASS', step)
    }

    async function selectActor(actor) {
      const control = button(actor)
      await control.click()
      await control.and(active().locator('[aria-pressed="true"]')).waitFor({ state: 'visible' })
    }

    async function selectTab(label, route) {
      await tab(label).click()
      await waitPage(route)
    }

    async function back(route) {
      await page.goBack()
      await waitPage(route)
    }

    async function assertDots(count) {
      const state = count ? 'visible' : 'hidden'
      const label = count ? `我的消息，${count} 条未读` : '我的消息'
      const inbox = active().locator(`[aria-label="${label}"]:visible`).first()
      await inbox.waitFor({ state: 'visible' })
      await inbox.locator('.inbox-dot').waitFor({ state })
      const myTab = tab('我的')
      await myTab.waitFor({ state: 'visible' })
      await myTab.locator('.uni-tabbar__reddot').waitFor({ state })
      assert.equal(await myTab.locator('.uni-tabbar__badge:visible').count(), 0, '底栏应展示实心圆点')
    }

    async function openInbox() {
      await active().locator('uni-button.inbox-entry, button.inbox-entry').filter({ hasText: '我的消息' }).click()
      await waitPage('messages')
    }

    async function openNotice(notice, expectedReply) {
      assert.match(await notice.textContent(), /合成同学乙/)
      assert.match(await notice.textContent(), new RegExp(noticeText))
      await notice.click()
      await page.waitForURL((url) => {
        const [route, query] = url.hash.split('?')
        const params = new URLSearchParams(query)
        return route === '#/pages/shops/detail' && params.get('id') === campusStore && params.get('reviewId') && params.get('replyId')
      })
      await active().locator('.reply.highlighted:visible').filter({ hasText: expectedReply }).waitFor()
      await text(reviewText).waitFor()
      return new URLSearchParams(new URL(page.url()).hash.split('?')[1])
    }

    await page.goto(`${origin}/#/pages/shops/detail?id=${campusStore}`, { waitUntil: 'domcontentloaded' })
    await selectActor('合成甲')
    await button('写评价').click()
    await button('5 分').click()
    await field('评价正文').fill(reviewText)
    await button('提交审核').click()
    await text(reviewText).waitFor()
    await button('分享到校园墙').click()
    await text('已分享到校园墙。').waitFor()
    await selectActor('合成乙')
    await page.goto(`${origin}/#/pages/campus`, { waitUntil: 'domcontentloaded' })
    const wall = () => active().locator('.shop-wall-share:visible').filter({ hasText: reviewText }).first()
    await wall().click()
    await waitPage('shops/detail')
    const review = active().locator('[id^="shop-review-"]:visible').filter({ hasText: reviewText }).first()
    const discussion = review.getByText('查看讨论', { exact: true })
    if (await discussion.isVisible())
      await discussion.click()
    for (const reply of [firstReply, secondReply]) {
      await field('讨论回复').fill(reply)
      await button('发送回复').click()
      await text(reply).waitFor()
    }
    await capture('01-乙从墙上原评价发送两条回复')

    await selectActor('合成甲')
    await back('campus')
    await selectTab('我的', 'profile')
    await assertDots(2)
    await capture('02-甲的底栏与我的消息同时亮点')
    await openInbox()
    await unreadRows().nth(1).waitFor()
    assert.equal(await unreadRows().count(), 2)
    const newest = await openNotice(unreadRows().first(), secondReply)
    await capture('03-通知定位第二条回复')
    await back('messages')
    await unreadRows().first().waitFor()
    assert.equal(await unreadRows().count(), 1)
    await back('profile')
    await assertDots(1)
    await capture('04-读一条后另一个未读保留圆点')

    await selectTab('校园', 'campus')
    failUnreadRead = true
    const intercepted = page.waitForResponse(response => response.headers()['x-shop-test-failure'] === '1')
    await selectTab('我的', 'profile')
    await (await intercepted).finished()
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.ok(injected > 0)
    await assertDots(1)
    failUnreadRead = false
    await capture('05-读取故障保留上次已知圆点')

    await openInbox()
    await openNotice(active().locator('.shop-inbox .shop-notice:not(:has(.shop-notice-unread))').first(), secondReply)
    await selectActor('访客')
    await back('messages')
    await active().locator('.shop-inbox .shop-notice').first().waitFor({ state: 'hidden' })
    await back('profile')
    await assertDots(0)
    await capture('06-切换访客清掉上一账号的圆点')

    await selectTab('校园', 'campus')
    await wall().click()
    await waitPage('shops/detail')
    await selectActor('合成甲')
    await back('campus')
    await selectTab('我的', 'profile')
    await assertDots(1)
    await openInbox()
    const remaining = await openNotice(unreadRows().first(), firstReply)
    assert.equal(remaining.get('reviewId'), newest.get('reviewId'))
    assert.notEqual(remaining.get('replyId'), newest.get('replyId'))
    await capture('07-恢复甲并回跳剩余那条回复')
    await back('messages')
    await active().locator('.shop-inbox .shop-notice').nth(1).waitFor()
    await unreadRows().first().waitFor({ state: 'hidden' })
    await back('profile')
    await assertDots(0)
    await capture('08-两条已读后两个圆点一起收起')
    assert.deepEqual(pageErrors, [])
  }
  catch (error) {
    if (page) {
      console.error((await page.locator('body').textContent().catch(() => '') || '').slice(0, 2600))
      await page.screenshot({ path: path.join(evidence, '失败现场.png') }).catch(() => {})
    }
    throw error
  }
  finally {
    await writeFile(path.join(evidence, '探店未读H5验收.json'), `${JSON.stringify({ synthetic: true, passed: results.length, injected, pageErrors, results }, null, 2)}\n`)
    await browser?.close()
    server.close()
  }
}

verify().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
