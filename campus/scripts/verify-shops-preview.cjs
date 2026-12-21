const assert = require('node:assert/strict')
const { mkdir, writeFile } = require('node:fs/promises')
const path = require('node:path')
const process = require('node:process')

const { chromium } = require(process.env.JY_PLAYWRIGHT || 'playwright')
const { startPreview } = require('./serve-shops-preview.cjs')

const evidence = path.resolve(process.argv[3] || '.')
const campusStore = 'shop_campus_demo'
const branchStore = 'shop_nearby_demo'
const note = '合成体验：饭堂取餐用时约六分钟。'
const replyText = '合成回复：午后到店也很方便。'
const reportText = '合成举报：验证负责人处理与申诉。'
const outcomes = []
const snapshot = file => path.join(evidence, `${file}.png`)

async function verify() {
  await mkdir(evidence, { recursive: true })
  const { server, url } = await startPreview(process.argv[2])
  let browser
  let page
  try {
    browser = await chromium.launch({ headless: true, executablePath: process.env.JY_TEST_CHROME || undefined })
    page = await browser.newPage({ viewport: { width: 390, height: 844 } })
    page.setDefaultTimeout(13000)
    const route = async (name) => {
      await page.goto('about:blank')
      await page.goto(`${url}/#/pages/${name}`, { waitUntil: 'domcontentloaded' })
    }
    const button = name => page.locator(`[aria-label="${name}"]:visible`).or(page.getByText(name, { exact: true }).filter({ visible: true })).first()
    const text = name => page.getByText(name, { exact: true }).filter({ visible: true }).first()
    const field = name => page.locator(`[aria-label="${name}"] textarea:visible, textarea[aria-label="${name}"]:visible`)
    const wait = name => text(name).waitFor()
    const select = name => button(name).click()
    const detail = (store = campusStore) => route(`shops/detail?id=${store}`)
    const pass = (check, details) => {
      outcomes.push({ check, details })
      console.log('PASS', check, details)
    }
    const account = async (actor) => {
      await select(actor)
      await button(actor).waitFor()
    }
    const submit = async (score, content, photo) => {
      await select('写评价')
      await select(`${score} 分`)
      await field('评价正文').fill(content)
      if (photo)
        await select(photo)
      await select('提交审核')
      await wait('评价已提交。')
    }

    await route('services/index')
    await select('校内店铺')
    await wait('青禾饭铺 · 校内档口')
    await route('services/detail?id=material_initial_shop_preview_campus')
    await page.waitForURL(`**/pages/shops/detail?id=${campusStore}`)
    await route('nearby/detail?id=preview_shop_campus_alias')
    await page.waitForURL(`**/pages/shops/detail?id=${campusStore}`)
    await route('services/detail?id=material_initial_shop_preview_study')
    await wait('合成安静自习区')
    assert.equal(await button('写评价').count(), 0)
    pass('旧入口与普通服务', '校内和周边旧材料链接归到同一门店，普通自习区留在资料页')

    await detail()
    await account('访客')
    await wait('0 人评价')
    assert.equal(await button('写评价').count(), 0)
    await account('合成甲')
    await submit(5, note, '合成图 A')
    await wait('0 人评价')
    assert.equal(await button('查看评价图片').count(), 0)
    await account('合成负责人')
    await select('点评管理')
    await wait('合成审核')
    await wait('查看 1 张待审照片')
    await select('通过')
    await wait('审核通过。')
    await detail()
    await account('合成甲')
    await wait('1 人评价')
    await wait(note)
    const photoButton = button('查看评价图片')
    await photoButton.waitFor()
    const reviewId = (await photoButton.locator('xpath=ancestor::*[starts-with(@id,"shop-review-")][1]').getAttribute('id')).slice('shop-review-'.length)
    const photoUrl = new URL(`/__shops/photo/shop_demo_blue?storeId=${campusStore}&reviewId=${reviewId}`, url)
    assert.equal((await page.request.get(photoUrl.href)).status(), 200)
    await photoButton.click()
    await page.screenshot({ path: snapshot('合成图查看') })
    await page.reload({ waitUntil: 'domcontentloaded' })
    pass('图评审核与图片读权限', '未审核不展示，负责人审核后可通过图库打开合成图')

    await detail()
    await account('合成乙')
    await submit(4, '合成体验：适合下课后顺路。')
    await wait('2 人评价')
    assert.equal(await text('4.5 分').count(), 0)
    await account('合成丙')
    await submit(3, '合成体验：周末座位较宽松。')
    await wait('3 人评价')
    await wait('4.0 分')
    await detail(branchStore)
    await wait('0 人评价')
    pass('计分和分店隔离', '5、4、3 三份首次显示 4.0 分，同品牌校门分店仍是零份')

    await detail()
    await account('合成甲')
    await select('分享到校园墙')
    await wait('已分享到校园墙。')
    await route('campus')
    const wall = page.locator('.shop-wall-share').filter({ hasText: note }).first()
    await wall.waitFor()
    await page.screenshot({ path: snapshot('校园墙点评引用') })
    await wall.click()
    await page.waitForURL(`**/pages/shops/detail?id=${campusStore}&reviewId=*`)
    await wait(note)
    await account('合成乙')
    const review = page.locator('[id^="shop-review-"]:visible').filter({ hasText: note }).first()
    await review.getByText('查看讨论', { exact: true }).click()
    await field('讨论回复').fill(replyText)
    await select('发送回复')
    await wait(replyText)
    await account('合成甲')
    await route('messages')
    const inbox = page.locator('.shop-inbox .shop-notice').filter({ hasText: '合成同学乙' }).first()
    await inbox.waitFor()
    await page.screenshot({ path: snapshot('点评回复收件') })
    await inbox.click()
    await page.waitForURL('**/pages/shops/detail?*replyId=*')
    await wait(replyText)
    pass('校园墙引用与回复回跳', '墙卡指向原评价，回复写入同一串，通知点开定位原回复')

    await account('合成乙')
    await wait(note)
    await page.locator('[id^="shop-review-"]:visible').filter({ hasText: note }).first().getByText('举报评价', { exact: true }).click()
    await field('举报理由').fill(reportText)
    await select('提交举报')
    await wait('已提交给负责人。')
    await account('合成负责人')
    await select('点评管理')
    await wait(reportText)
    await select('隐藏内容')
    await wait('已隐藏')
    await detail()
    await wait('2 人评价')
    assert.equal(await text('4.0 分').count(), 0)
    assert.equal((await page.request.get(photoUrl.href)).status(), 404)
    await account('合成甲')
    await select('我的评价')
    await select('提交申诉')
    await field('申诉理由').fill('合成申诉：申请负责人复核此次隐藏。')
    await select('发送申诉')
    await wait('申诉已提交给负责人。')
    await account('合成负责人')
    await route('shops/manage')
    await select('恢复评价')
    await wait('已恢复')
    await detail()
    await wait('4.0 分')
    pass('举报、隐藏和申诉', '在管理页隐藏会即时收起均分和照片，作者申诉通过可恢复')

    await account('合成甲')
    await select('我的评价')
    await select('撤回评价')
    await select('确定')
    await wait('已撤回评价。')
    await detail()
    await wait('2 人评价')
    await page.screenshot({ path: snapshot('撤评后分数收起') })
    assert.equal(await text('4.0 分').count(), 0)
    assert.equal((await page.request.get(photoUrl.href)).status(), 404)
    await route('campus')
    assert.equal(await page.locator('.shop-wall-share').filter({ hasText: note }).count(), 0)
    pass('撤评和旧地址', '我的评价可撤回，旧图直链失效，墙和评分同步收回')
    await writeFile(path.join(evidence, 'H5验收.json'), `${JSON.stringify({ synthetic: true, passed: outcomes.length, outcomes }, null, 2)}\n`)
  }
  catch (error) {
    if (page) {
      console.error((await page.locator('body').textContent().catch(() => '') || '').slice(0, 2600))
      await page.screenshot({ path: snapshot('失败现场') }).catch(() => {})
    }
    throw error
  }
  finally {
    await browser?.close()
    server.close()
  }
}
verify().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
