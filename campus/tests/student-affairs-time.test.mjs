import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import process from 'node:process'
// eslint-disable-next-line test/no-import-node-test
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import './helpers/app-loader.mjs'

const { affairTimeStatus, affairDeadlineHint, formatAffairDate } = await import('../src/utils/student-affairs.ts')
const affair = { id: 'time-test', title: '日期回归', category: 'other', summary: '', verificationStatus: 'verified', startAt: '2026-10-09', deadline: '2026-10-09' }

test('date-only boundaries use the full Beijing day', () => {
  assert.equal(affairTimeStatus(affair, new Date('2026-10-08T15:59:59.999Z')), 'upcoming')
  assert.equal(affairTimeStatus(affair, new Date('2026-10-08T16:00:00Z')), 'open')
  assert.equal(affairTimeStatus(affair, new Date('2026-10-09T15:59:59.999Z')), 'open')
  assert.equal(affairTimeStatus(affair, new Date('2026-10-09T16:00:00Z')), 'ended')
})

test('mixed date and timestamp preserve the exact instant', () => {
  const mixed = { ...affair, deadline: '2026-10-09T06:00:00+08:00' }
  assert.equal(affairTimeStatus(mixed, new Date('2026-10-09T05:00:00+08:00')), 'open')
  assert.equal(affairTimeStatus(mixed, new Date('2026-10-09T06:00:00.001+08:00')), 'ended')
  assert.equal(formatAffairDate('2026-10-08T22:00:00Z'), '2026年10月9日 06:00')
  assert.equal(formatAffairDate('2026-10-09'), '2026年10月9日')
})

test('deadline hints use Beijing calendar dates across UTC midnight', () => {
  assert.equal(affairDeadlineHint(affair, new Date('2026-10-08T15:00:00Z')), '明天截止')
  assert.equal(affairDeadlineHint(affair, new Date('2026-10-08T16:00:00Z')), '今天截止')
  assert.equal(affairDeadlineHint(affair, new Date('2026-10-09T16:00:00Z')), '已截止')
})

test('invalid or ambiguous dates fail closed', () => {
  for (const value of ['2026-02-30', '2026-02-30T06:00:00+08:00', '2026-10-09T06:00:00', '2026-13-01']) {
    assert.equal(affairTimeStatus({ ...affair, startAt: value }), 'unknown')
    assert.equal(formatAffairDate(value), '')
  }
  assert.equal(affairTimeStatus({ ...affair, deadline: '2026-10-08' }), 'unknown')
})

if (!process.env.AFFAIR_DATE_TEST_CHILD) {
  test('the same assertions pass on devices in three time zones', () => {
    for (const zone of ['Asia/Shanghai', 'UTC', 'America/Los_Angeles']) {
      execFileSync(process.execPath, ['--test', fileURLToPath(import.meta.url)], {
        env: { ...process.env, TZ: zone, AFFAIR_DATE_TEST_CHILD: '1' },
        stdio: 'pipe',
      })
    }
  })
}
