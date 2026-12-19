/**
 * Tests for `@local/dsh-deepseek-balance`.
 *
 * Two layers:
 *  1. pure unit tests for the money formatting (client half) and the tariff
 *     fold (host half);
 *  2. a recomputation over this machine's real session logs: the fold is run
 *     on a durable log and its token totals are checked against an independent,
 *     dict-based recomputation of the same accounting rules.
 *
 * Run with `node --test test/`.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zstdDecompressSync } from 'node:zlib'

const here = fileURLToPath(new URL('.', import.meta.url))
const root = join(here, '..')

/* ------------------------------------------------------------- client half */

function loadClientHalf() {
  let loaded
  const fakeRequire = (id) => {
    if (id === 'react') {
      return {
        createElement: () => null,
        Fragment: 'fragment',
        useRef: () => ({ current: null }),
        useState: () => [null, () => {}],
        useEffect: () => {},
      }
    }
    if (id === 'react-dom') return { createPortal: () => null }
    throw new Error(`unexpected require: ${id}`)
  }
  const sandbox = {
    __ModuleLoader__: {
      load: ({ factory }) => {
        loaded = factory(fakeRequire)
      },
    },
  }
  const source = readFileSync(join(root, 'client.js'), 'utf8')
  // The bundle is a lazy-CJS artifact: give it its own `window` and nothing else.
  new Function('window', source)(sandbox)
  assert.ok(loaded !== undefined, 'client bundle did not register a factory')
  return loaded.__internals
}

const client = loadClientHalf()

test('formatBalance follows Platform Web rules', () => {
  const cases = [
    ['12.34', 'CNY', '¥12.34'],
    ['12.345', 'CNY', '¥12.34'],
    ['0.005', 'CNY', '<¥0.01'],
    ['0.01', 'CNY', '¥0.01'],
    ['0', 'CNY', '¥0.00'],
    ['0.00', 'CNY', '¥0.00'],
    ['0.10', 'CNY', '¥0.10'],
    ['1234567.891', 'CNY', '¥1,234,567.89'],
    ['-0.004', 'CNY', '-¥0.01'],
    ['-1.239', 'CNY', '-¥1.23'],
    ['7.5', 'USD', '$7.50'],
  ]
  for (const [raw, currency, expected] of cases) {
    assert.equal(client.formatBalance(raw, currency), expected, `${raw} ${currency}`)
  }
})

test('formatCost keeps sub-cent precision and never fabricates a number', () => {
  assert.equal(client.formatCost(0, 'CNY'), '¥0.0000')
  assert.equal(client.formatCost(50, 'CNY'), '<¥0.0001')
  assert.equal(client.formatCost(87700, 'CNY'), '¥0.0877')
  assert.equal(client.formatCost(1000000, 'CNY'), '¥1.00')
  assert.equal(client.formatCost(12350000, 'CNY'), '¥12.35')
})

test('formatTokens uses compact K/M', () => {
  assert.equal(client.formatTokens(999), '999')
  assert.equal(client.formatTokens(1500), '1.5K')
  assert.equal(client.formatTokens(1234567), '1.2M')
})

test('translator falls back to zh instead of leaking a raw key', () => {
  const t = client.translatorOf(undefined)
  assert.equal(t('cost.title'), '本次会话花费')
  assert.equal(t('cost.updated', { time: '20:41:07' }), '更新于 20:41:07')
})

/* --------------------------------------------------------------- host half */

const host = await import(join(root, 'index.js'))
const { tierOf, foldSessionCost, priceSession, resolvePricing } = host.__internals
const defaults = resolvePricing()

/** Beijing wall time to epoch ms. */
function beijing(year, month, day, hour, minute) {
  return Date.UTC(year, month - 1, day, hour - 8, minute, 0, 0)
}

test('peak windows follow the official Beijing-time schedule', () => {
  // 2026-11-06 is a Friday.
  assert.equal(tierOf(beijing(2026, 11, 6, 8, 59), defaults.tariff), 'idle')
  assert.equal(tierOf(beijing(2026, 11, 6, 9, 0), defaults.tariff), 'peak')
  assert.equal(tierOf(beijing(2026, 11, 6, 11, 59), defaults.tariff), 'peak')
  assert.equal(tierOf(beijing(2026, 11, 6, 12, 0), defaults.tariff), 'idle')
  assert.equal(tierOf(beijing(2026, 11, 6, 13, 59), defaults.tariff), 'idle')
  assert.equal(tierOf(beijing(2026, 11, 6, 14, 0), defaults.tariff), 'peak')
  assert.equal(tierOf(beijing(2026, 11, 6, 17, 59), defaults.tariff), 'peak')
  assert.equal(tierOf(beijing(2026, 11, 6, 18, 0), defaults.tariff), 'idle')
  // 2026-11-07 is a Saturday: always off-peak.
  assert.equal(tierOf(beijing(2026, 11, 7, 10, 0), defaults.tariff), 'idle')
})

