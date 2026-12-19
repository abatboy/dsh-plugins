/**
 * Host half of `@local/dsh-deepseek-balance`.
 *
 * Owns the money side of the feature: a pure fold over one Session's durable
 * log that prices every provider-reported token sample at the official
 * DeepSeek tariff, and one authenticated, on-demand HTTP route that the Web
 * client calls only when the user opens the balance chip.
 *
 * There is no subscription, no timer and no session projection here: a cost is
 * computed only when a request arrives, so an idle page costs nothing.
 *
 * The fold mirrors `@deepseek-ai/dsh-token-meter`'s accounting exactly (same
 * `turn`/`step` sample replacement, `llm/retry-started` closes the slot so a
 * retry is billed separately), so the token totals agree with the composer's
 * own usage pill.
 *
 * Tariff source (fetched 2026-11-06):
 *   https://api-docs.deepseek.com/zh-cn/quick_start/pricing
 * The table below is that page's published price in CNY per 1M tokens.
 * DeepSeek can change prices; override `models` from the profile patch layer.
 *
 * Zero imports on purpose: a profile-installed bundle reads only what the Host
 * composition exposes, never a package it does not physically depend on.
 */

/** Route the browser half calls; the connection service authenticates it. */
const COST_PATH = '/api/dsh-deepseek-balance/cost';

/** Session ids are opaque; accept only a conservative, header-safe charset. */
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** Result cache lifetime; the cache is memory-only and dies with the process. */
const CACHE_TTL_MS = 3000;

/** Bound on cached sessions, so a long-lived Host cannot grow unbounded. */
const CACHE_MAX_ENTRIES = 32;

/**
 * Peak/off-peak schedule in effect for this tariff: Beijing time (UTC+8),
 * Monday to Friday, 09:00–12:00 and 14:00–18:00 are peak; everything else,
 * including weekends, is off-peak (officially half the peak price).
 * Chinese public holidays are not detected — see the README.
 */
const DEFAULT_TARIFF = {
  utcOffsetMinutes: 480,
  weekdays: [1, 2, 3, 4, 5],
  peakWindows: [[9, 12], [14, 18]],
};

/**
 * Official prices, CNY per 1,000,000 tokens.
 * `cacheMiss` prices uncached prompt tokens and cache-write tokens (the
 * official table has no separate cache-write price).
 */
const DEFAULT_MODELS = {
  'deepseek-flash': {
    peak: { cacheHit: 0.04, cacheMiss: 2, output: 8 },
    idle: { cacheHit: 0.02, cacheMiss: 1, output: 4 },
  },
  'deepseek-v4-pro': {
    peak: { cacheHit: 0.3, cacheMiss: 9, output: 27 },
    idle: { cacheHit: 0.15, cacheMiss: 4.5, output: 13.5 },
  },
  // The docs bill the retired names at Flash prices.
  'deepseek-v4-flash': {
    peak: { cacheHit: 0.04, cacheMiss: 2, output: 8 },
    idle: { cacheHit: 0.02, cacheMiss: 1, output: 4 },
  },
  'deepseek-v4-flash-vision-exp': {
    peak: { cacheHit: 0.04, cacheMiss: 2, output: 8 },
    idle: { cacheHit: 0.02, cacheMiss: 1, output: 4 },
  },
};

const DEFAULT_PRICING = {
  currency: 'CNY',
  pricingVersion: '2026-11-06',
  pricingUrl: 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing',
  tariff: DEFAULT_TARIFF,
  models: DEFAULT_MODELS,
};

/* ------------------------------------------------------------------ config */

