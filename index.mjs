const PROVIDER = 'openmath-quota'
const DEFAULT_API_URL = 'https://os.openmathmodel.org/v1/org_model_usage'
const TEAM_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,254}$/

export function teamId(value) {
  const id = String(value ?? '').trim()
  if (!TEAM_ID_PATTERN.test(id)) throw new Error('Enter your team UUID (run `openmath-platform call account \'{}\'` if needed)')
  return id
}

export function fromQuota(payload, { ignoreFiveHours = true } = {}) {
  if (!Array.isArray(payload?.windows)) return { error: 'Open Math returned an unexpected quota response.' }
  const windows = []
  for (const window of payload.windows) {
    if (ignoreFiveHours && window.window === '5h') continue
    if (!['5h', 'week'].includes(window.window)) continue
    const limit = Number(window.limit_usd)
    const spent = Number(window.spent_usd)
    const reset = Date.parse(window.resets_at)
    if (!(limit > 0) || !Number.isFinite(spent) || !Number.isFinite(reset)) continue
    windows.push({
      name: window.window === 'week' ? '周额度' : '5 小时',
      used: Math.min(100, Math.max(0, spent / limit * 100)),
      amount: Math.round(spent * 100) / 100,
      limit,
      unit: 'USD',
      resetsAt: new Date(reset).toISOString(),
      span: window.window === 'week' ? 604800 : 18000,
    })
  }
  if (!windows.some((window) => window.name === '周额度')) {
    return { error: 'Open Math returned no weekly quota window.' }
  }
  return { user: 'Open Math', signIn: 'kept', windows }
}

export function requestUrl(auth) {
  const override = String(auth?.metadata?.apiUrl ?? '').trim()
  if (!override) return DEFAULT_API_URL
  const url = new URL(override)
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('An optional API endpoint override must use HTTPS and contain no credentials.')
  }
  return url.href
}

export async function OpenMathQuotaPlugin() {
  return {
    config: async (cfg) => {
      cfg.provider ??= {}
      cfg.provider[PROVIDER] ??= {
        name: 'Open Math',
        npm: '@ai-sdk/openai-compatible',
        api: 'https://os.openmathmodel.org/v1',
        models: {},
      }
    },
    auth: {
      provider: PROVIDER,
      methods: [{
        type: 'api',
        label: 'Platform API key',
        prompts: [{
          key: 'teamId',
          message: 'Team UUID',
          type: 'text',
          placeholder: 'team-uuid',
          validate: (value) => String(value ?? '').trim() ? undefined : 'Enter your team UUID',
        }, {
          key: 'displayName',
          message: 'Account label (optional)',
          messages: { zh: '账号显示名称（可选）' },
          type: 'text',
          placeholder: 'Open Math',
        }],
        authorize: async (inputs) => ({
          type: 'success',
          key: inputs.apiKey ?? inputs.token,
          metadata: {
            accountId: teamId(inputs.teamId),
            displayName: String(inputs.displayName ?? '').trim() || 'Open Math',
          },
        }),
      }],
      usage: async (getAuth, provider, ctx) => {
        try {
          const auth = await getAuth()
          return fromQuota(await requestQuota(auth, ctx?.signal, ctx))
        } catch (error) {
          return { error: `Open Math quota query failed: ${String(error?.message ?? error).slice(0, 240)}` }
        }
      },
    },
  }
}

async function requestQuota(auth, signal, ctx) {
  const response = await (ctx?.fetch ?? globalThis.fetch)(requestUrl(auth), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${auth?.key ?? ''}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ team: teamId(auth?.metadata?.accountId ?? auth?.accountId) }),
    signal,
  })
  if (!response.ok) {
    const error = new Error(`Open Math Platform API returned HTTP ${response.status}${response.status === 401 ? ' (check the key)' : ''}`)
    if (response.status === 401 || response.status === 403) error.signIn = 'expired'
    throw error
  }
  return await response.json()
}

export const OpenMathQuota = OpenMathQuotaPlugin
export default OpenMathQuotaPlugin
