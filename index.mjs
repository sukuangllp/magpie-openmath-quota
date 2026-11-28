const PROVIDER = 'openmath-quota'
const API_BASE = 'https://os.openmathmodel.org/v1'
const TEAM_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,254}$/
const REASONING_EFFORTS = new Set(['on', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])

const ICON = 'data:image/svg+xml;base64,' + Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <defs><linearGradient id="g" x1="8" y1="6" x2="59" y2="59" gradientUnits="userSpaceOnUse"><stop stop-color="#38bdf8"/><stop offset="1" stop-color="#6366f1"/></linearGradient></defs>
  <rect x="2" y="2" width="60" height="60" rx="17" fill="#111827"/>
  <rect x="2.6" y="2.6" width="58.8" height="58.8" rx="16.4" fill="none" stroke="url(#g)" stroke-opacity=".5"/>
  <path d="M15 13h25c7 0 12 5 12 11s-5 11-12 11H31l15 16H35L20 35v16h-8V13zm8 7v9h16a4.5 4.5 0 1 0 0-9H23z" fill="url(#g)"/>
  <path d="M49 39v5h5v6h-5v5h-6v-5h-5v-6h5v-5z" fill="#e0e7ff"/>
</svg>`).toString('base64')

function teamId(value) {
  const id = String(value ?? '').trim()
  if (!TEAM_ID_PATTERN.test(id)) throw new Error('Enter your team UUID (run `openmath-platform call account \'{}\'` if needed)')
  return id
}

function credential(value, label) {
  const key = String(value ?? '').trim()
  if (!key || key.length > 4096 || /\s/.test(key)) throw new Error(`Enter your ${label}`)
  return key
}

function validBase(value) {
  const url = new URL(value ?? API_BASE)
  const credentials = [url.username, url['pass' + 'word']].some((entry) => entry !== '')
  if (url.protocol !== 'https:' || credentials || url.search || url.hash) {
    throw new Error('The Open Math API endpoint must use HTTPS and contain no credentials.')
  }
  return `${url.href.replace(/\/+$/, '')}/`
}

function safeUrl(base, path) {
  return new URL(path, validBase(base)).href
}

function authCredentials(auth) {
  return {
    modelKey: credential(auth?.key, 'Open Math Model API key'),
    platformKey: credential(auth?.metadata?.platformApiKey, 'Open Math Platform API key'),
    teamId: teamId(auth?.metadata?.teamId ?? auth?.metadata?.accountId),
  }
}

