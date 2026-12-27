import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test
import test from 'node:test'
import { asyncBindingIssues } from '../scripts/weixin-async-bindings.mjs'

test('微信降级异步发送时，块内同名变量不能遮住调用方传入的 store', () => {
  const code = `
    function composer(store) {
      return async function send(parent) {
        if (store.submitting) return
        if (parent) { const store = parent.id; await save(store) }
      }
    }
  `
  assert.match(asyncBindingIssues(code).join(' '), /store/)
  assert.deepEqual(asyncBindingIssues(code.replace('const store = parent.id; await save(store)', 'const id = parent.id; await save(id)')), [])
})

test('区分共用一个异步函数的编辑分支与独立回调', () => {
  const menu = 'async function tap(canEdit) { if (canEdit) await edit(); else { const canEdit = getLabel(); show(canEdit) } }'
  assert.match(asyncBindingIssues(menu).join(' '), /canEdit/)
  const independent = 'async function tap(canEdit) { if (canEdit) await edit(); else list.map(canEdit => show(canEdit)) }'
  assert.deepEqual(asyncBindingIssues(independent), [])
  assert.deepEqual(asyncBindingIssues('function tap(flag) { if (flag) { const flag = 1; show(flag) } }'), [])
})
