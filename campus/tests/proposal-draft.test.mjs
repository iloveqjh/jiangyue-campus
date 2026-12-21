/* eslint-disable test/no-import-node-test -- Uses the project's Node test runner. */
import assert from 'node:assert/strict'
import test from 'node:test'
import { parseNoticeJSON, publicNotice, stripNoticeLinks } from '../cloudfunctions/communityApi/lib/campus-notice-input.mjs'
import { cleanProposalNotice, localProposalDraft, maxProposalNoticeLength, pastedProposalSource, proposalSubmissionSource, readProposalDraftResponse, workshopProposalDraft } from '../src/pages/materials/proposal-draft.ts'
import { isMaterialProposalKind, isPlaceProposal, materialProposalEntry } from '../src/repositories/materials/proposal-entry.ts'

test('the local workshop takes public facts from a pasted notice and leaves private contact lines out', () => {
  const notice = '开源校园黑客松开始报名\n在校生可以提交原型，报名截至 12 月 18 日。\n联系人：演示老师\n原文链接：https://events.example.invalid/hackathon。'
  const result = workshopProposalDraft({ kind: 'affair', notice })
  assert.equal(result.draft.title, '开源校园黑客松开始报名')
  assert.equal(result.draft.sourceUrl, 'https://events.example.invalid/hackathon')
  assert.match(result.draft.note, /12 月 18 日/u)
  assert.doesNotMatch(result.draft.note, /演示老师/u)
})

test('several public links need a deliberate choice unless an exact original source is labelled', () => {
  const notice = '算法练习资源\n见 https://resources.example.invalid/main 和 https://resources.example.invalid/extra'
  assert.deepEqual(workshopProposalDraft({ kind: 'course-resource', notice }).sourceOptions, ['https://resources.example.invalid/main', 'https://resources.example.invalid/extra'])
  assert.equal(workshopProposalDraft({ kind: 'course-resource', notice }).draft.sourceUrl, '')
  const linked = workshopProposalDraft({ kind: 'course-resource', notice: `${notice}\n原文链接：https://resources.example.invalid/main` })
  assert.equal(linked.draft.sourceUrl, 'https://resources.example.invalid/main')
})

test('missing or credential-bearing links remain unavailable for proposal creation', () => {
  const notice = '数据结构课堂练习。内部地址 https://files.example.invalid/demo?token=demo，另有 https://lab.internal/demo。'
  const result = workshopProposalDraft({ kind: 'course-resource', notice })
  assert.deepEqual(result.sourceOptions, [])
  assert.equal(result.draft.sourceUrl, '')
  assert.equal(workshopProposalDraft({ kind: 'affair', notice: '合成比赛报名中。报名日是下周五。' }).draft.sourceUrl, '')
})

test('cloud responses never return invented links or a different proposal type to the editor', () => {
  const input = { kind: 'affair', notice: '来源链接：https://events.example.invalid/one' }
  const response = { draft: { kind: 'affair', title: '活动', note: '', sourceUrl: 'https://events.example.invalid/on', reviewStatus: 'published' }, sourceOptions: ['https://events.example.invalid/other', 'https://events.example.invalid/one'] }
  assert.deepEqual(readProposalDraftResponse(response, input), { draft: { kind: 'affair', title: '活动', note: '', sourceUrl: '' }, sourceOptions: ['https://events.example.invalid/one'] })
  assert.throws(() => readProposalDraftResponse({ draft: { ...response.draft, kind: 'course-resource' } }, input), /可用的整理结果/u)
  assert.throws(() => cleanProposalNotice({ ...input, notice: '甲'.repeat(maxProposalNoticeLength + 1) }), /6000/u)
})

test('pasted Markdown links are recovered as original public sources without copying protected links', () => {
  const official = 'https://nexushk.tech/university'
  const homepage = 'https://nexushk.tech/'
  const notice = String.raw`Hackbridge × neXus AI Hackathon 2027
团队 3 至 5 人，可以跨学校组队。
官网在这里：https\://nexushk.tech/university
总入口：https:\/\/nexushk.tech/ 。`
  const input = { kind: 'affair', notice }
  const cleaned = cleanProposalNotice(input)
  assert.ok(cleaned.notice.includes(official))
  assert.ok(cleaned.notice.includes(homepage))
  assert.equal(workshopProposalDraft(input).draft.sourceUrl, official)
  const response = { draft: { kind: 'affair', title: '黑客松', note: '', sourceUrl: '' }, sourceOptions: [official, homepage] }
  assert.equal(readProposalDraftResponse(response, input).draft.sourceUrl, official)
  assert.equal(pastedProposalSource(String.raw`官网：https\://nexushk.tech/university`), official)
  assert.equal(pastedProposalSource(String.raw`<https:\/\/nexushk.tech/university>`), official)
  assert.equal(pastedProposalSource('https://nexushk.tech/a.'), 'https://nexushk.tech/a.')
  assert.equal(pastedProposalSource('`https://例子.example/公开`'), 'https://例子.example/公开')
  assert.equal(pastedProposalSource('https://nexushk.tech/demo?%74oken=private'), '')
  assert.equal(pastedProposalSource(`${official} ${homepage}`), '')
})

