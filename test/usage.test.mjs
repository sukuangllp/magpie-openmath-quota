import assert from 'node:assert/strict'
import test from 'node:test'
import { OpenMathQuotaPlugin, fromQuota, requestUrl, teamId } from '../index.mjs'

const weekly = { window: 'week', spent_usd: 31.234, limit_usd: 500, resets_at: '2026-12-04T07:19:25Z' }
const hourly = { window: '5h', spent_usd: 3, limit_usd: 500, resets_at: '2026-11-28T18:00:00Z' }

test('only the weekly USD window is exposed by default', () => {
  assert.deepEqual(fromQuota({ windows: [hourly, weekly] }), {
    user: 'Open Math', signIn: 'kept', windows: [{
      name: '周额度', used: 6.2468, amount: 31.23, limit: 500,
      unit: 'USD', resetsAt: '2026-12-04T07:19:25.000Z', span: 604800,
    }],
  })
})

test('both supported windows can be returned without reversing used and remaining', () => {
  const result = fromQuota({ windows: [hourly, weekly] }, { ignoreFiveHours: false })
  assert.equal(result.windows[0].name, '5 小时')
  assert.equal(result.windows[0].used, 0.6)
  assert.equal(result.windows[0].span, 18000)
})

test('a missing or malformed weekly quota is an error', () => {
  assert.equal(fromQuota({ windows: [hourly] }).windows, undefined)
  assert.equal(fromQuota({ windows: [{ ...weekly, spent_usd: 'bad' }] }).windows, undefined)
  assert.equal(fromQuota({}).error, 'Open Math returned an unexpected quota response.')
})

test('team UUID validation does not put arbitrary text in the request body', () => {
  assert.equal(teamId(' custom_team-123 '), 'custom_team-123')
  for (const value of ['', 'team=team', 'team\nother', '../secret']) assert.throws(() => teamId(value))
})

test('optional endpoint overrides cannot embed credentials or another scheme', () => {
  assert.equal(requestUrl({}), 'https://os.openmathmodel.org/v1/org_model_usage')
  assert.equal(requestUrl({ metadata: { apiUrl: 'https://quota.example.invalid/v1/quota' } }), 'https://quota.example.invalid/v1/quota')
  for (const apiUrl of ['http://localhost:8792/v1/quota', 'https://user:password@example.invalid/', 'https://example.invalid/#private']) {
    assert.throws(() => requestUrl({ metadata: { apiUrl } }))
  }
})

test('the plugin reconciles the structure without reconfiguring model providers', async () => {
  const plugin = await OpenMathQuotaPlugin()
  const cfg = { provider: { keep: { api: 'https://unchanged.example.invalid' } } }
  await plugin.config(cfg)
  assert.equal(Object.keys(plugin.auth.config ?? {}).length, 0)
  assert.deepEqual(cfg.provider[plugin.auth.provider].models, {})
  assert.equal(cfg.provider.keep.api, 'https://unchanged.example.invalid')
})

test('the API request uses the stored account credentials and validates the team before fetching', async () => {
  const plugin = await OpenMathQuotaPlugin()
  let call
  const ctx = {
    fetch: async (...args) => {
      call = args
      return { ok: true, json: async () => { throw new Error('stop after request capture') } }
    },
  }
  const auth = { key: 'replaced-in-test', metadata: { accountId: 'valid_team-1' } }
  const captured = await plugin.auth.usage(async () => auth, null, ctx)
  assert.match(captured.error, /stop after request capture/)
  assert.equal(call[0], 'https://os.openmathmodel.org/v1/org_model_usage')
  assert.equal(call[1].method, 'POST')
  assert.equal(call[1].headers.Authorization, 'Bearer replaced-in-test')
  assert.deepEqual(JSON.parse(call[1].body), { team: 'valid_team-1' })

  let called = false
  const result = await plugin.auth.usage(async () => ({ key: 'unused', metadata: { accountId: 'invalid=team' } }), null, { fetch: async () => { called = true } })
  assert.equal(called, false)
  assert.match(result.error, /team UUID/)
})

test('a successful reply or auth failure becomes a quota card or an error, without leaking the key', async () => {
  const plugin = await OpenMathQuotaPlugin()
  const auth = { key: 'DO-NOT-RETURN', metadata: { accountId: 'valid_team-1' } }
  const success = await plugin.auth.usage(async () => auth, null, { fetch: async () => ({ ok: true, json: async () => ({ windows: [hourly, weekly] }) }) })
  assert.equal(success.signIn, 'kept')
  assert.equal(success.windows.length, 1)
  const failure = await plugin.auth.usage(async () => auth, null, { fetch: async () => ({ ok: false, status: 401 }) })
  assert.match(failure.error, /401/)
  assert.doesNotMatch(failure.error, /DO-NOT-RETURN/)
})