function finitePrice(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function priceTier(source) {
  if (source === null || typeof source !== 'object') return undefined;
  const cacheHit = finitePrice(source.cacheHit);
  const cacheMiss = finitePrice(source.cacheMiss);
  const output = finitePrice(source.output);
  if (cacheHit === undefined || cacheMiss === undefined || output === undefined) return undefined;
  return { cacheHit, cacheMiss, output };
}

function normalizeTariff(raw) {
  const size = raw !== null && typeof raw === 'object' ? raw : {};
  const offset = finitePrice(size.utcOffsetMinutes);
  const weekdays = Array.isArray(size.weekdays)
    ? size.weekdays.filter((value) => Number.isInteger(value) && value >= 0 && value <= 6)
    : [];
  const windows = Array.isArray(size.peakWindows)
    ? size.peakWindows.filter(
        (window) =>
          Array.isArray(window) &&
          window.length === 2 &&
          window.every((value) => Number.isInteger(value) && value >= 0 && value <= 24) &&
          window[0] < window[1],
      )
    : [];
  return {
    utcOffsetMinutes: offset !== undefined ? offset : DEFAULT_TARIFF.utcOffsetMinutes,
    weekdays: weekdays.length > 0 ? weekdays : DEFAULT_TARIFF.weekdays.slice(),
    peakWindows: windows.length > 0 ? windows : DEFAULT_TARIFF.peakWindows.map((window) => window.slice()),
  };
}

/**
 * Merge the row's config over the shipped defaults. Every unknown or malformed
 * field falls back to the default instead of failing the plugin: a wrong price
 * must never silently become a wrong bill.
 * @param config - the row config from cordis.patch.yml, or undefined.
 * @returns resolved pricing, tariff, and a list of rejected keys.
 */
function resolvePricing(config) {
  const raw = config !== null && typeof config === 'object' ? config : {};
  const rejected = [];
  const models = {};
  for (const [id, entry] of Object.entries(DEFAULT_MODELS)) {
    models[id] = { peak: { ...entry.peak }, idle: { ...entry.idle } };
  }
  const overrides = raw.models;
  if (overrides !== undefined && overrides !== null) {
    if (typeof overrides !== 'object' || Array.isArray(overrides)) {
      rejected.push('models');
    } else {
      for (const [id, entry] of Object.entries(overrides)) {
        const peak = priceTier(entry?.peak);
        const idle = priceTier(entry?.idle);
        if (peak === undefined || idle === undefined) {
          rejected.push(`models.${id}`);
          continue;
        }
        models[id] = { peak, idle };
      }
    }
  }
  const currency = typeof raw.currency === 'string' && raw.currency.trim() !== '' ? raw.currency.trim() : DEFAULT_PRICING.currency;
  const pricingVersion =
    typeof raw.pricingVersion === 'string' && raw.pricingVersion.trim() !== ''
      ? raw.pricingVersion.trim()
      : DEFAULT_PRICING.pricingVersion;
  const pricingUrl =
    typeof raw.pricingUrl === 'string' && raw.pricingUrl.trim() !== '' ? raw.pricingUrl.trim() : DEFAULT_PRICING.pricingUrl;
  return { currency, pricingVersion, pricingUrl, tariff: normalizeTariff(raw.tariff), models, rejected };
}

/* ------------------------------------------------------------------ pricing */

/**
 * Peak or off-peak for one durable sample time.
 * A missing or unreadable timestamp is reported as off-peak (never as a
 * fabricated peak charge) and counted separately by the caller.
 * @param time - event time in epoch milliseconds.
 * @param tariff - resolved schedule.
 * @returns 'peak' or 'idle'.
 */
function tierOf(time, tariff) {
  if (!Number.isFinite(time)) return 'idle';
  const shifted = new Date(time + tariff.utcOffsetMinutes * 60_000);
  const weekday = shifted.getUTCDay();
  if (!tariff.weekdays.includes(weekday)) return 'idle';
  const minutes = shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
  for (const [from, to] of tariff.peakWindows) {
    if (minutes >= from * 60 && minutes < to * 60) return 'peak';
  }
  return 'idle';
}

function safeCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function emptyBuckets() {
  return { miss: 0, hit: 0, write: 0, out: 0 };
}

function addBuckets(target, source) {
  target.miss += source.miss;
  target.hit += source.hit;
  target.write += source.write;
  target.out += source.out;
}

function subtractBuckets(target, source) {
  target.miss -= source.miss;
  target.hit -= source.hit;
  target.write -= source.write;
  target.out -= source.out;
}

function bucketTotal(buckets) {
  return buckets.miss + buckets.hit + buckets.write + buckets.out;
}

function sameBuckets(left, right) {
  return left.miss === right.miss && left.hit === right.hit && left.write === right.write && left.out === right.out;
}

/** The usage one durable settlement reports for its attempt, if any. */
function usageOf(event) {
  const data = event.data;
  if (data === null || typeof data !== 'object') return undefined;
  if (event.type === 'assistant/message' && data.usage !== undefined) return data.usage;
  if (event.type !== 'assistant/message' && event.type !== 'assistant/attempt') return undefined;
  const stream = data.stream;
  if (!Array.isArray(stream)) return undefined;
  for (let index = stream.length - 1; index >= 0; index -= 1) {
    const record = stream[index];
    if (record !== null && typeof record === 'object' && record.type === 'chunk' && record.chunk !== null && record.chunk !== undefined) {
      if (record.chunk.type === 'usage' && record.chunk.usage !== undefined) return record.chunk.usage;
    }
  }
  return undefined;
}

/** The route a settlement names, falling back to the last logged request route. */
function routeOf(event, current) {
  const source = event.data?.message?.source;
  if (
    source !== null &&
    typeof source === 'object' &&
    typeof source.provider === 'string' &&
    typeof source.model === 'string' &&
    source.provider !== '' &&
    source.model !== ''
  ) {
    return { provider: source.provider, model: source.model };
  }
  return current;
}

function routeKeyOf(route) {
  return route === null ? '' : `${route.provider}\u0000${route.model}`;
}

/**
 * Fold one Session's durable log into per-route, per-tariff-tier token buckets.
 * Pure and synchronous: the same events and tariff always yield the same
 * numbers, which is what makes the computed cost auditable.
 * @param events - the durable event log in sequence order.
 * @param tariff - resolved peak/off-peak schedule.
 * @returns per-route buckets plus fold diagnostics.
 */
function foldSessionCost(events, tariff) {
  const routes = new Map();
  let current = null;
  let last = null;
  let attempts = 0;
  let missingTimeSamples = 0;

  const ensure = (route) => {
    const key = routeKeyOf(route);
    let entry = routes.get(key);
    if (entry === undefined) {
      entry = {
        provider: route === null ? '' : route.provider,
        model: route === null ? '' : route.model,
        peak: emptyBuckets(),
        idle: emptyBuckets(),
      };
      routes.set(key, entry);
    }
    return entry;
  };

  for (const event of events) {
    if (event === null || typeof event !== 'object') continue;

    if (event.type === 'request/context') {
      const provider = event.data?.provider;
      const model = event.data?.model;
      if (typeof provider === 'string' && typeof model === 'string' && provider !== '' && model !== '') {
        current = { provider, model };
      }
      continue;
    }

    if (event.type === 'llm/retry-started') {
      const turn = event.data?.turn;
      const step = event.data?.step;
      if (last !== null && last.turn === turn && last.step === step) last = null;
      continue;
    }

    const usage = usageOf(event);
    if (usage === undefined) continue;
    const turn = event.data?.turn;
    const step = event.data?.step;
    if (!Number.isSafeInteger(turn) || !Number.isSafeInteger(step)) continue;

    const miss = safeCount(usage.inputTokens);
    const out = safeCount(usage.outputTokens);
    if (miss === undefined || out === undefined) continue;
    const hit = usage.cacheReadTokens === undefined ? 0 : safeCount(usage.cacheReadTokens);
    const write = usage.cacheWriteTokens === undefined ? 0 : safeCount(usage.cacheWriteTokens);
    if (hit === undefined || write === undefined) continue;

    const route = routeOf(event, current);
    const key = routeKeyOf(route);
    const tier = tierOf(event.time, tariff);
    if (!Number.isFinite(event.time)) missingTimeSamples += 1;
    const buckets = { miss, hit, write, out };

    if (last !== null && last.turn === turn && last.step === step) {
      // A repeated sample for one step replaces the previous one, exactly as the
      // token meter folds it; an unchanged duplicate leaves the totals alone.
      const previous = routes.get(last.key);
      if (previous !== undefined) {
        if (sameBuckets(last.buckets, buckets) && last.key === key && last.tier === tier) continue;
        subtractBuckets(previous[last.tier], last.buckets);
      }
      last = null;
    }

    const entry = ensure(route);
    addBuckets(entry[tier], buckets);
    attempts += 1;
    last = { turn, step, key, tier, buckets };
  }

  return { routes: [...routes.values()], attempts, missingTimeSamples };
}

function microsFor(buckets, tier) {
  // Price is CNY per 1e6 tokens; one micro-CNY is 1e-6 CNY, so tokens × price
  // lands exactly in micro-CNY without a division that could drift.
  const value = buckets.miss * tier.cacheMiss + buckets.hit * tier.cacheHit + buckets.write * tier.cacheMiss + buckets.out * tier.output;
  return Math.round(value);
}

/**
 * Price a folded Session against the resolved tariff.
 * @param events - durable event log.
 * @param inheritedEventCount - durable events inherited through a fork.
 * @param pricing - resolved pricing (models, currency, tariff, version).
 * @returns the response body the client renders.
 */
function priceSession(events, inheritedEventCount, pricing) {
  const folded = foldSessionCost(events, pricing.tariff);
  let totalMicros = 0;
  const models = [];
  const unpriced = [];

  for (const entry of folded.routes) {
    const price = Object.hasOwn(pricing.models, entry.model) ? pricing.models[entry.model] : undefined;
    const priced = price !== undefined;
    const micros = priced ? microsFor(entry.peak, price.peak) + microsFor(entry.idle, price.idle) : 0;
    if (!priced) unpriced.push({ provider: entry.provider, model: entry.model });
    totalMicros += micros;
    const peakTokens = bucketTotal(entry.peak);
    const idleTokens = bucketTotal(entry.idle);
    if (!priced && peakTokens + idleTokens === 0) continue;
    models.push({
      provider: entry.provider,
      model: entry.model,
      peak: entry.peak,
      idle: entry.idle,
      tokens: peakTokens + idleTokens,
      micros,
      priced,
      rates: priced ? { peak: price.peak, idle: price.idle } : null,
    });
  }

  models.sort((left, right) => right.tokens - left.tokens);

  let inheritedTokens = 0;
  const inheritedEnd = Number.isSafeInteger(inheritedEventCount) && inheritedEventCount > 0 ? inheritedEventCount : 0;
  for (let index = 0; index < inheritedEnd && index < events.length; index += 1) {
    const usage = usageOf(events[index]);
    if (usage === undefined) continue;
    const miss = safeCount(usage.inputTokens);
    const out = safeCount(usage.outputTokens);
    if (miss === undefined || out === undefined) continue;
    const hit = usage.cacheReadTokens === undefined ? 0 : safeCount(usage.cacheReadTokens);
    const write = usage.cacheWriteTokens === undefined ? 0 : safeCount(usage.cacheWriteTokens);
    if (hit === undefined || write === undefined) continue;
    inheritedTokens += miss + hit + write + out;
  }

  const asOfSeq = events.length > 0 && Number.isSafeInteger(events[events.length - 1]?.seq) ? events[events.length - 1].seq : 0;

  return {
    ok: true,
    currency: pricing.currency,
    totalMicros,
    priced: unpriced.length === 0,
    models,
    unpricedModels: unpriced,
    attempts: folded.attempts,
    missingTimeSamples: folded.missingTimeSamples,
    inheritedTokens,
    asOfSeq,
    computedAt: Date.now(),
    pricingVersion: pricing.pricingVersion,
    pricingUrl: pricing.pricingUrl,
    pricingRejected: pricing.rejected,
  };
}

/* -------------------------------------------------------------------- route */

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

/**
 * Build the on-demand cost handler.
 * Reads the session log only when a request arrives, then prices it. A tiny
 * memory cache absorbs a second hover within {@link CACHE_TTL_MS}.
 * @param ctx - Host plugin context.
 * @param readPricing - reads the current resolved pricing from live config.
 * @returns fetch-style handler.
 */
function createCostHandler(ctx, readPricing) {
  const cache = new Map();

  return async function serveCost(request) {
    let url;
    try {
      url = new URL(request.url, 'http://localhost');
    } catch {
      return jsonResponse(400, { ok: false, error: 'bad-request' });
    }
    const sessionId = url.searchParams.get('session') ?? '';
    if (!SESSION_ID.test(sessionId)) return jsonResponse(400, { ok: false, error: 'bad-session' });

    const cached = cache.get(sessionId);
    if (cached !== undefined && Date.now() - cached.at < CACHE_TTL_MS) return jsonResponse(200, cached.body);

    const pricing = readPricing();
    let snapshot;
    try {
      snapshot = await ctx.sessionQuery.readSession(sessionId);
    } catch (error) {
      const notFound = error !== null && typeof error === 'object' && error.code === 'SESSION_QUERY_SESSION_NOT_FOUND';
      return jsonResponse(notFound ? 404 : 500, {
        ok: false,
        error: notFound ? 'session-not-found' : 'session-read-failed',
        code: typeof error?.code === 'string' ? error.code : undefined,
      });
    }

    const events = Array.isArray(snapshot?.events) ? snapshot.events : [];
    const inheritedEventCount = Number.isSafeInteger(snapshot?.inheritedEventCount) ? snapshot.inheritedEventCount : 0;
    const body = priceSession(events, inheritedEventCount, pricing);

    cache.set(sessionId, { at: Date.now(), body });
    if (cache.size > CACHE_MAX_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    return jsonResponse(200, body);
  };
}

/* ------------------------------------------------------------------- plugin */

export function apply(ctx, config) {
  const readPricing = () => resolvePricing(config);

  // Both services are optional at composition level: in a profile without the
  // web connection or the session query backend the plugin stays loaded but the
  // route never mounts, and the client simply keeps its spinner/error state.
  if (typeof ctx.inject !== 'function') return;
  ctx.inject(['connection', 'sessionQuery'], (scope) => {
    const handler = createCostHandler(scope, readPricing);
    return scope.connection.fetch.register({
      path: COST_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: (request) => handler(request),
    });
  });
}

export { DEFAULT_PRICING, DEFAULT_MODELS, DEFAULT_TARIFF, COST_PATH };

/** Exposed for the package's own tests only; not part of the plugin contract. */
export const __internals = {
  resolvePricing,
  tierOf,
  foldSessionCost,
  priceSession,
  usageOf,
  routeOf,
  bucketTotal,
  createCostHandler,
  COST_PATH,
};
