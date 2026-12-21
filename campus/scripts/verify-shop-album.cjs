const assert = require('node:assert/strict')
const { Buffer } = require('node:buffer')
const { mkdir, writeFile } = require('node:fs/promises')
const { createRequire } = require('node:module')
const path = require('node:path')
const process = require('node:process')

const { chromium } = require(process.env.JY_PLAYWRIGHT || 'playwright')
const { startPreview } = require('./serve-shops-preview.cjs')

const cloudRequire = createRequire(path.resolve(__dirname, '../cloudfunctions/communityApi/package.json'))
const { PNG } = cloudRequire('pngjs')
const jpeg = cloudRequire('jpeg-js')
const output = path.resolve(process.argv[3] || '.')
const storeId = 'shop_campus_demo'

async function verify() {
  await mkdir(output, { recursive: true })
  const { server, url } = await startPreview(process.argv[2])
  const browser = await chromium.launch({ headless: true, executablePath: process.env.JY_TEST_CHROME || undefined })
  const checks = []
  const check = (name, value) => {
    assert.ok(value, name)
    checks.push(name)
  }
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
    page.setDefaultTimeout(12000)
    const visible = name => page.getByText(name, { exact: true }).filter({ visible: true }).first()
    const click = name => visible(name).click()
    const open = async () => {
      await page.goto('about:blank')
      await page.goto(`${url}/#/pages/shops/detail?id=${storeId}`)
      await visible('合成甲').waitFor()
    }
    const api = (requestPath, data) => page.request.post(url + requestPath, { headers: { Origin: url }, data: { action: 'shops', ...data } })
    const fixture = (name, blue) => {
      const png = new PNG({ width: 53, height: 37 })
      for (let i = 0; i < png.data.length; i += 4) {
        png.data[i] = blue ? 16 : 192
        png.data[i + 1] = 64
        png.data[i + 2] = blue ? 184 : 10
        png.data[i + 3] = 255
      }
      return { name, mimeType: blue ? 'image/png' : 'image/jpeg', buffer: blue ? PNG.sync.write(png) : Buffer.from(jpeg.encode(png, 85).data) }
    }
    await open()
    await click('合成甲')
    await click('写评价')
    await click('5 分')
    await page.locator('[aria-label="评价正文"] textarea:visible, textarea[aria-label="评价正文"]:visible').fill('本机相册实点：使用自己选择的两张图片。')
    const picked = page.waitForEvent('filechooser')
    await click('添加照片')
    await (await picked).setFiles([fixture('local-blue.png', true), fixture('local-red.jpg', false)])
    await visible('2/3 张').waitFor()
    check('原生文件选择器一次选入 PNG 与 JPEG 并出现两张草稿缩略图', await page.locator('.draft-image image,.draft-image uni-image').count() === 2)
    await page.screenshot({ path: path.join(output, '01-相册选图.png') })
    await click('提交审核')
    await visible('我的评价审核中。').waitFor()
    await open()
    await click('编辑我的评价')
    await visible('2/3 张').waitFor()
    const ownImage = page.locator('.draft-image img').first()
    await ownImage.waitFor({ state: 'attached' })
    const ownSrc = new URL(await ownImage.getAttribute('src'), url).href
    check('作者重开候审点评后两张照片仍在草稿且本人可预览', (await page.request.get(ownSrc)).status() === 200)
    await page.locator('[aria-label="评价正文"] textarea:visible, textarea[aria-label="评价正文"]:visible').fill('本机相册实点：修改文字后两张图片仍在。')
    await click('提交审核')
    await visible('我的评价审核中。').waitFor()
    check('更新审核版本后本人的旧读票立即失效', (await page.request.get(ownSrc)).status() === 404)
    await click('合成乙')
    await visible('0 人评价').waitFor()
    check('另一账号在审核前看不到照片', await page.locator('.photo:visible').count() === 0)
    await click('合成负责人')
    await click('点评管理')
    await click('查看 2 张待审照片')
    const pendingImage = page.locator('.pending-photo img').first()
    await pendingImage.waitFor({ state: 'attached' })
    const privateSrc = await pendingImage.getAttribute('src')
    check('负责人可取本审核版本照片', (await page.request.get(new URL(privateSrc, url).href)).status() === 200)
    await page.screenshot({ path: path.join(output, '02-负责人查看待审图.png') })
    await click('通过')
    await visible('审核通过。').waitFor()
    check('审核结束后私有审核地址立即失效', (await page.request.get(new URL(privateSrc, url).href)).status() === 404)
    await open()
    await click('合成乙')
    await visible('1 人评价').waitFor()
    const buttons = page.locator('.photo:visible')
    await buttons.first().waitFor()
    check('乙看到两张审核通过的公开照片', await buttons.count() === 2)
    const publicSrc = new URL(await buttons.first().locator('img').getAttribute('src'), url)
    const reviewId = publicSrc.searchParams.get('reviewId')
    const token = publicSrc.pathname.split('/').at(-1)
    const forbidden = await api('/__shops/pending-photo', { actor: 'b', reviewId, revision: 2, index: 0, own: true, storeId })
    check('普通账号无法获取审核图读票', forbidden.status() === 404)
    const stolen = await api('/__shops/api', { actor: 'b', input: { op: 'submit', requestId: 'stolen-album-test', storeId, score: 5, content: '合成归属校验', expectedRevision: 0, photos: [token] } })
    check('其他账号复制照片令牌不能冒用', (await stolen.json()).error?.code === 'INVALID_INPUT')
    const wrongShop = await api('/__shops/api', { actor: 'a', input: { op: 'submit', requestId: 'other-store-album-test', storeId: 'shop_nearby_demo', score: 5, content: '合成归属校验', expectedRevision: 0, photos: [token] } })
    check('照片令牌不能跨店提交', (await wrongShop.json()).error?.code === 'INVALID_INPUT')
    check('公开地址返回可解码的实际像素', jpeg.decode(await (await page.request.get(publicSrc.href)).body()).width === 53)
    await buttons.first().click()
    await page.locator('#u-a-p uni-swiper:visible').waitFor()
    await page.screenshot({ path: path.join(output, '03-公开大图.png') })
    check('实点公开图片打开可滑动的两张大图', await page.locator('#u-a-p uni-swiper-item').count() >= 2)
    await open()
    await click('合成甲')
    await click('我的评价')
    await click('撤回评价')
    await click('确定')
    await visible('已撤回评价。').waitFor()
    check('撤评后旧图片地址返回 404', (await page.request.get(publicSrc.href)).status() === 404)
    await open()
    await click('合成乙')
    await visible('0 人评价').waitFor()
    check('乙重开后门店没有公开照片', await page.locator('.photo:visible').count() === 0)
    await writeFile(path.join(output, '相册实点.json'), JSON.stringify({ checks, count: checks.length, browser: browser.version(), platform: 'H5 localhost', files: ['synthetic PNG', 'synthetic JPEG'] }, null, 2))
    console.log(checks.join('\n'))
  }
  finally {
    await browser.close()
    await new Promise(resolve => server.close(resolve))
  }
}
verify().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
