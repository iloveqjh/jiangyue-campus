import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test
import test from 'node:test'
import './helpers/app-loader.mjs'

const { affairIntakePrompt, parseAffairIntakeDraft } = await import('../src/pages/materials/affair-intake.ts')

function draft(fields = {}) {
  return JSON.stringify({ schema: 'jy-affair-draft/v1', title: '示例黑客松', ...fields })
}

test('imports a minimal manual-ready draft without inventing facts', () => {
  assert.deepEqual(parseAffairIntakeDraft(draft()), {
    category: 'competition',
    title: '示例黑客松',
    summary: '',
    publisher: '',
    source: '',
    sourceUrl: '',
    applicableTo: '',
    startAt: '',
    deadline: '',
    contact: '',
    requirements: [],
    materials: [],
    process: [],
    aliases: [],
  })
  const promptTemplate = affairIntakePrompt.split('\n').find(line => line.startsWith('{'))
  assert.equal(parseAffairIntakeDraft(promptTemplate.replace('"title":""', '"title":"样例"')).title, '样例')
})

test('imports a fenced draft and preserves historical date and source facts', () => {
  const fields = {
    category: 'exam',
    sourceUrl: 'https://example.org/往期/通知?year=2024#details',
    startAt: '2024-02-29T15:59:59.999Z',
    deadline: '2024-02-29',
    requirements: [' 校内报名 ', '带证件'],
  }
  const parsed = parseAffairIntakeDraft(`\`\`\`json\r\n${draft(fields)}\r\n\`\`\``)
  assert.deepEqual(parsed.requirements, ['校内报名', '带证件'])
  for (const key of ['category', 'sourceUrl', 'startAt', 'deadline'])
    assert.equal(parsed[key], fields[key])
})

test('rejects unsupported formats, categories and privileged fields', () => {
  assert.throws(() => parseAffairIntakeDraft('[]'), /请粘贴一份/)
  assert.throws(() => parseAffairIntakeDraft(`${draft()}\n${draft()}`), /无法读取/)
  assert.throws(() => parseAffairIntakeDraft(draft({ schema: 'jy-affair-draft/v2' })), /版本/)
  assert.throws(() => parseAffairIntakeDraft(draft({ title: ' ' })), /标题/)
  assert.throws(() => parseAffairIntakeDraft(draft({ title: '一'.repeat(101) })), /标题/)
  assert.throws(() => parseAffairIntakeDraft(draft({ category: null })), /分类/)
  assert.throws(() => parseAffairIntakeDraft(draft({ category: 'unexpected' })), /分类/)
  for (const key of ['status', 'verificationStatus', 'verifiedAt', 'sourceSnapshot', 'originalText', 'custom', '__proto__'])
    assert.throws(() => parseAffairIntakeDraft(draft({ [key]: 'unexpected' })), /不支持的字段/)
  assert.throws(() => parseAffairIntakeDraft(' '.repeat(32_001)), /太长/)
})

test('reports actionable errors for invalid dates, links and lists', () => {
  for (const startAt of ['2026-02-29', '2026-03-02T12:00:00', '2026-03-02T12:00:00+25:00'])
    assert.throws(() => parseAffairIntakeDraft(draft({ startAt })), /开始日期格式/)
  assert.throws(() => parseAffairIntakeDraft(draft({ deadline: '2026-11-31' })), /截止日期格式/)
  assert.throws(() => parseAffairIntakeDraft(draft({ startAt: '2024-02-29T16:00:00Z', deadline: '2024-02-29' })), /早于开始/)

  for (const sourceUrl of ['http://example.org', 'javascript:alert(1)', 'https://abc:pwd@example.org/', 'https://example.org:99999/', 'https://example.org\\@other.org', 'https:///notice'])
    assert.throws(() => parseAffairIntakeDraft(draft({ sourceUrl })), /HTTPS/)

  assert.throws(() => parseAffairIntakeDraft(draft({ materials: '证件' })), /逐项清单/)
  assert.throws(() => parseAffairIntakeDraft(draft({ requirements: Array.from({ length: 26 }).fill('学籍') })), /25 项/)
  assert.throws(() => parseAffairIntakeDraft(draft({ process: ['一\n二'] })), /不能换行/)
  assert.throws(() => parseAffairIntakeDraft(draft({ aliases: [''] })), /每项需有内容/)
  assert.throws(() => parseAffairIntakeDraft(draft({ aliases: Array.from({ length: 10 }, () => '字'.repeat(100)) })), /合计最多 1000 字/)
})