function usageEvent(turn, step, time, usage, model = 'deepseek-flash') {
  return {
    type: 'assistant/message',
    time,
    data: {
      turn,
      step,
      usage,
      message: { role: 'assistant', source: { kind: 'model', provider: 'deepseek-account', model } },
    },
  }
}

test('the fold replaces a repeated sample and bills a retry separately', () => {
  const peak = beijing(2026, 11, 6, 10, 0)
  const events = [
    { type: 'request/context', time: peak, data: { provider: 'deepseek-account', model: 'deepseek-flash', contextWindow: 1048576 } },
    usageEvent(1, 1, peak, { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 500, cacheWriteTokens: 0, totalTokens: 1600 }),
    // A second settlement for the same step replaces the first.
    usageEvent(1, 1, peak, { inputTokens: 1200, outputTokens: 100, cacheReadTokens: 500, cacheWriteTokens: 0, totalTokens: 1800 }),
    // A retry of step 2 is billed on top of the failed attempt.
    usageEvent(1, 2, peak, { inputTokens: 10, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 11 }),
    { type: 'llm/retry-started', time: peak, data: { turn: 1, step: 2 } },
    usageEvent(1, 2, peak, { inputTokens: 20, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 22 }),
  ]
  const folded = foldSessionCost(events, defaults.tariff)
  assert.equal(folded.routes.length, 1)
  const route = folded.routes[0]
  assert.deepEqual(route.peak, { miss: 1200 + 10 + 20, hit: 500, write: 0, out: 100 + 1 + 2 })
  assert.deepEqual(route.idle, { miss: 0, hit: 0, write: 0, out: 0 })
  const priced = priceSession(events, 0, defaults)
  // Peak Flash: 2 CNY per 1M cache-miss, 0.04 per 1M cache-hit, 8 per 1M output.
  const expected = Math.round(1230 * 2 + 500 * 0.04 + 103 * 8)
  assert.equal(priced.totalMicros, expected)
  assert.equal(priced.currency, 'CNY')
  assert.equal(priced.models[0].model, 'deepseek-flash')
  assert.equal(priced.priced, true)
})

test('an unpriced model is excluded from the total, never guessed', () => {
  const time = beijing(2026, 11, 6, 10, 0)
  const events = [usageEvent(1, 1, time, { inputTokens: 1000, outputTokens: 100 }, 'some-new-model')]
  const priced = priceSession(events, 0, defaults)
  assert.equal(priced.totalMicros, 0)
  assert.equal(priced.priced, false)
  assert.deepEqual(priced.unpricedModels, [{ provider: 'deepseek-account', model: 'some-new-model' }])
})

test('an off-peak sample is priced at half the peak rate', () => {
  const idle = beijing(2026, 11, 6, 20, 0)
  const events = [usageEvent(1, 1, idle, { inputTokens: 1_000_000, outputTokens: 0 })]
  const priced = priceSession(events, 0, defaults)
  assert.equal(priced.totalMicros, 1_000_000) // 1M tokens × 1 CNY/1M, in micro-CNY
})

/* -------------------------------------------------- real session recompute */

function findSessionLogs() {
  const base = join(homedir(), '.dsh', 'sessions')
  if (!existsSync(base)) return []
  const found = []
  for (const workspace of readdirSync(base)) {
    const dir = join(base, workspace)
    let entries
    try {
      entries = readdirSync(dir)
    } catch {
      continue
    }
    for (const session of entries) {
      const file = join(dir, session, 'session.v4.jsonl.zstd')
      if (existsSync(file)) found.push(file)
    }
  }
  return found
}

