import type { Range, Slot } from './slots'
import { clientRequestId } from '../../repositories/community/contract'
import { rangeIssue, tiles, windows } from './slots'

export interface Invitation { poll: string, pass: string, range: Range, expires: number }
export interface Ballot { revision: number, marks: string }
export interface Poll { id: string, range: Range, expires: number, passes: string[], ballots: Record<string, Ballot>, closed: boolean }
const codePart = /^[a-z0-9-]{10,100}$/

export function slotStart(slot: Pick<Slot, 'date' | 'start'>) {
  return Date.parse(`${slot.date}T${slot.start}:00+08:00`)
}

// Older invitations only carry a seven-day deadline. The last complete
// window can start earlier than end - duration when the grid is uneven.
export function pollDeadline(range: Range, expires: number) {
  const choices = windows(range)
  return choices.length ? Math.min(expires, slotStart(choices[choices.length - 1]!)) : 0
}

export function newPoll(range: Range, count: number, now: number): Poll {
  if (rangeIssue(range) || !Number.isInteger(count) || count < 2 || count > 50)
    throw new Error('请选有效时间，并填写 2 至 50 份邀请。')
  const expires = pollDeadline(range, now + 7 * 86400000)
  if (now >= expires)
    throw new Error('可选的开始时间都已过，请修改时间范围。')
  return { id: clientRequestId(), range: { ...range }, expires, passes: Array.from({ length: count }, () => clientRequestId()), ballots: {}, closed: false }
}

// Codes carry only the time grid and one invitation, with no personal identifiers.
export function inviteCode(poll: Poll, index: number) {
  const r = poll.range
  return ['JY1', poll.id, poll.passes[index], r.date, r.through, r.start, r.end, r.duration, poll.expires].join('/')
}

export function parseInvite(code: string, now: number): Invitation {
  const parts = code.trim().split('/')
  const [kind, poll, pass, date, through, start, end, length, expiry] = parts
  const range = { date, through, start, end, duration: Number(length) }
  if (parts.length !== 9 || kind !== 'JY1' || !codePart.test(poll) || !codePart.test(pass) || !Number.isSafeInteger(Number(expiry)) || rangeIssue(range))
    throw new Error('邀请内容无效，请复制完整邀请码。')
  const expires = pollDeadline(range, Number(expiry))
  if (now >= expires)
    throw new Error('本次邀请已过期。')
  return { poll, pass, range, expires }
}

function validMarks(marks: string, range: Range) {
  return marks === 'x' || (marks.length === tiles(range).length && /^[01]+$/.test(marks))
}

export function replyCode(invite: Invitation, revision: number, marks: string) {
  if (!Number.isSafeInteger(revision) || revision < 1 || !validMarks(marks, invite.range))
    throw new Error('答复与邀请时段不一致。')
  return ['JYR1', invite.poll, invite.pass, revision, marks].join('/')
}

export function nextBallot(latest: Ballot | undefined, viewed: Ballot | undefined, marks: string): Ballot {
  if (latest?.marks === marks)
    return latest
  if (latest?.revision !== viewed?.revision || latest?.marks !== viewed?.marks)
    throw new Error('这份答复已在其他窗口更改，请重新打开邀请码核对。')
  return { revision: (latest?.revision ?? 0) + 1, marks }
}

export function collectReply(poll: Poll, code: string, now: number): Poll {
  if (poll.closed || now >= pollDeadline(poll.range, poll.expires))
    throw new Error('投票已经截止。')
  const parts = code.trim().split('/')
  const [kind, id, pass, seq, marks] = parts
  if (parts.length !== 5 || kind !== 'JYR1' || id !== poll.id || !poll.passes.includes(pass) || !validMarks(marks, poll.range))
    throw new Error('这份答复与当前投票不匹配。')
  const revision = Number(seq)
  if (!Number.isSafeInteger(revision) || revision < 1 || String(revision) !== seq)
    throw new Error('答复版本无效。')
  const prior = poll.ballots[pass]
  if (prior && prior.revision >= revision) {
    if (prior.revision === revision && prior.marks === marks)
      return poll
    throw new Error('已有更新的答复，请收取成员最新的答复码。')
  }
  return { ...poll, ballots: { ...poll.ballots, [pass]: { revision, marks } } }
}

export function pollResults(poll: Poll) {
  const replies = poll.passes.map(pass => poll.ballots[pass]).filter(reply => reply && reply.marks !== 'x' && validMarks(reply.marks, poll.range))
  const ranked = windows(poll.range).map(slot => ({
    ...slot,
    count: replies.filter(b => b.marks.slice(slot.index, slot.index + slot.size) === '1'.repeat(slot.size)).length,
  })).sort((a, b) => b.count - a.count || a.index - b.index)
  return { replied: replies.length, pending: poll.passes.length - replies.length, ranked }
}