test('the isolated preview organizes a conversational competition notice with Markdown hard breaks', () => {
  const official = 'https://nexushk.tech/university'
  const homepage = 'https://nexushk.tech/'
  const notice = String.raw`最近看到一个挺有意思的 AI 比赛，普通大学生也可以参加。\

比赛英文全称是 Hackbridge × neXus AI Hackathon 2027，也有人叫它 Cambridge × Hong Kong AI Hackathon。\

团队人数要求是3至5人，而且可以跨学校组队。\

广州线下半决赛的时间是2027年1月22日至1月24日，地点在西安电子科技大学广州研究院。\

官网在这里：https\://nexushk.tech/university\

2026年11月29日是线上 Kick-off 启动活动，随后进行线上初赛。\

补充一下，活动总入口是 https\://nexushk.tech/ ，大学生进入 University Track。\

目前没有明确的最终报名截止日期，具体以官方公告为准。\

个人备注：内部资料请勿外传。`
  const { draft, sourceOptions } = localProposalDraft(cleanProposalNotice({ kind: 'affair', notice }))
  assert.equal(draft.title, 'Hackbridge × neXus AI Hackathon 2027')
  assert.equal(draft.sourceUrl, official)
  assert.deepEqual(sourceOptions, [official, homepage])
  assert.match(draft.note, /3至5人/u)
  assert.match(draft.note, /1月22日至1月24日/u)
  assert.match(draft.note, /西安电子科技大学广州研究院/u)
  assert.match(draft.note, /11月29日.*线上/u)
  assert.doesNotMatch(draft.note, /报名截止|个人备注|内部资料/u)
  assert.ok(draft.note.length <= 500)
})

test('isolated learning resource drafts keep the public description and leave the source blank if absent', () => {
  const notice = '算法练习资料\n按专题整理了图论和动态规划练习，附思路和代码。\n个人备注：内部发放。'
  const { draft, sourceOptions } = localProposalDraft(cleanProposalNotice({ kind: 'course-resource', notice }))
  assert.equal(draft.title, '算法练习资料')
  assert.equal(draft.note, '按专题整理了图论和动态规划练习，附思路和代码。')
  assert.equal(draft.sourceUrl, '')
  assert.deepEqual(sourceOptions, [])
})

test('service and nearby source pages preselect their own proposal kinds and local draft retains public place details', () => {
  for (const kind of ['service', 'nearby']) {
    assert.equal(isMaterialProposalKind(kind), true)
    assert.equal(materialProposalEntry(kind), `/pages/materials/propose?kind=${kind}`)
    const { draft } = localProposalDraft(cleanProposalNotice({
      kind,
      notice: '星桥书店\n位于星桥路东门，工作日开放至 20:00。\n来源链接：https://example.org/store\n个人备注：测试私密备注。',
    }))
    assert.equal(draft.kind, kind)
    assert.equal(draft.title, '星桥书店')
    assert.equal(draft.sourceUrl, 'https://example.org/store')
    assert.match(draft.placeDetails.location, /星桥路东门/u)
    assert.equal(draft.note, '')
    assert.doesNotMatch(JSON.stringify(draft.placeDetails), /私密备注/u)
  }
  assert.equal(isMaterialProposalKind('toString'), false)
  assert.equal(isMaterialProposalKind('community-post'), false)
})

test('a long campus service recommendation keeps where, when, how and its public introduction without a website', () => {
  const notice = [
    '服务名称：北区共享维修工具角（模拟测试）',
    '位置：北区生活服务楼一楼，靠近打印店。',
    '工作日17:00–20:00开放。',
    '怎么办理：现场登记借用，完成后还回。',
    '服务介绍：维修工具包有螺丝刀和扳手，方便在宿舍简单维修。',
    '个人备注：只有审核同学需要看这句。',
  ].join('\n')
  const { draft, sourceOptions } = workshopProposalDraft({ kind: 'service', notice })
  assert.equal(draft.title, '北区共享维修工具角（模拟测试）')
  assert.equal(draft.sourceUrl, '')
  assert.equal(draft.note, '')
  assert.deepEqual(sourceOptions, [])
  assert.deepEqual(draft.placeDetails, {
    location: '北区生活服务楼一楼，靠近打印店。',
    hours: '工作日17:00–20:00开放',
    usage: '现场登记借用，完成后还回。',
    description: '维修工具包有螺丝刀和扳手，方便在宿舍简单维修。',
  })
  assert.equal(proposalSubmissionSource('', '', true, draft.placeDetails), '')
})

