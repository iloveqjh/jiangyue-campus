// Original illustrated transit cards for the offline build. Re-render with Playwright.
const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require(process.env.JY_PLAYWRIGHT || 'playwright')
const dir = path.resolve(__dirname, '../campus/src/pages/services/static')
const cards = [
  ['gate3', '从三号门出校', '从驿站往右走，出校后找右手边的候车点。', `
    <path d="M43 107H589" stroke="#CCC6ED" stroke-width="47" />
    <path d="M96 18V191 M318 18V190 M533 18V190" stroke="#DDD8EF" stroke-width="14"/>
    <path d="M96 107H533" stroke="#7554B0" stroke-width="5" stroke-dasharray="9 8" fill="none"/>
    <path d="M96 74l-29 13v35h58V87z" fill="#fff" stroke="#55398B" stroke-width="4"/>
    <path d="M79 94h34M79 102h34M79 110h34" stroke="#55398B" stroke-width="3"/>
    <path d="M285 129V76h66v53M278 76h80M290 65h56" fill="none" stroke="#55398B" stroke-width="7"/>
    <circle cx="533" cy="107" r="19" fill="#157A67" stroke="#fff" stroke-width="6"/>
    <g><text x="96" y="166">快递驿站</text><text x="318" y="166">三号门</text><text x="533" y="166">候车点</text></g>`],
  ['yield-sign', '在“让”字牌旁候车', '站牌和候车点并不重合，上车前确认行驶方向。', `
    <path d="M16 164H615" stroke="#C5B9E2" stroke-width="6"/>
    <path d="M160 94v68" stroke="#54398c" stroke-width="8"/>
    <path d="M91 28H229L160 135Z" stroke-linejoin="round" stroke="#CF4758" stroke-width="12" fill="white"/>
    <text x="160" y="82" style="font-size:35px;fill:#BC3148">让</text>
    <rect x="310" y="42" width="224" height="102" rx="21" fill="#55398B"/>
    <path d="M328 66h66v38h-66zm81 0h50v38h-50zm65 0h43v64h-43z" fill="#F6F3FF"/>
    <circle cx="358" cy="142" r="19" fill="#211A38" stroke="#BFB2DD" stroke-width="6"/>
    <circle cx="487" cy="142" r="19" fill="#211A38" stroke="#BFB2DD" stroke-width="6"/>
    <path d="M248 118H286l-10-11m10 11-10 11" stroke="#157A67" stroke-width="5" fill="none"/>`],
  ['bus-board', '先看方向，再上车', '示例只画关键站。当天班次、站点和票价以运营方为准。', `
    <path d="M74 91H555" stroke="#55398B" stroke-width="8" stroke-linecap="round"/>
    <path d="M92 72L69 91l23 19m443-38 23 19-23 19" stroke="#55398B" stroke-width="8" fill="none"/>
    <g fill="white" stroke="#55398B" stroke-width="4"><circle cx="165" cy="91" r="12"/><circle cx="466" cy="91" r="12"/></g>
    <circle cx="316" cy="91" r="18" stroke="#fff" stroke-width="6" fill="#117765"/>
    <text x="165" y="54">望江府</text><text x="466" y="54">恩平高铁站</text>
    <text x="165" y="147">商场方向</text><text x="316" y="147" style="fill:#117765">候车点</text><text x="466" y="147">高铁站方向</text>`],
]

async function render() {
  fs.mkdirSync(dir, { recursive: true })
  const browser = await chromium.launch({ executablePath: process.env.JY_CHROMIUM })
  try {
    const page = await browser.newPage({ viewport: { width: 720, height: 440 }, deviceScaleFactor: 2 })
    for (const [i, [file, title, subtitle, graphic]] of cards.entries()) {
      await page.setContent(`<!doctype html><html lang="zh"><meta charset="utf-8"><style>
      *{box-sizing:border-box}body{margin:0;padding:31px 44px;color:#281d40;background:#faf9ff;font:600 20px "Microsoft YaHei",sans-serif}
      header{display:flex;justify-content:space-between;align-items:center;color:#61458b;font-size:17px}b{color:#fff;background:#55398b;border-radius:9px;padding:4px 10px;margin-right:10px}
      h1{font-size:34px;margin:22px 0 15px}svg{background:#f0ecfa;border-radius:23px}text{text-anchor:middle;fill:#33284A}
      p{margin:18px 0 0;color:#584F6A;font-weight:400}</style>
      <header><div><b>907</b>江粤校园</div>路线示意 · 0${i+1} / 03</header>
      <h1>${title}</h1><svg viewBox="0 0 632 198">${graphic}</svg><p>${subtitle}</p></html>`)
      await page.screenshot({ path: path.join(dir, file + '.jpg'), type: 'jpeg', quality: 89 })
    }
  } finally {
    await browser.close()
  }
}
render().catch(e => { console.error(e); process.exitCode = 1 })
