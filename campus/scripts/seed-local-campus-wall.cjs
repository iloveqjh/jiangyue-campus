// node scripts/seed-local-campus-wall.cjs --check
// node scripts/seed-local-campus-wall.cjs --port <official local automation port> [<miniprogram-automator directory>]
// node scripts/seed-local-campus-wall.cjs --emit-startup <new JS file in a disposable simulator project>
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const process = require('node:process')
const stories = require('./data/local-wall-stories.cjs')

const tag = '校园墙虚构样本-v1'
// The local snapshot validates these five fictional IDs. Reply mentions resolve against the same profiles.
const authorIds = ['u1', 'u2', 'u3', 'u4', 'u5']
const extraPostNotes = [
  '先说一下我是怎么记的。桌面上只留一份空白记录，左边放第一次做的样子，右边放调整以后的样子。看得出来的差别用铅笔圈起来，没把握的先打个小问号，免得回头把印象当成结果。',
  '最开始我一下子动了两处，以为进展会快一点。等到准备说明改动的时候才发现，我已经说不清到底哪一步有帮助。后来又把东西放回原位，只改一处，慢点反而容易讲清楚。',
  '第二次有人坐在旁边帮我念记录。我只顾着手里的东西，漏掉了一个很小的变化，他倒是马上注意到了。我们没有急着下结论，先把各自看到的写下来，再交换看了一遍。',
  '中间停下休息时，我把前两张草图并排放在窗边。自然光下观察到的细节跟台灯底下有点不一样。为了公平，最后用来对照的那一组还是放回同一个位置，从同一个角度看。',
  '原本想把每一个小步骤都变成一张图，翻了一遍才发现有几张其实在重复同一件事。我留下能说明变化的两张，把中间的过程写在背面，别人拿到的时候可以自己决定要不要往下读。',
  '如果你也做过差不多的练习，想听听你是先看整体还是先抠局部。我的习惯是先抓住最显眼的地方，朋友正好相反。他从边上的小误差看起，我们两个选出来的问题并不完全一样。',
  '还有个很实际的问题：桌面腾不出第二块同样大的空位时，要怎么保证前后的位置相同？这次我在垫纸的四角画了短线，每次收起来之前先铺上一张薄纸，重来时就不用从头猜。',
  '最后一次没有再赶着改，我们交换位置坐了几分钟。我从原来背光的位置转到另一边，终于明白刚才为什么总觉得少了点什么。这条经验挺小的，但下回开始前我会先走一圈。',
  '我把没成功的那组一起收进了袋子。做好的一组可以拿来展示，前面那几次更适合用来讲怎么排除一种猜法。单看结尾像一步就做到了，把过程摊开才知道哪一回值得留下。',
  '现场的小本上有几处词写得不准确，回来重读时已经圈出来了。后面如果把过程整理成一页，我会先让没见过样品的人读一遍，看看只靠文字能不能复述出主要步骤。',
  '先把这些记下来，回复不用写得特别正式。你只要指出哪一步看不明白，或者哪一处自己试过有不同的结果，对我完善这份记录就很有帮助。',
]
const channelReplies = {
  'dynamic': ['第一眼我注意到的是', '我翻回去又看了一次', '我投原版一票，主要是因为', '可以留个局部特写吗？最想看', '两次并排的时候才看得出', '这段让我想到自己上回没记下来的'],
  'help': ['我会先只改', '如果只能留一个对照，我选', '不急着重做，先看看', '我上回卡住也是因为', '方便说下你试过哪一种吗？我想核对', '第一轮先保持其余条件一样，单看'],
  'lost-found': ['整理东西时我会帮你留意', '有一样相近的，先私下核对', '公开楼里先不发照片，我只想确认', '会不会收到了另一边？我先去看', '如果找到，我会请对方自己说出', '先把经过和时间记下来，我能帮你核对'],
  'task': ['我可以先试一次，想确认', '我比较方便负责', '这个我没做过，开始前能演示一下', '我会自己带纸记，不用你重复说明', '我下课后能来帮一小会儿，主要看', '如果还差个人我可以顶一下，先熟悉'],
  'activity': ['我第一次来，想先看看', '能不能安排一轮专门试', '我可以坐边上记录', '如果人多，我愿意第二组再试', '想带个空本子记', '我晚点到，能直接从旁边看'],
}
const paperMeasures = ['窄折面', '宽折面', '单层纸', '双层纸', '短跨', '长跨', '平头折法', '内收的桥脚', '不加胶的底座', '斜折的边角', '贴纸标记的中点', '两端垫片']
const posterMeasures = ['一栏排版', '两栏排版', '带细线的图例', '灰底的脚注', '居中的注释', '边缘的小标题', '左侧留白', '等宽数字', '横版的样张', '竖版的小样', '加一行行距', '短段落']
const labNotes = [
  x => `我试了${x}，先把旁边两组盖住看一眼，差别比放在一起时容易说清。`,
  x => `补一个对照：${x}我做了两次。第二次没动位置，前后的变化反而更好认。`,
  x => `能单独留一张${x}的照片吗？我想回去按这个顺序重试一遍。`,
  x => `我以前会跳过${x}这一步。看了楼上的记录，才发现自己和你看的根本不是同一处。`,
  x => `刚刚和旁边同学换手试了${x}，我们两个人都先注意到了左边。这条可以记进对照表。`,
  x => `如果时间只够再做一轮，我想选${x}。先拍原样再改，看结果时就不用凭记忆。`,
]

