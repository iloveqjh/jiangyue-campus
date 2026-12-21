import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import process from 'node:process'
import '../tests/helpers/app-loader.mjs'

const { createCampusTurnAnswerer } = await import('../src/pages/assistant/turns.ts')
const { searchResultDestination } = await import('../src/utils/search.ts')
const [bookPath, outputPath] = process.argv.slice(2)
if (!bookPath || !outputPath)
  throw new Error('用法：node scripts/evaluate-assistant-blind.mjs 冻结题本.json 本轮实答.json')
const bookBytes = await readFile(bookPath)
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const book = JSON.parse(bookBytes.toString('utf8'))
const when = new Date(book.clock)
// 用候选资料类型承载冻结的合成原文。日期字段是同一段原文的结构化表示。
const records = book.sources.map((row) => {
  const isNotice = row.id === 'star'
  const fields = isNotice
    ? { title: row.title, summary: row.body, category: 'other', verificationStatus: 'verified', deadline: '2026-10-15T17:00:00+08:00' }
    : { name: row.title, summary: row.section, category: row.category, dataStatus: 'verified', sections: [{ title: row.section, text: row.body }] }
  return {
    id: row.id,
    kind: isNotice ? 'affair' : 'service',
    state: 'published',
    applicableTo: row.campus,
    revision: 1,
    createdAt: when.getTime(),
    updatedAt: when.getTime(),
    content: { id: row.id, aliases: row.aliases, source: '独立评测虚构原文', ...fields },
  }
})
const ask = createCampusTurnAnswerer(records)
const questions = Object.entries(book.questions).flatMap(([group, cases]) => cases.map((question) => {
  let previous
  const turns = question.turns.map((input) => {
    const answer = ask(input, when, previous)
    const sources = answer.sources.map(s => ({
      id: s.sourceId,
      title: s.title,
      metadata: s.metadata,
      route: searchResultDestination(s)?.url,
      revision: records.find(r => r.id === s.sourceId)?.revision,
    }))
    previous = sources.length ? { question: input, sourceIds: sources.map(s => s.id) } : undefined
    return { input, text: answer.text, sources, openAcademic: answer.openAcademic === true }
  })
  return { group, id: question.id, expected: question.expected, turns }
}))
const engineFiles = ['../src/pages/assistant/turns.ts', '../src/pages/assistant/answers.ts', '../src/utils/search.ts']
const evidencePath = '../src/pages/assistant/evidence.ts'
const engines = Object.fromEntries(await Promise.all(engineFiles.map(async name => [name, sha256(await readFile(new URL(name, import.meta.url)))])))
try {
  engines[evidencePath] = sha256(await readFile(new URL(evidencePath, import.meta.url)))
}
catch (error) {
  if (error.code !== 'ENOENT')
    throw error
}
await writeFile(outputPath, `${JSON.stringify({ clock: book.clock, bookSHA256: sha256(bookBytes), engines, questions }, null, 2)}\n`)
