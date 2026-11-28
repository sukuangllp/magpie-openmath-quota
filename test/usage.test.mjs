import assert from 'node:assert/strict'
import test from 'node:test'
import plugin, { testing } from '../index.mjs'

const { accountLabel, authCredentials, credential, fromModelList, fromQuota, safeUrl, teamId } = testing
const weekly = { window: 'week', spent_usd: 31.234, limit_usd: 500, resets_at: '2026-12-04T07:19:25Z' }
const hourly = { window: '5h', spent_usd: 3, limit_usd: 500, resets_at: '2026-11-28T18:00:00Z' }
const model = { id: 'provider/model', display_name: 'Model One', context_window: 200000, input_modalities: ['text', 'image'], capabilities: { attachment: true, reasoning: true }, supported_reasoning_efforts: ['low', 'medium', 'high'] }
const account = { key: 'model-one', metadata: { teamId: 'team-one', platformApiKey: 'platform-one' } }

test('only the default export is a plugin entry', async () => {
  const module = await import('../index.mjs')
  assert.deepEqual(Object.entries(module).filter(([, value]) => typeof value === 'function').map(([name]) => name), ['default'])
  const hooks = await module.default()
  assert.equal(hooks.auth.single, undefined)
  assert.equal(hooks.auth.provider, 'openmath-quota')
  assert.match(hooks.auth.icon, /^data:image\/svg\+xml;base64,/)
  assert.equal(hooks.auth.methods[0].keyless, true)
  assert.deepEqual(hooks.auth.methods[0].prompts.map(({ key }) => key), ['modelApiKey', 'platformApiKey', 'teamId', 'displayName'])
  assert.match(hooks.auth.methods[0].prompts[0].validate(''), /Model API key/)
  assert.equal(hooks.auth.methods[0].prompts[2].condition({ platformApiKey: '' }), false)
})

test('the weekly quota keeps used share, USD amounts and reset minutes', () => {
  assert.deepEqual(fromQuota({ windows: [hourly, weekly] }), {
    user: 'Open Math', signIn: 'kept', windows: [{
      name: '周额度', used: 6.2468, amount: 31.23, limit: 500,
      unit: 'USD', resetsAt: '2026-12-04T07:19:25.000Z', span: 604800,
    }],
  })
  for (const payload of [{ windows: [hourly] }, { windows: [{ ...weekly, spent_usd: 'bad' }] }, {}]) assert.ok(fromQuota(payload).error)
})

test('model discovery maps capabilities and reasoning levels', () => {
  const models = fromModelList({ data: [model, { id: 'plain', name: 'Plain', context_length: 4096, input: ['text'], supported_reasoning_efforts: [] }] })
  assert.deepEqual(models['provider/model'].modalities, { input: ['text', 'image'], output: ['text'] })
  assert.deepEqual(Object.keys(models['provider/model'].variants), ['low', 'medium', 'high'])
  assert.equal(models['provider/model'].reasoning, true)
  assert.equal(models['provider/model'].attachment, true)
  assert.equal(models['provider/model'].limit.context, 200000)
  assert.equal(models.plain.limit.context, 4096)
  assert.deepEqual(models.plain.variants, {})
  assert.equal(models.plain.reasoning, false)
})

test('login initialization fails without a saved account instead of throwing', async () => {
  const hooks = await plugin()
  const result = await hooks.auth.methods[0].authorize({})
  assert.equal(result.type, 'failed')
  assert.match(result.error, /Model API key/)
})

test('one login validates both services and returns separate credentials', async () => {
  const hooks = await plugin()
  const calls = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    calls.push({ url, key: init.headers.Authorization })
    return { ok: true, json: async () => url.endsWith('/models') ? { data: [model] } : { windows: [hourly, weekly] } }
  }
  try {
    const result = await hooks.auth.methods[0].authorize({ modelApiKey: 'model-secret', platformApiKey: 'platform-secret', teamId: 'team-secret', displayName: '  Main  ' })
    assert.deepEqual(result, { type: 'success', key: 'model-secret', accountId: 'Main', metadata: { teamId: 'team-secret', platformApiKey: 'platform-secret', displayName: 'Main' } })
    assert.deepEqual(calls.map((call) => call.key), ['Bearer model-secret', 'Bearer platform-secret'])
  } finally { globalThis.fetch = originalFetch }
})

test('each multi-account loader and model request uses only its model key', async () => {
  const hooks = await plugin()
  const first = await hooks.auth.loader(async () => account)
  const second = await hooks.auth.loader(async () => ({ key: 'model-two', metadata: { teamId: 'team-two', platformApiKey: 'platform-two' } }))
  assert.equal(first.apiKey, 'model-one')
  assert.equal(second.apiKey, 'model-two')
  assert.equal(first.baseURL, 'https://os.openmathmodel.org/v1')
  const originalFetch = globalThis.fetch
  const authorization = []
  globalThis.fetch = async (_url, init) => { authorization.push(init.headers.Authorization); return { ok: true, json: async () => ({ data: [model] }) } }
  try {
    await hooks.provider.models({}, { auth: { key: 'model-one' } })
    await hooks.provider.models({}, { auth: { key: 'model-two' } })
  } finally { globalThis.fetch = originalFetch }
  assert.deepEqual(authorization, ['Bearer model-one', 'Bearer model-two'])
})