/** Independent dict-based recomputation of the sample-replacement rule. */
function recomputeTokens(events) {
  const byStep = new Map()
  let last = null
  for (const event of events) {
    if (event === null || typeof event !== 'object') continue
    if (event.type === 'llm/retry-started') {
      if (last !== null && last.turn === event.data?.turn && last.step === event.data?.step) last = null
      continue
    }
    if (event.type !== 'assistant/message' && event.type !== 'assistant/attempt') continue
    const usage = event.data?.usage
    if (usage === undefined || !Number.isSafeInteger(usage.inputTokens) || !Number.isSafeInteger(usage.outputTokens)) continue
    const turn = event.data.turn
    const step = event.data.step
    if (!Number.isSafeInteger(turn) || !Number.isSafeInteger(step)) continue
    const key = `${turn}:${step}`
    const bucket = {
      miss: usage.inputTokens,
      hit: usage.cacheReadTokens ?? 0,
      write: usage.cacheWriteTokens ?? 0,
      out: usage.outputTokens,
    }
    if (last !== null && last.key === key) byStep.delete(key)
    byStep.set(key, bucket)
    last = { key, turn, step }
  }
  let total = 0
  for (const bucket of byStep.values()) total += bucket.miss + bucket.hit + bucket.write + bucket.out
  return total
}

test('the fold reproduces the real session log token accounting', () => {  const logs = findSessionLogs()
  if (logs.length === 0) {
    console.log('no session logs found; skipping the real-log check')
    return
  }
  let checked = 0
  for (const file of logs.slice(0, 12)) {
    let events
    try {
      events = zstdDecompressSync(readFileSync(file))
        .toString('utf8')
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => JSON.parse(line))
    } catch {
      continue
    }
    const messageCount = events.filter((event) => event.type === 'assistant/message').length
    if (messageCount === 0) continue

    const folded = foldSessionCost(events, defaults.tariff)
    const foldedTokens = folded.routes.reduce(
      (sum, route) => sum + Object.values(route.peak).reduce((a, b) => a + b, 0) + Object.values(route.idle).reduce((a, b) => a + b, 0),
      0,
    )
    const expected = recomputeTokens(events)
    assert.equal(foldedTokens, expected, `token total mismatch in ${file}`)

    const priced = priceSession(events, 0, defaults)
    assert.equal(priced.ok, true)
    assert.ok(Number.isSafeInteger(priced.totalMicros) && priced.totalMicros >= 0, `bad cost in ${file}`)
    for (const model of priced.models) {
      assert.notEqual(model.model, '', `unnamed route in ${file}`)
    }
    checked += 1
  }
  assert.ok(checked > 0, 'no session log with assistant messages was checked')
  console.log(`recomputed ${checked} real session log(s)`)
})

/* ------------------------------------------------------- the HTTP handler */

test('the cost handler serves priced JSON, caches, and maps failures', async () => {
  const peak = beijing(2026, 11, 6, 10, 0)
  const events = [
    usageEvent(1, 1, peak, { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 }),
    { type: 'request/context', time: peak, data: { provider: 'deepseek-account', model: 'deepseek-flash' } },
  ]
  const pricing = resolvePricing()
  const handler = host.__internals.createCostHandler(
    {
      sessionQuery: {
        async readSession(id) {
          if (id === 'missing') {
            const error = new Error('gone')
            error.code = 'SESSION_QUERY_SESSION_NOT_FOUND'
            throw error
          }
          return { events, inheritedEventCount: 0 }
        },
      },
    },
    () => pricing,
  )

  const response = await handler({ url: 'http://localhost/api/dsh-deepseek-balance/cost?session=abc' })
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.ok, true)
  // 1000 uncached input × 2 CNY/1M + 100 output × 8 CNY/1M, in micro-CNY.
  assert.equal(body.totalMicros, 1000 * 2 + 100 * 8)
  assert.equal(body.pricingVersion, defaults.pricingVersion)

  // A second hover within the cache window reuses the same response body.
  const cached = await (await handler({ url: 'http://localhost/api/dsh-deepseek-balance/cost?session=abc' })).json()
  assert.equal(cached.computedAt, body.computedAt)

  assert.equal((await handler({ url: 'http://localhost/api/dsh-deepseek-balance/cost' })).status, 400)
  assert.equal((await handler({ url: 'http://localhost/api/dsh-deepseek-balance/cost?session=..%2Fetc' })).status, 400)

  const missing = await handler({ url: 'http://localhost/api/dsh-deepseek-balance/cost?session=missing' })
  assert.equal(missing.status, 404)
  assert.equal((await missing.json()).error, 'session-not-found')
})

