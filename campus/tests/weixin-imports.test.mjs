import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- test:app runs these fixtures with Node.
import test from 'node:test'
import vm from 'node:vm'
import { asyncBindingIssues } from '../scripts/weixin-async-bindings.mjs'
import { compactWeixinImports } from '../scripts/weixin-imports.ts'

test('缩短微信导入别名时避开异步块、外部变量和同名形参，并保留原 API 名', async () => {
  const source = `
    const common_vendor=require('./vendor'), services_api=require('./api')
    exports.save = async function (flag) {
      if (flag) { const $0 = await services_api.read(); return $0 }
      return common_vendor.send(services_api.common_vendor, $1)
    }
    exports.nested = common_vendor => common_vendor.send()
    exports.label = 'common_vendor.send'
  `
  const result = compactWeixinImports(source)
  assert.ok(result.length < source.length)
  assert.deepEqual(asyncBindingIssues(result), [])
  for (const code of [source, result]) {
    const api = {}
    vm.runInNewContext(code, {
      exports: api,
      $1: 8,
      require: name => name === './vendor' ? { send: (a, b) => a + b } : { read: async () => 7, common_vendor: 6 },
    })
    assert.equal(await api.save(false), 14)
    assert.equal(await api.save(true), 7)
    assert.equal(api.nested({ send: () => 9 }), 9)
    assert.equal(api.label, 'common_vendor.send')
  }
})

test('微信导入缩写保留对象简写、动态作用域、赋值、解构和函数内声明', () => {
  for (const code of [
    'const common_vendor=require("pkg");exports.api={common_vendor}',
    'const common_vendor=require("pkg");eval("common_vendor.send()");common_vendor.send()',
    'let common_vendor=require("pkg");common_vendor=other;common_vendor.send()',
    'const {common_vendor}=require("pkg");common_vendor.send()',
    'function load(){const common_vendor=require("pkg");return common_vendor.send()}',
  ]) {
    assert.equal(compactWeixinImports(code), code)
  }
})