test('a conversational nearby recommendation recognizes menu and stated budget and keeps unknown prices blank', () => {
  const notice = [
    '这家店叫榕下小碗面（模拟测试），位于南门出去沿榕树路走约300米。',
    '我推荐番茄牛肉面和酸豆角，尤其是想吃清淡一点的时候。',
    '人均18–25元，按实际点单为准。',
    '体验介绍：午饭客流大，14:00后相对安静。',
  ].join('\n')
  const { draft, sourceOptions } = workshopProposalDraft({ kind: 'nearby', notice })
  assert.equal(draft.title, '榕下小碗面（模拟测试）')
  assert.equal(draft.sourceUrl, '')
  assert.equal(draft.note, '')
  assert.deepEqual(sourceOptions, [])
  assert.deepEqual(draft.placeDetails, {
    location: '位于南门出去沿榕树路走约300米',
    highlights: '我推荐番茄牛肉面和酸豆角，尤其是想吃清淡一点的时候',
    budget: '人均18–25元，按实际点单为准',
    description: '午饭客流大，14:00后相对安静。',
  })
  const withoutBudget = workshopProposalDraft({ kind: 'nearby', notice: notice.replace('人均18–25元，按实际点单为准。', '价格要以店里为准。') })
  assert.equal(withoutBudget.draft.placeDetails.budget, undefined)
  assert.equal(proposalSubmissionSource('', '', true, { description: draft.placeDetails.description }), '')
  assert.throws(() => proposalSubmissionSource('', '', true, { budget: draft.placeDetails.budget }), /地点/)
})

test('place submissions can send a private location clue without a link, but invalid links and unverified ordinary drafts are rejected', () => {
  const placeClue = '图书馆西侧服务台旁，工作日 9 点开放。'
  for (const kind of ['service', 'nearby']) {
    const allowed = isPlaceProposal(kind)
    assert.equal(proposalSubmissionSource('', placeClue, allowed), '')
    assert.equal(proposalSubmissionSource('官网：https://example.org/places', '', allowed), 'https://example.org/places')
    assert.throws(() => proposalSubmissionSource('', '   ', allowed), /地点/)
    assert.throws(() => proposalSubmissionSource('https://private.internal/a', placeClue, allowed), /HTTPS/)
  }
  for (const kind of ['affair', 'course-resource'])
    assert.throws(() => proposalSubmissionSource('', placeClue, isPlaceProposal(kind)), /补上公开来源/)
})

test('shared notice input keeps original order, balanced URL characters and explicit source provenance', () => {
  const guide = 'https://docs.example.invalid/Guide_(A)'
  const form = 'https://forms.example.invalid/apply?q=2#page'
  const notice = `活动公告\r\n资料 [指南](${guide})。\r\n出处：${form}\r\n重复 ${guide}`
  const parsed = publicNotice(notice)
  assert.equal(parsed.notice, notice)
  assert.deepEqual(parsed.links, [guide, form])
  assert.deepEqual(parsed.labelledSources, [form])
  assert.equal(parsed.preferredSource, form)
  assert.deepEqual(publicNotice(guide), { notice: guide, links: [guide], labelledSources: [], preferredSource: guide })
  const ambiguous = publicNotice(`${notice}\r\n原文链接：${guide}`)
  assert.deepEqual(ambiguous.labelledSources, [form, guide])
  assert.equal(ambiguous.preferredSource, '')
  const scoped = publicNotice([`总入口：${guide}`, `- **大学生赛区官网**：${form}`, `> [公开赛道官网](${form})`].join('\n'))
  assert.deepEqual(scoped.labelledSources, [form])
  assert.equal(scoped.preferredSource, form)
  const input = { kind: 'affair', notice }
  assert.equal(workshopProposalDraft(input).draft.sourceUrl, form)
  assert.equal(readProposalDraftResponse({ draft: { kind: 'affair', title: '活动', note: '', sourceUrl: '' }, sourceOptions: parsed.links }, input).draft.sourceUrl, form)
})

test('private links are removed on the device before a proposal is sent, including non-public host representations', () => {
  const privateLinks = [
    'https://user:password@notice.example.invalid/secret',
    'http://plain.example.invalid/secret',
    'https://192.168.0.1/secret',
    'https://0x7f.1/secret',
    'https://[::1]/secret',
    'https://office.internal./secret',
    'https://docs.example.invalid/#/preview?%74oken=secret',
  ]
  for (const link of privateLinks) {
    const input = { kind: 'affair', notice: `模拟通知\n出处：${link}。` }
    const protectedNotice = cleanProposalNotice(input).notice
    assert.equal(protectedNotice, '模拟通知\n出处：[已省略非公开链接]。', link)
    assert.deepEqual(publicNotice(protectedNotice).links, [])
    assert.equal(pastedProposalSource(link), '')
    assert.equal(stripNoticeLinks(protectedNotice), '模拟通知\n出处：。')
  }
})

test('only a complete plain JSON value or a single whole fenced JSON value is decoded', () => {
  const body = '{"title":"在校生工作坊","count":2}'
  const expected = JSON.parse(body)
  const fence = '\x60\x60\x60'
  for (const content of [body, `${fence}JSON\r\n${body}\r\n${fence}`, `${fence}\n${body}\n${fence}`])
    assert.deepEqual(parseNoticeJSON(content), expected)
  for (const content of [null, {}, `说明\n${body}`, `${fence}js\n${body}\n${fence}`, `${body}{}`, `${fence}json\n{}`, ' '])
    assert.equal(parseNoticeJSON(content), undefined)
})