function fitParagraphs(start, limit, long = false) {
  for (const note of long ? extraPostNotes : extraPostNotes.slice(0, 7)) {
    if ((`${start}\n\n${note}`).length <= limit)
      start += `\n\n${note}`
  }
  // Use complete sentences for the last part instead of chopping Chinese text at the limit.
  for (const tail of ['我另外留了一份最初的笔记，等把大家的建议整理好，再拿出来一起对照。', '小细节也欢迎补充，我会逐条看。', '谢谢帮忙。']) {
    if ((`${start}\n${tail}`).length <= limit)
      start += `\n${tail}`
  }
  return start
}

function makeFixture(now = Date.now()) {
  const posts = []
  const comments = []
  const kinds = Object.keys(stories)
  for (let i = 0; i < 35; i++) {
    const type = kinds[i % kinds.length]
    const [title, description, first, second, reply] = stories[type][Math.floor(i / kinds.length)]
    const id = `wall-fixture-v1-${String(i + 1).padStart(2, '0')}`
    const authorIndex = (i + Math.floor(i / kinds.length)) % authorIds.length
    // Repeated timestamps include the 20/21 feed page boundary; all comments are in the past.
    const minute = Math.floor((i + 1) / 2) * 19
    const created = now - (70 + minute) * 60000
    const iso = ms => new Date(ms).toISOString()
    const opening = `【虚构测试】${title}\n${description}`
    const post = {
      id,
      type,
      authorId: authorIds[authorIndex],
      content: i < 2 ? fitParagraphs(opening, 996, true) : opening,
      createdAt: iso(created),
      tags: [tag],
      likedBy: [],
      favoritedBy: [],
    }
    if (type === 'help')
      post.status = 'pending'
    if (type === 'lost-found')
      Object.assign(post, { status: 'processing', lostFoundMode: title.startsWith('寻物') ? 'lost' : 'found', location: first })
    if (type === 'task')
      Object.assign(post, { status: 'open', location: '模拟交流角', reward: '一张手绘小卡', deadline: '本次体验结束前' })
    if (type === 'activity')
      Object.assign(post, { status: 'upcoming', location: '模拟活动桌', eventTime: '周末下午' })
    const count = i === 0 ? 72 : i === 1 ? 46 : 8 + i * 7 % 13
    const thread = []
    for (let j = 0; j < count; j++) {
      const element = j % 2 ? second : first
      let content
      if (i < 2) {
        const measures = i ? posterMeasures : paperMeasures
        content = labNotes[Math.floor(j / measures.length)](measures[j % measures.length])
        if (j === 1)
          content = fitParagraphs(content, 496)
      }
      else if (j === 4) {
        content = reply
      }
      else if (j % 5 === 3) {
        content = ['你说的那一处我也看到了。先记下来，等下一轮一起试。', '明白了，我按你说的顺序来，免得咱们各看各的。', '我刚才理解成另一边了，回头照前一层说的再核一次。', '那我先留在这里等一下，等你核对完再说。'][Math.floor(j / 5)]
      }
      else {
        content = channelReplies[type][(Math.floor(j / 2) + i) % 6] + element + ['。', '，我有点拿不准。', '，下次一起对照看看。'][Math.floor(j / 6) % 3]
      }
      const comment = {
        id: `${id}-c${String(j + 1).padStart(3, '0')}`,
        postId: id,
        authorId: authorIds[(authorIndex + j + 1) % authorIds.length],
        content,
        createdAt: iso(created + 30000 + Math.floor((j + 1) / 2) * 40000),
      }
      // On the busiest post, the first conversation crosses one full 20-comment page.
      const parent = i === 0 && j > 0 && j < 26 ? thread[j - 1] : j % 6 === 4 || j % 6 === 5 ? thread[j - 1] : undefined
      if (parent)
        Object.assign(comment, { parentCommentId: parent.parentCommentId || parent.id, replyToCommentId: parent.id, replyToUserId: parent.authorId })
      thread.push(comment)
    }
    posts.push(post)
    comments.push(...thread)
  }
  return { tag, posts, comments }
}