test('inference-only login keeps quota credentials optional', async () => {
  const hooks = await plugin()
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ data: [model] }) })
  try {
    const result = await hooks.auth.methods[0].authorize({ modelApiKey: 'model-secret', displayName: 'Models' })
    assert.deepEqual(result, { type: 'success', key: 'model-secret', accountId: 'Models', metadata: { displayName: 'Models' } })
    assert.deepEqual(await hooks.auth.usage(async () => ({ key: result.key, metadata: result.metadata })), { windows: [] })
  } finally { globalThis.fetch = originalFetch }
})

test('the sign-in finds a single team and requires a choice for multiple teams', async (context) => {
  const hooks = await plugin()
  const inputs = { modelApiKey: 'model-one', platformApiKey: 'platform-one', teamId: '' }
  let teams = [{ id: 'team-one' }]
  context.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.endsWith('/models')) return { ok: true, json: async () => ({ data: [model] }) }
    assert.equal(init.headers.Authorization, 'Bearer platform-one')
    if (url.endsWith('/orgs')) return { ok: true, json: async () => ({ orgs: teams }) }
    assert.deepEqual(JSON.parse(init.body), { team: 'team-one' })
    return { ok: true, json: async () => ({ windows: [weekly] }) }
  })
  const signedIn = await hooks.auth.methods[0].authorize(inputs)
  assert.equal(signedIn.metadata.teamId, 'team-one')
  teams = [...teams, { id: 'team-two' }]
  const failed = await hooks.auth.methods[0].authorize(inputs)
  assert.equal(failed.type, 'failed')
  assert.match(failed.error, /choose which team/)
})

test('model and quota sign-in errors identify the rejected inputs', async (context) => {
  const hooks = await plugin()
  const inputs = { modelApiKey: 'model-one', platformApiKey: 'platform-one', teamId: 'team-one' }
  let modelAccepted = false
  context.mock.method(globalThis, 'fetch', async (url) => url.endsWith('/models') && modelAccepted
    ? { ok: true, json: async () => ({ data: [model] }) }
    : { ok: false, status: 401 })
  assert.match((await hooks.auth.methods[0].authorize(inputs)).error, /Model API key.*401/)
  modelAccepted = true
  const failed = await hooks.auth.methods[0].authorize(inputs)
  assert.match(failed.error, /Platform API key and team UUID.*401/)
  assert.doesNotMatch(failed.error, /model-one|platform-one|team-one/)
})

test('quota requests use Platform keys, not the inference or display-name fields', async () => {
  const hooks = await plugin()
  const calls = []
  const fetch = async (url, init) => {
    calls.push({ url, key: init.headers.Authorization, body: JSON.parse(init.body) })
    return { ok: true, status: 200, json: async () => ({ windows: [hourly, weekly] }) }
  }
  const first = await hooks.auth.usage(async () => account, null, { fetch })
  const second = await hooks.auth.usage(async () => ({ key: 'model-two', accountId: 'display', metadata: { accountId: 'team-two', platformApiKey: 'platform-two' } }), null, { fetch })
  assert.equal(first.windows.length, 1)
  assert.equal(second.windows.length, 1)
  assert.deepEqual(calls.map((call) => call.key), ['Bearer platform-one', 'Bearer platform-two'])
  assert.deepEqual(calls.map((call) => call.body), [{ team: 'team-one' }, { team: 'team-two' }])
  assert.ok(calls.every((call) => call.url === 'https://os.openmathmodel.org/v1/org_model_usage'))
})

test('inference and quota failures contain no credentials', async () => {
  const hooks = await plugin()
  const failure = await hooks.auth.usage(async () => account, null, { fetch: async () => ({ ok: false, status: 401 }) })
  assert.equal(failure.signIn, undefined)
  assert.match(failure.error, /Platform API key and team UUID/)
  for (const secret of Object.values(authCredentials(account))) assert.doesNotMatch(failure.error, new RegExp(secret))
  assert.equal(accountLabel({}), 'Open Math')
})

test('user input and request destinations are validated', () => {
  assert.equal(teamId(' custom_team-123 '), 'custom_team-123')
  for (const value of ['', 'team=team', 'team\nother', '../secret']) assert.throws(() => teamId(value))
  for (const value of ['', 'bad secret', ' \n ']) assert.throws(() => credential(value, 'test key'))
  const insecure = ['http://localhost:8792/v1', 'https://example.invalid/#private']
  insecure.push('https://user:' + 'pass' + '@example.invalid')
  for (const base of insecure) assert.throws(() => safeUrl(base, 'models'))
})

test('config supplies OpenAI-compatible inference through Magpie', async () => {
  const hooks = await plugin()
  const cfg = { provider: { keep: { api: 'https://unchanged.example.invalid' } } }
  await hooks.config(cfg)
  const id = ['openmath', 'quota'].join('-')
  assert.deepEqual(cfg.provider[id], { name: 'Open Math', npm: '@ai-sdk/openai-compatible', api: 'https://os.openmathmodel.org/v1', models: {} })
  assert.equal(cfg.provider.keep.api, 'https://unchanged.example.invalid')
})
