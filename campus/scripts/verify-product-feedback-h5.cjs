const assert = require('node:assert/strict')
const { Buffer } = require('node:buffer')
const fs = require('node:fs/promises')
const http = require('node:http')
const path = require('node:path')
const process = require('node:process')

async function main() {
  const [build, playwright, destination] = process.argv.slice(2)
  if (!build || !playwright || !destination)
    throw new Error('Usage: node scripts/verify-product-feedback-h5.cjs <H5 build> <playwright-core directory> <new evidence directory>')
  const root = path.resolve(build)
  const evidence = path.resolve(destination)
  const { chromium } = require(path.resolve(playwright))
  await fs.mkdir(evidence)
  const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' }
  const server = http.createServer(async (request, response) => {
    try {
      const route = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname)
      const file = path.resolve(root, route === '/' ? 'index.html' : `.${route}`)
      if (!file.startsWith(root + path.sep)) {
        response.writeHead(404).end()
        return
      }
      const content = await fs.readFile(file)
      response.setHeader('Content-Type', mime[path.extname(file)] || 'application/octet-stream')
      response.end(content)
    }
    catch {
      response.writeHead(404).end()
    }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  let browser
  const results = []
  const errors = []
  try {
    browser = await chromium.launch({ headless: true, executablePath: process.env.JY_CHROMIUM })
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
    page.setDefaultTimeout(10_000)
    page.on('pageerror', error => errors.push(error.message))
    const origin = `http://127.0.0.1:${server.address().port}`
    await page.route('**/*', (route) => {
      const url = route.request().url()
      return (url.startsWith(`${origin}/`) || /^(?:blob:|data:)/.test(url)) ? route.continue() : route.abort()
    })
    const active = () => page.locator('uni-page:visible').last()
    const control = label => active().locator('uni-button:visible, button:visible').filter({ hasText: new RegExp(`^\\s*${label}\\s*$`) }).first()
    const waitText = label => active().getByText(label, { exact: true }).first().waitFor({ state: 'visible' })
    async function capture(step) {
      const file = `${step}.png`
      await page.screenshot({ path: path.join(evidence, file) })
      results.push({ step, route: new URL(page.url()).hash, screenshot: file })
    }
    async function openFeedback() {
      await control('意见反馈').click()
      await page.waitForURL('**/#/pages/feedback/index')
      await waitText('写反馈')
    }
    async function chooseScreenshots() {
      const colors = ['#5e3d8c', '#337d72', '#be694c']
      const images = await page.evaluate((palette) => {
        return palette.map((color, index) => {
          const canvas = document.createElement('canvas')
          canvas.width = 240
          canvas.height = 400
          const ctx = canvas.getContext('2d')
          ctx.fillStyle = color
          ctx.fillRect(0, 0, 240, 400)
          ctx.font = '24px sans-serif'
          ctx.fillStyle = 'white'
          ctx.fillText(`TEST ${index + 1}`, 22, 46)
          return canvas.toDataURL('image/png').split(',')[1]
        })
      }, colors)
      const add = control('添加截图 0/3')
      const [picked, tapped] = await Promise.allSettled([page.waitForEvent('filechooser', { timeout: 6000 }), add.click()])
      if (tapped.status === 'rejected' || picked.status === 'rejected') {
        await page.screenshot({ path: path.join(evidence, 'selection-failure.png') })
        const details = { controls: await active().locator('.feedback-pictures').evaluateAll(items => items.map(item => item.outerHTML)), fileInputs: await page.locator('input[type=file]').count() }
        throw new Error(JSON.stringify(details), { cause: tapped.status === 'rejected' ? tapped.reason : picked.reason })
      }
      await picked.value.setFiles(images.map((base64, index) => ({ name: `feedback-${index + 1}.png`, mimeType: 'image/png', buffer: Buffer.from(base64, 'base64') })))
      await waitText('添加截图 3/3')
      assert.equal(await active().locator('uni-image:visible img').count() >= 3, true)
    }

    await page.goto(origin)
    const guide = page.locator('.first-guide-action:visible').first()
    if (await guide.count())
      await guide.click()
    await page.locator('.uni-tabbar__item:visible').filter({ hasText: /^我的$/ }).first().click()
    await page.waitForURL('**/#/pages/profile')
    await openFeedback()
    await control('使用故障').click()
    await active().locator('textarea').first().fill('合成甲反馈：校历切换时希望保留选中日期。')
    await active().locator('input').first().fill('student-a@example.invalid')
    await chooseScreenshots()
    await capture('01-学生填写与三张截图')
    await control('提交反馈').click()
    await waitText('已收到你的意见反馈。')
    await waitText('合成甲反馈：校历切换时希望保留选中日期。')
    await capture('02-学生收到回执')

    await control('同学乙').click()
    await control('我的反馈').click()
    await waitText('还没有提交过反馈')
    assert.equal(await active().getByText('合成甲反馈：校历切换时希望保留选中日期。', { exact: true }).count(), 0)
    await capture('03-同学乙收件隔离')
    await control('写反馈').click()
    await active().locator('textarea').first().fill('合成乙反馈：搜索结果建议加地点。')
    await control('提交反馈').click()
    await waitText('已收到你的意见反馈。')

    await control('维护者').click()
    await waitText('处理队列')
    const queue = active().locator('.entry').filter({ hasText: '***' }).first()
    await queue.waitFor()
    assert.doesNotMatch(await active().textContent(), /student-a@example\.invalid|合成甲反馈/)
    await capture('04-维护者队列仅显示掩码')
    await queue.locator('uni-button, button').filter({ hasText: '认领并查看' }).first().click()
    await waitText('合成甲反馈：校历切换时希望保留选中日期。')
    await active().locator('textarea').first().fill('合成处理回复：已记录校历返回位置的建议。')
    await control('保存处理结果').click()
    await waitText('处理结果已保存。')
    await capture('05-维护者回复')

    await control('同学甲').click()
    await page.goBack()
    await page.waitForURL('**/#/pages/profile')
    await active().locator('.inbox-dot').waitFor({ state: 'visible' })
    await capture('06-我的消息红点')
    await active().locator('uni-button.inbox-entry, button.inbox-entry').filter({ hasText: '我的消息' }).click()
    await page.waitForURL('**/#/pages/messages')
    await waitText('你的意见反馈有新回复。')
    assert.doesNotMatch(await active().textContent(), /合成处理回复|student-a@example\.invalid/)
    await capture('07-站内消息只显示通用提示')
    await waitText('全部已读')
    assert.equal(await active().locator('.notice.unread').count(), 0)
    await page.goBack()
    await page.waitForURL('**/#/pages/profile')
    await active().locator('.inbox-dot').waitFor({ state: 'hidden' })
    await capture('08-收件已读后红点消失')
    await active().locator('uni-button.inbox-entry, button.inbox-entry').filter({ hasText: '我的消息' }).click()
    await page.waitForURL('**/#/pages/messages')
    await active().getByText('你的意见反馈有新回复。', { exact: true }).first().click()
    await page.waitForURL(url => url.hash.startsWith('#/pages/feedback/index?id='))
    await waitText('合成处理回复：已记录校历返回位置的建议。')
    await active().locator('.feedback-pictures .photo').last().waitFor()
    await page.waitForFunction(() => Array.from(document.querySelectorAll('uni-page:not([style*="display: none"]) .feedback-pictures .photo img')).some(img => img.complete && img.naturalWidth > 0))
    await capture('09-消息回到原反馈与回复')
    await active().locator('textarea').first().fill('学生甲补充：返回首页再进入时也可复现。')
    await control('提交补充').click()
    await waitText('补充说明已收到。')
    await waitText('学生甲补充：返回首页再进入时也可复现。')
    await capture('10-追加保存在同一单')

    const privateUrl = page.url()
    await control('同学乙').click()
    const directRoute = `${new URL(privateUrl).hash}&recheck=1`
    await page.evaluate((hash) => {
      window.location.hash = hash
    }, directRoute)
    await page.waitForURL(url => url.hash.endsWith('&recheck=1'))
    await active().locator('.feedback-page .error').first().waitFor()
    assert.doesNotMatch(await active().textContent(), /合成甲反馈|合成处理回复|student-a@example\.invalid/)
    await capture('11-同学乙直接打开编号仍无权读取')
    assert.deepEqual(errors, [])
  }
  finally {
    await fs.writeFile(path.join(evidence, 'result.json'), JSON.stringify({ results, errors }, null, 2))
    await browser?.close()
    server.close()
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