// Self-contained: the official automator sends only this function and synthetic rows to the simulator.
// The same function can run from a disposable compiled app on startup, before creating its local repository.
function seedLocalWall(fixture, backend, wxApi) {
  const api = wxApi || wx
  const platform = (api.getDeviceInfo ? api.getDeviceInfo() : api.getSystemInfoSync()).platform
  if (backend !== 'local' || platform !== 'devtools')
    throw new Error('仅可向微信开发者工具中的本地社区写入。')
  const key = 'nanyue:community:v1'
  const raw = api.getStorageSync(key)
  let state
  if (raw === '' || raw == null) {
    state = { version: 1, currentUserId: 'me', posts: [], comments: [] }
  }
  else {
    try {
      state = typeof raw === 'string' ? JSON.parse(raw) : raw
    }
    catch {
      throw new Error('已有社区数据格式未知，未写入。')
    }
  }
  if (![1, 2].includes(state?.version) || state.currentUserId !== 'me' || !Array.isArray(state.posts) || !Array.isArray(state.comments))
    throw new Error('已有社区数据格式未知，未写入。')
  const existingPosts = new Map(state.posts.map(item => [item.id, item]))
  const existingComments = new Set(state.comments.map(item => item.id))
  const added = []
  for (const post of fixture.posts) {
    const existing = existingPosts.get(post.id)
    if (existing && !existing.tags?.includes(fixture.tag))
      throw new Error('测试编号与已有记录冲突，未写入。')
    // Keep students' edits, extra replies, removals and recycle-bin entries across repeat runs.
    if (!existing && !state.removedPosts?.[post.id] && !state.trashedPosts?.[post.id])
      added.push(post)
  }
  const ids = new Set(added.map(post => post.id))
  const replies = fixture.comments.filter(comment => ids.has(comment.postId))
  if (replies.some(comment => existingComments.has(comment.id)))
    throw new Error('测试回复编号与已有记录冲突，未写入。')
  if (added.length) {
    const next = { ...state, posts: [...state.posts, ...added], comments: [...state.comments, ...replies] }
    try {
      api.setStorageSync(key, typeof raw === 'string' && raw !== '' ? JSON.stringify(next) : next)
    }
    catch {
      throw new Error('模拟器未能保存合并结果，请检查单项容量并重新核验。')
    }
  }
  return { marker: 'JY_LOCAL_WALL_FIXTURE_V1_OK', addedPosts: added.length, addedComments: replies.length }
}