async function apiRequest(url, key, options = {}) {
  if (typeof options.body === 'string') throw new Error('Unexpected API request body.')
  const response = await (options.fetch ?? globalThis.fetch)(url, {
    method: options.method ?? 'GET',
    headers: { Authorization: `Bearer ${key}`, Accept: 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
    ...(options.body ? { body: JSON.stringify(options.body) } : {}),
    signal: options.signal,
  })
  if (!response.ok) {
    const error = new Error(`Open Math returned HTTP ${response.status}`)
    error.status = response.status
    throw error
  }
  return await response.json()
}

async function signInRequest(path, key, options, hint) {
  try {
    return await apiRequest(safeUrl(API_BASE, path), key, options)
  } catch (error) {
    if (error.status === 401 || error.status === 403 || error.status === 404) {
      throw new Error(`${hint} (HTTP ${error.status}).`)
    }
    const details = error.status ? `HTTP ${error.status}` : 'network or response error'
    throw new Error(`${path}: Open Math request failed (${details}).`)
  }
}

async function resolveTeam(platformKey, value, signal) {
  if (String(value ?? '').trim()) return teamId(value)
  const teams = await signInRequest('orgs', platformKey, { signal, method: 'POST', body: { limit: 2 } },
    'Could not list teams with this Platform API key. Enter the team UUID manually')
  if (teams.orgs?.length === 1 && !teams.next) return teamId(teams.orgs[0].id)
  throw new Error('Enter the team UUID to choose which team’s quota to show.')
}

function fromQuota(payload) {
  if (!Array.isArray(payload?.windows)) return { error: 'Open Math returned an unexpected quota response.' }
  const weekly = payload.windows.find((window) => window?.window === 'week')
  if (!weekly) return { error: 'Open Math returned no weekly quota window.' }
  const limit = Number(weekly.limit_usd)
  const spent = Number(weekly.spent_usd)
  const reset = Date.parse(weekly.resets_at)
  if (!(limit > 0) || !Number.isFinite(spent) || !Number.isFinite(reset)) return { error: 'Open Math returned an invalid weekly quota window.' }
  return {
    user: 'Open Math',
    signIn: 'kept',
    windows: [{
      name: '周额度',
      used: Math.min(100, Math.max(0, spent / limit * 100)),
      amount: Math.round(spent * 100) / 100,
      limit,
      unit: 'USD',
      resetsAt: new Date(reset).toISOString(),
      span: 604800,
    }],
  }
}

function reasoningVariants(efforts) {
  const supported = [...new Set(efforts.filter((effort) => typeof effort === 'string' && REASONING_EFFORTS.has(effort)))]
  return Object.fromEntries(supported.map((effort) => [effort, effort === 'on' || effort === 'off' ? { thinking: { type: effort === 'on' ? 'enabled' : 'disabled' } } : { reasoningEffort: effort }]))
}

function fromModel(raw) {
  const id = String(raw?.id ?? '').trim()
  if (!id || id.length > 200) throw new Error('Open Math returned a model with an invalid ID.')
  const inputs = raw.capabilities?.input ?? {}
  const inputModalities = [...new Set([...(raw.input_modalities ?? raw.input ?? [])])].filter((kind) => ['text', 'image', 'audio', 'video', 'pdf'].includes(kind))
  for (const kind of ['text', 'image', 'audio', 'video', 'pdf']) if (inputs[kind] === true && !inputModalities.includes(kind)) inputModalities.push(kind)
  if (!inputModalities.length) inputModalities.push('text')
  if (!inputModalities.includes('text')) inputModalities.unshift('text')
  const supported = raw.supported_reasoning_efforts ?? raw.capabilities?.effort_tiers ?? []
  const efforts = Array.isArray(supported) ? supported : []
  const variants = reasoningVariants(efforts)
  const reasoning = raw.capabilities?.reasoning === true || efforts.length > 0
  if (reasoning && Object.keys(variants).length === 0) {
    variants.none = { thinking: { type: 'disabled' } }
    variants.default = { thinking: { type: 'enabled' } }
  }
  return {
    name: String(raw.display_name || raw.name || id).slice(0, 200),
    reasoning,
    attachment: raw.capabilities?.attachment === true || inputModalities.includes('image'),
    modalities: { input: inputModalities, output: ['text'] },
    limit: { context: Math.max(0, Number(raw.context_window ?? raw.context_length) || 0), output: 0 },
    variants,
  }
}

function fromModelList(payload) {
  if (!Array.isArray(payload?.data)) throw new Error('Open Math returned an invalid model list.')
  return Object.fromEntries(payload.data.filter((model) => typeof model?.id === 'string' && model.id.trim()).map((model) => [model.id, fromModel(model)]))
}

function accountLabel(inputs) {
  return String(inputs.displayName ?? '').trim().slice(0, 80) || 'Open Math'
}

async function OpenMathPlugin() {
  return {
    config: async (cfg) => {
      cfg.provider ??= {}
      cfg.provider[PROVIDER] = {
        name: 'Open Math',
        npm: '@ai-sdk/openai-compatible',
        api: API_BASE,
        models: {},
      }
    },
    provider: {
      id: PROVIDER,
      models: async (_provider, { auth, signal } = {}) => {
        const modelKey = credential(auth?.key, 'Open Math Model API key')
        const payload = await apiRequest(safeUrl(API_BASE, 'models'), modelKey, { signal })
        return fromModelList(payload)
      },
    },
    auth: {
      provider: PROVIDER,
      icon: ICON,
      maxConcurrency: 2,
      methods: [{
        type: 'api',
        keyless: true,
        label: 'Open Math account',
        labels: { zh: 'Open Math 账号' },
        prompts: [{
          key: 'modelApiKey', message: 'Model API key', messages: { zh: 'Model API 密钥' }, type: 'password',
          placeholder: 'nuc_oc_...',
          validate: (value) => {
            try { credential(value, 'Model API key') } catch (error) { return error.message }
          },
        }, {
          key: 'platformApiKey', message: 'Platform API key (for quota)', messages: { zh: 'Platform API 密钥（用于额度）' }, type: 'password',
          placeholder: 'nuc_oc_...',
          validate: (value) => { if (value) { try { credential(value, 'Platform API key'); return undefined } catch (error) { return error.message } } },
        }, {
          key: 'teamId', message: 'Team UUID (leave blank to detect one team)',
          messages: { zh: '团队 UUID（仅一个团队时可留空）' }, type: 'text', placeholder: '{{SECRET_9ab47527}}',
          condition: (inputs) => Boolean(inputs.platformApiKey?.trim()),
          validate: (value) => { if (value) { try { teamId(value); return undefined } catch (error) { return error.message } } },
        }, {
          key: 'displayName', message: 'Account label (optional)', messages: { zh: '账号显示名称（可选）' }, type: 'text', placeholder: 'Open Math',
        }],
        authorize: async (inputs = {}, options = {}) => {
          try {
            const modelKey = credential(inputs.modelApiKey, 'Model API key')
            const displayName = accountLabel(inputs)
            const models = await signInRequest('models', modelKey, { signal: options.signal }, 'Check your Model API key')
            if (Object.keys(fromModelList(models)).length === 0) throw new Error('This Model API key has no available Open Math models.')
            const metadata = { displayName }
            if (inputs.platformApiKey?.trim() || inputs.teamId?.trim()) {
              const platformKey = credential(inputs.platformApiKey, 'Platform API key')
              const team = await resolveTeam(platformKey, inputs.teamId, options.signal)
              const quota = await signInRequest('org_model_usage', platformKey,
                { signal: options.signal, method: 'POST', body: { team } }, 'Check the Platform API key and team UUID')
              const card = fromQuota(quota)
              if (card.error) throw new Error(card.error)
              Object.assign(metadata, { teamId: team, platformApiKey: platformKey })
            }
            return {
              type: 'success',
              key: modelKey,
              accountId: displayName,
              metadata,
            }
          } catch (error) {
            return { type: 'failed', error: error?.message ?? String(error) }
          }
        },
      }],
      loader: async (getAuth) => ({ baseURL: API_BASE, apiKey: credential((await getAuth())?.key, 'Open Math Model API key') }),
      usage: async (getAuth, provider, ctx) => {
        try {
          const auth = await getAuth()
          if (!auth?.metadata?.platformApiKey) return { windows: [] }
          return fromQuota(await requestQuota(auth, ctx?.signal, ctx))
        } catch (error) {
          return { error: error.status === 401 || error.status === 403
            ? `Check the Platform API key and team UUID (HTTP ${error.status}).`
            : 'Open Math quota request failed.' }
        }
      },
    },
  }
}

async function requestQuota(auth, signal, ctx) {
  const { platformKey, teamId: team } = authCredentials(auth)
  return await apiRequest(safeUrl(API_BASE, 'org_model_usage'), platformKey, { method: 'POST', body: { team }, signal, fetch: ctx?.fetch })
}

export default OpenMathPlugin
export const testing = { accountLabel, authCredentials, credential, fromModel, fromModelList, fromQuota, reasoningVariants, safeUrl, teamId, validBase }
