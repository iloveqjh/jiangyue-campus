import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const require = createRequire(import.meta.url)
const version = Number(process.versions.node.split('.')[0])
if (version < 22 || version > 24)
  throw new Error('请使用项目支持的 Node.js 22–24 运行模拟验收。')

try {
  require.resolve(process.env.JY_PLAYWRIGHT || 'playwright')
}
catch (error) {
  throw new Error('未找到 Playwright。请设置 JY_PLAYWRIGHT 为本机模块的绝对路径。', { cause: error })
}

const cli = require.resolve('@dcloudio/vite-plugin-uni/bin/uni.js')
const output = mkdtempSync(path.join(tmpdir(), 'jy-synthetic-academic-'))
const evidence = path.resolve(process.env.JY_PILOT_EVIDENCE || path.join(output, 'evidence'))
mkdirSync(evidence, { recursive: true })
console.log(`模拟教务构建与验收目录 ${output}`)

function run(args, env = {}) {
  execFileSync(process.execPath, args, { cwd: root, env: { ...process.env, ...env }, stdio: 'inherit' })
}

for (const side of ['a', 'b']) {
  const env = {
    VITE_COMMUNITY_BACKEND: 'local',
    VITE_CLOUDBASE_ENV_ID: '',
    VITE_LOCAL_STUDENT_PILOT: '',
    VITE_LOCAL_ROSTER_PILOT: side,
    VITE_LOCAL_SYNTHETIC_ACADEMICS: 'true',
  }
  const h5 = path.join(output, `h5-${side}`)
  run([cli, 'build', '-p', 'h5', '--outDir', h5], { ...env, UNI_OUTPUT_DIR: h5 })

  const weixin = path.join(output, `weixin-${side}`)
  run([cli, 'build', '-p', 'mp-weixin', '--outDir', weixin], { ...env, UNI_OUTPUT_DIR: weixin })
  const configFile = path.join(weixin, 'project.config.json')
  const config = JSON.parse(readFileSync(configFile, 'utf8'))
  config.appid = 'touristappid'
  config.projectname = `江粤校园教务模拟${side === 'a' ? '甲' : '乙'}`
  writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`)
  run(['scripts/verify-weixin-quality.mjs', weixin, '--report', path.join(evidence, `weixin-${side}.json`)])
}

run(['scripts/check-persistent-timetable-pilot-pages.cjs'], {
  JY_PILOT_OUTPUT: output,
  JY_PILOT_EVIDENCE: evidence,
  JY_PILOT_ROSTER_BATCH: '1',
  JY_PILOT_SYNTHETIC_ACADEMICS: '1',
})
console.log(`验收结果 ${evidence}`)