function check(fixture) {
  const totals = Object.fromEntries(Object.keys(stories).map(type => [type, fixture.posts.filter(post => post.type === type).length]))
  assert.deepEqual(Object.values(totals), [7, 7, 7, 7, 7])
  assert.equal(new Set(fixture.comments.map(c => c.id)).size, fixture.comments.length)
  assert.ok(fixture.posts.every(p => p.content.length <= 1000) && fixture.posts[0].content.length >= 930)
  assert.ok(fixture.comments.every(c => c.content.length <= 500) && fixture.comments[1].content.length >= 465)
  const groups = fixture.posts.map(p => fixture.comments.filter(c => c.postId === p.id))
  assert.ok(groups[0].length >= 65 && groups[1].length >= 40 && groups.slice(2).every(c => c.length >= 8 && c.length <= 20))
  assert.ok(groups[0].filter(c => c.parentCommentId === groups[0][0].id).length > 20)
  const existing = { version: 2, currentUserId: 'me', posts: [], comments: [], feedRevisions: { sample: 3 }, currentUserProfile: { nickname: '虚构原记录' } }
  let stored = existing
  let writes = 0
  const mock = {
    getDeviceInfo: () => ({ platform: 'devtools' }),
    getStorageSync: () => stored,
    setStorageSync(_key, next) {
      stored = next
      writes++
    },
  }
  for (const raw of [existing, JSON.stringify(existing)]) {
    stored = raw
    assert.equal(seedLocalWall(fixture, 'local', mock).addedPosts, 35)
    assert.equal(typeof stored, typeof raw)
    const saved = typeof stored === 'string' ? JSON.parse(stored) : stored
    assert.deepEqual(saved.feedRevisions, existing.feedRevisions)
    assert.deepEqual(saved.currentUserProfile, existing.currentUserProfile)
    assert.equal(seedLocalWall(fixture, 'local', mock).addedPosts, 0)
  }
  assert.throws(() => seedLocalWall(fixture, 'cloud', mock))
  assert.throws(() => seedLocalWall(fixture, 'local', { ...mock, getDeviceInfo: () => ({ platform: 'ios' }) }))
  stored = { ...existing, posts: [{ id: fixture.posts[0].id }] }
  assert.throws(() => seedLocalWall(fixture, 'local', mock))
  assert.equal(writes, 2)
  return { channels: totals, comments: fixture.comments.length, busyThreads: groups.slice(0, 2).map(x => x.length), maxPost: Math.max(...fixture.posts.map(p => p.content.length)), maxReply: Math.max(...fixture.comments.map(c => c.content.length)) }
}

async function main(args) {
  const fixture = makeFixture()
  const summary = check(fixture)
  if (args.length === 1 && args[0] === '--check') {
    console.log(JSON.stringify(summary))
    return
  }
  if (args.length === 2 && args[0] === '--emit-startup') {
    const file = path.resolve(args[1])
    if (!fs.existsSync(path.join(path.dirname(file), 'app.js')) || !fs.existsSync(path.join(path.dirname(file), 'repositories/community/runtime.js')))
      throw new Error('请将临时 JS 输出到独立微信工程的 app.js 同级目录。')
    const source = `'use strict';\nconst backend = require('./repositories/community/runtime.js').communityBackend;\n`
      + `console.info((${seedLocalWall.toString()})(${JSON.stringify(fixture)}, backend));\n`
    fs.writeFileSync(file, source, { flag: 'wx' })
    console.log('已生成独立本机入口片段。仅在该预览工程 app.js 启动时临时 require 生成的文件，验证标志为 JY_LOCAL_WALL_FIXTURE_V1_OK。')
    return
  }
  const port = Number(args[1])
  if (args[0] !== '--port' || ![2, 3].includes(args.length) || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('用法：--check | --port 本机端口 [automator目录] | --emit-startup 独立工程中的新文件.js')
  const automator = require(args[2] ? path.resolve(args[2]) : 'miniprogram-automator')
  const mini = await automator.connect({ wsEndpoint: `ws://127.0.0.1:${port}` })
  try {
    const page = await mini.currentPage()
    const note = page?.path === 'pages/campus' && await page.$('.runtime-note')
    if (!note || (await note.text()).trim() !== '本地试用 · 仅这台设备可见')
      throw new Error('请在目标微信开发者工具的独立本机工程中打开校园墙，确认显示本地试用状态。')
    console.log(JSON.stringify(await mini.evaluate(seedLocalWall, fixture, 'local')))
  }
  finally {
    await mini.disconnect()
  }
}

module.exports = { makeFixture, seedLocalWall }
if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
