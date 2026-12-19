/**
 * Browser half of `@local/dsh-deepseek-balance`.
 *
 * Renders one chip in the composer's stats row, immediately to the RIGHT of the
 * context meter (`.dock` is a flex row; the slot wrappers use `display: content`
 * so the chip's root element is itself a flex item, and `order: 1` sorts it
 * after the meter). Hovering or focusing the chip opens a portalled panel and
 * triggers the only two requests this feature ever makes: the account balance,
 * and the Host-computed cost of this session. Nothing runs while the page is
 * idle, and no number is invented: while a value is still being computed the
 * chip shows the same 14px ring the context meter draws, spinning until the
 * result arrives.
 *
 * Hand-written lazy-CJS bundle, no DSH client package imports beyond the
 * baseline `react`/`react-dom` table.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-deepseek-balance',
  factory(require) {
    var module = { exports: {} }
    var exports = module.exports
    var React = require('react')
    var ReactDOM = require('react-dom')
    var h = React.createElement

    /** Locale namespace this bundle registers. */
    var NS = 'dsh-balance'
    /**
     * Host route that prices one session on demand.
     * Document-relative on purpose (no leading slash): the Web page may be
     * mounted under a sub-path, and DSH's browser route convention is the
     * relative form — see `@deepseek-ai/dsh-client-file-upload`'s
     * `FILE_UPLOAD_ROUTE = FILE_UPLOAD_PATH.slice(1)`.
     */
    var COST_ROUTE = 'api/dsh-deepseek-balance/cost'
    /** Version reported to Platform as the calling client's version. */
    var CLIENT_VERSION = '1.0.0'

    /* ------------------------------------------------------------ copy */

    var zh = {
      'balance.aria': 'DeepSeek 充值余额 {amount}',
      'balance.loading': '正在读取余额',
      'balance.failed': '余额读取失败',
      'balance.topUp': '充值余额',
      'balance.bonus': '赠金余额',
      'cost.title': '本次会话花费',
      'cost.loading': '计算中…',
      'cost.failed': '计算失败',
      'cost.partial': '部分模型未配置价目',
      'cost.updated': '更新于 {time}',
      'usage.peak': '高峰',
      'usage.idle': '闲置',
      'usage.hit': '缓存命中',
      'usage.miss': '未命中输入',
      'usage.write': '缓存写入',
      'usage.out': '输出',
      'usage.requests': '{count} 次请求',
      'usage.title': '用量',
      'pricing.rate': '高峰 ¥{peakMiss} / ¥{peakHit} / ¥{peakOut}，闲置 ¥{idleMiss} / ¥{idleHit} / ¥{idleOut}（元/百万 token）',
      'pricing.version': '价目版本 {version}',
      'pricing.unpriced': '未配置价目：{models}',
      'notice.source': '按官方价目与真实 token 用量计算；进行中轮次结束后计入；子代理会话不计入',
      'notice.inherited': '含继承历史 {tokens} tok',
    }

    var en = {
      'balance.aria': 'DeepSeek topped-up balance {amount}',
      'balance.loading': 'Reading balance',
      'balance.failed': 'Balance read failed',
      'balance.topUp': 'Topped-up balance',
      'balance.bonus': 'Granted balance',
      'cost.title': 'This session',
      'cost.loading': 'Computing…',
      'cost.failed': 'Computation failed',
      'cost.partial': 'Some models have no price entry',
      'cost.updated': 'Updated {time}',
      'usage.peak': 'Peak',
      'usage.idle': 'Off-peak',
      'usage.hit': 'Cached input',
      'usage.miss': 'Uncached input',
      'usage.write': 'Cache write',
      'usage.out': 'Output',
      'usage.requests': '{count} requests',
      'usage.title': 'Usage',
      'pricing.rate': 'peak ¥{peakMiss} / ¥{peakHit} / ¥{peakOut}, off-peak ¥{idleMiss} / ¥{idleHit} / ¥{idleOut} (CNY per 1M tokens)',
      'pricing.version': 'Prices {version}',
      'pricing.unpriced': 'No price entry: {models}',
      'notice.source': 'Calculated from official prices and real token usage; the running turn counts once it settles; subagent sessions are excluded',
      'notice.inherited': 'Includes {tokens} tok inherited',
    }

    /* --------------------------------------------------------- helpers */

    function symbolOf(currency) {
      if (currency === 'CNY') return '¥'
      if (currency === 'USD') return '$'
      return currency === undefined || currency === null ? '¥' : String(currency) + ' '
    }

    function withCommas(digits) {
      var out = ''
      for (var index = 0; index < digits.length; index += 1) {
        if (index > 0 && (digits.length - index) % 3 === 0) out += ','
        out += digits[index]
      }
      return out
    }

    /**
     * Format one Platform wallet amount using Platform Web's rules: two
     * decimals, grouped digits, positive amounts truncated to the cent, a
     * positive amount below one cent shown as `<¥0.01`, and a negative amount
     * shown as its absolute value with at least one cent.
     * @param raw - the decimal string the Host returned, untouched.
     * @param currency - wallet currency.
     * @returns display text such as `¥12.34`.
     */
    function formatBalance(raw, currency) {
      var symbol = symbolOf(currency)
      var text = typeof raw === 'string' ? raw.trim() : String(raw === undefined || raw === null ? '' : raw)
      var match = /^([+-]?)(\d*)(?:\.(\d*))?$/.exec(text)
      if (match === null) {
        var numeric = Number(text)
        return Number.isFinite(numeric) ? formatBalance(numeric.toFixed(6), currency) : symbol + '--'
      }
      var negative = match[1] === '-'
      var whole = match[2] === '' ? '0' : match[2]
      var fraction = match[3] === undefined ? '' : match[3]
      var zero = /^0*$/.test(whole) && /^0*$/.test(fraction)
      if (zero) return symbol + '0.00'
      // Truncate to the cent before formatting: Platform Web never rounds a
      // positive balance up.
      var cents = (whole + fraction.slice(0, 2).padEnd(2, '0')).replace(/^0+(?=\d)/, '').padStart(3, '0')
      var subCent = Number(cents) === 0
      if (negative) {
        if (subCent) return '-' + symbol + '0.01'
        return '-' + symbol + withCommas(cents.slice(0, -2)) + '.' + cents.slice(-2)
      }
      if (subCent) return '<' + symbol + '0.01'
      return symbol + withCommas(cents.slice(0, -2)) + '.' + cents.slice(-2)
    }

    /**
     * Format a cost held as integer micro-currency units.
     * @param micros - integer micro units of the display currency.
     * @param currency - display currency.
     * @returns `¥0.0877`, `¥12.35`, or `<¥0.0001`.
     */
    function formatCost(micros, currency) {
      var symbol = symbolOf(currency)
      if (!Number.isSafeInteger(micros) || micros < 0) return symbol + '--'
      if (micros === 0) return symbol + '0.0000'
      if (micros < 100) return '<' + symbol + '0.0001'
      var amount = micros / 1e6
      return symbol + (amount >= 1 ? amount.toFixed(2) : amount.toFixed(4))
    }

    /** Compact token count using K and M, as the composer pills do. */
    function formatTokens(value) {
      if (!Number.isFinite(value) || value < 0) return '0'
      if (value < 1000) return String(Math.round(value))
      if (value < 1e6) return (Math.round((value / 1e3) * 10) / 10).toString() + 'K'
      return (Math.round((value / 1e6) * 10) / 10).toString() + 'M'
    }

    function formatClock(ms) {
      if (!Number.isFinite(ms) || ms <= 0) return '--:--:--'
      var date = new Date(ms)
      var pad = function (value) {
        return value < 10 ? '0' + value : String(value)
      }
      return pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds())
    }

    function interpolate(text, params) {
      if (params === undefined || params === null) return text
      var out = text
      for (var key in params) out = out.split('{' + key + '}').join(String(params[key]))
      return out
    }

    /**
     * Bind the slot's locale seat with a built-in fallback: a component must
     * never render a raw key when the locale service declines one.
     * @param t - the slot-provided translator, or undefined.
     * @returns a translator with `{name}` interpolation.
     */
    function translatorOf(t) {
      return function translate(key, params) {
        var text
        if (typeof t === 'function') {
          try {
            text = t(key, params)
          } catch {
            text = undefined
          }
        }
        if (typeof text !== 'string' || text === '' || text === key) text = zh[key] !== undefined ? zh[key] : key
        return interpolate(text, params)
      }
    }

    function prefersReducedMotion() {
      try {
        return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
      } catch {
        return false
      }
    }

    /* ------------------------------------------------ host data access */

    /** Account remote namespace, bound when the service exists. */
    var accountApi = null
    var accountWaiters = []
    var activeLocale = function () {
      return 'en'
    }

    function bindAccountApi(api) {
      accountApi = api
      var waiters = accountWaiters
      accountWaiters = []
      for (var index = 0; index < waiters.length; index += 1) waiters[index](api)
    }

    function withAccountApi(timeoutMs) {
      if (accountApi !== null) return Promise.resolve(accountApi)
      return new Promise(function (resolve) {
        var settled = false
        var timer = setTimeout(function () {
          if (settled) return
          settled = true
          resolve(null)
        }, timeoutMs)
        accountWaiters.push(function (api) {
          if (settled) return
          settled = true
          clearTimeout(timer)
          resolve(api)
        })
      })
    }

    function accountMetadata() {
      var locale
      try {
        locale = activeLocale()
      } catch {
        locale = 'en'
      }
      return {
        version: CLIENT_VERSION,
        locale: typeof locale === 'string' && locale !== '' ? locale : 'en',
        timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60,
      }
    }

    /**
     * Read the signed-in account's wallets through the existing account Remote.
     * @returns `null` when signed out, `{ status: 'ready', … }` otherwise.
     */
    function readBalance() {
      return withAccountApi(15000).then(function (api) {
        if (api === null) throw new Error('account-unavailable')
        return api.getBalance(accountMetadata()).then(function (result) {
          if (result === null || result === undefined || result.ok !== true) {
            var code = result !== null && result !== undefined && result.error !== undefined ? String(result.error.code || 'balance-failed') : 'balance-failed'
            throw new Error(code)
          }
          return result.value
        })
      })
    }

    /**
     * Ask the Host to price this session. The Host reads the session log on
     * demand, so this call is the only work the feature ever causes.
     * @param sessionId - the composer's session id.
     * @returns the priced response body.
     */
    function readCost(sessionId) {
      var url = COST_ROUTE + '?session=' + encodeURIComponent(sessionId)
      return fetch(url, { headers: { accept: 'application/json' }, cache: 'no-store' }).then(function (response) {
        return response.text().then(function (text) {
          var body
          try {
            body = JSON.parse(text)
          } catch {
            body = null
          }
          if (!response.ok || body === null || body.ok !== true) {
            throw new Error(body !== null && typeof body.error === 'string' ? body.error : 'cost-' + response.status)
          }
          return body
        })
      })
    }

    /* ------------------------------------------------------- rendering */

    /**
     * The loading indicator: the exact ring the context meter draws.
     * @param size - pixel size; defaults to the meter's 14px.
     */
    function Ring(size) {
      var pixels = typeof size === 'number' ? size : 14
      var spinning = !prefersReducedMotion()
      return h(
        'svg',
        {
          viewBox: '0 0 14 14',
          width: pixels,
          height: pixels,
          'aria-hidden': 'true',
          style: { flex: 'none', display: 'block' },
        },
        h('circle', { cx: 7, cy: 7, r: 5.5, fill: 'none', stroke: 'var(--dsw-alias-border-l3)', strokeWidth: 2 }),
        h(
          'path',
          {
            d: 'M7 1.5 A5.5 5.5 0 0 1 12.5 7',
            fill: 'none',
            stroke: 'var(--dsw-alias-label-tertiary)',
            strokeWidth: 2,
            strokeLinecap: 'round',
          },
          spinning
            ? h('animateTransform', {
                attributeName: 'transform',
                type: 'rotate',
                from: '0 7 7',
                to: '360 7 7',
                dur: '0.9s',
                repeatCount: 'indefinite',
              })
            : null,
        ),
      )
    }

    function walletGlyph() {
      return h(
        'svg',
        { viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': 'true', style: { flex: 'none', display: 'block' } },
        h('rect', { x: 1.5, y: 4, width: 13, height: 9.5, rx: 2, fill: 'none', stroke: 'currentColor', strokeWidth: 1.4 }),
        h('path', { d: 'M1.5 6.6h13', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4 }),
        h('circle', { cx: 11.2, cy: 10, r: 1.4, fill: 'currentColor' }),
      )
    }

    function sectionLabel(text) {
      return h(
        'div',
        { style: { color: 'var(--dsw-alias-label-tertiary)', fontSize: 12, lineHeight: '20px' } },
        text,
      )
    }

    function row(label, value, options) {
      var opts = options || {}
      return h(
        'div',
        {
          key: opts.key,
          style: {
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'baseline',
            gap: 12,
            fontSize: 12,
            lineHeight: '20px',
            color: 'var(--dsw-alias-label-secondary)',
          },
        },
        h('span', null, label),
        h(
          'span',
          {
            style: {
              color: 'var(--dsw-alias-label-primary)',
              fontVariantNumeric: 'tabular-nums',
              textAlign: 'right',
            },
          },
          value,
        ),
      )
    }

    function totalsOf(data) {
      var totals = { peak: 0, idle: 0, hit: 0, miss: 0, write: 0, out: 0 }
      var models = data !== null && Array.isArray(data.models) ? data.models : []
      for (var index = 0; index < models.length; index += 1) {
        var entry = models[index]
        totals.peak += entry.peak.miss + entry.peak.hit + entry.peak.write + entry.peak.out
        totals.idle += entry.idle.miss + entry.idle.hit + entry.idle.write + entry.idle.out
        totals.hit += entry.peak.hit + entry.idle.hit
        totals.miss += entry.peak.miss + entry.idle.miss
        totals.write += entry.peak.write + entry.idle.write
        totals.out += entry.peak.out + entry.idle.out
      }
      return totals
    }

    function pricedModelOf(data) {
      var models = data !== null && Array.isArray(data.models) ? data.models : []
      for (var index = 0; index < models.length; index += 1) {
        if (models[index].priced === true && models[index].rates !== null) return models[index]
      }
      return null
    }

    /**
     * Panel body: the session cost first, then the wallets, the token
     * breakdown, and the exact tariff the number was computed with.
     */
    function PanelBody(props) {
      var t = props.t
      var balance = props.balance
      var cost = props.cost
      var children = []
      var data = cost.data
      var computing = cost.status === 'idle' || cost.status === 'loading' || cost.status === 'refreshing'

      children.push(
        h(
          'div',
          { key: 'title', style: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12 } },
          h('span', { style: { color: 'var(--dsw-alias-label-tertiary)', fontSize: 12, lineHeight: '20px' } }, t('cost.title')),
          h(
            'span',
            {
              style: { color: 'var(--dsw-alias-label-primary)', fontSize: 16, fontWeight: 510, lineHeight: '24px', fontVariantNumeric: 'tabular-nums' },
            },
            data !== null && data !== undefined ? formatCost(data.totalMicros, data.currency) : cost.status === 'error' ? '—' : null,
          ),
        ),
      )

      if (computing && data === null) {
        children.push(
          h(
            'div',
            { key: 'computing', style: { display: 'flex', alignItems: 'center', gap: 6, marginTop: 6, color: 'var(--dsw-alias-label-tertiary)', fontSize: 12 } },
            Ring(12),
            h('span', null, t('cost.loading')),
          ),
        )
      } else if (cost.status === 'error') {
        children.push(
          h('div', { key: 'cost-error', style: { marginTop: 6, color: 'var(--dsw-alias-label-tertiary)', fontSize: 12 } }, t('cost.failed')),
        )
      }

      if (data !== null && data !== undefined && data.priced === false) {
        var unpriced = Array.isArray(data.unpricedModels) ? data.unpricedModels.map(function (entry) { return entry.model || entry.provider || '?' }).join(', ') : ''
        children.push(
          h(
            'div',
            { key: 'unpriced', style: { marginTop: 6, color: 'var(--dsw-alias-state-business-primary, var(--dsw-alias-label-secondary))', fontSize: 12 } },
            t('pricing.unpriced', { models: unpriced }),
          ),
        )
      }

      children.push(h('div', { key: 'rule', style: { height: 1, background: 'var(--dsw-alias-border-l2)', margin: '10px 0' } }))

      var wallets = Array.isArray(balance.wallet) ? balance.wallet : []
      if (balance.status === 'ready' || balance.status === 'stale') {
        for (var index = 0; index < wallets.length; index += 1) {
          children.push(row(t('balance.topUp'), formatBalance(wallets[index].balance, wallets[index].currency), { key: 'wallet-' + index }))
        }
        var bonus = Array.isArray(balance.bonus) ? balance.bonus : []
        for (var bonusIndex = 0; bonusIndex < bonus.length; bonusIndex += 1) {
          var amount = Number(bonus[bonusIndex].balance)
          if (!Number.isFinite(amount) || amount <= 0) continue
          children.push(row(t('balance.bonus'), formatBalance(bonus[bonusIndex].balance, bonus[bonusIndex].currency), { key: 'bonus-' + bonusIndex }))
        }
      } else if (balance.status === 'idle' || balance.status === 'loading') {
        children.push(
          h(
            'div',
            { key: 'balance-loading', style: { display: 'flex', alignItems: 'center', gap: 6, color: 'var(--dsw-alias-label-tertiary)', fontSize: 12 } },
            Ring(12),
            h('span', null, t('balance.loading')),
          ),
        )
      } else {
        children.push(row(t('balance.topUp'), '--', { key: 'balance-failed' }))
      }

      if (data !== null && data !== undefined && data.totalMicros !== undefined) {
        var totals = totalsOf(data)
        var breakdown = t('usage.hit') + ' ' + formatTokens(totals.hit) + ' · ' + t('usage.miss') + ' ' + formatTokens(totals.miss)
        if (totals.write > 0) breakdown += ' · ' + t('usage.write') + ' ' + formatTokens(totals.write)
        breakdown += ' · ' + t('usage.out') + ' ' + formatTokens(totals.out)
        children.push(h('div', { key: 'rule2', style: { height: 1, background: 'var(--dsw-alias-border-l2)', margin: '10px 0' } }))
        children.push(
          row(
            t('usage.title'),
            t('usage.peak') + ' ' + formatTokens(totals.peak) + ' · ' + t('usage.idle') + ' ' + formatTokens(totals.idle),
            { key: 'usage-tier' },
          ),
        )
        children.push(row('', breakdown, { key: 'usage-breakdown' }))
        children.push(row('', t('usage.requests', { count: data.attempts }), { key: 'usage-attempts' }))
      }

      var priced = pricedModelOf(data)
      if (priced !== null) {
        children.push(
          h(
            'div',
            { key: 'rate', style: { marginTop: 8, color: 'var(--dsw-alias-label-tertiary)', fontSize: 11, lineHeight: '16px' } },
            priced.model + ' · ' +
              t('pricing.rate', {
                peakMiss: priced.rates.peak.cacheMiss,
                peakHit: priced.rates.peak.cacheHit,
                peakOut: priced.rates.peak.output,
                idleMiss: priced.rates.idle.cacheMiss,
                idleHit: priced.rates.idle.cacheHit,
                idleOut: priced.rates.idle.output,
              }),
          ),
        )
      }

      var statusParts = []
      if (data !== null && data !== undefined && typeof data.pricingVersion === 'string') {
        statusParts.push(t('pricing.version', { version: data.pricingVersion }))
      }
      if (cost.at > 0) statusParts.push(t('cost.updated', { time: formatClock(cost.at) }))
      if (data !== null && data !== undefined && data.inheritedTokens > 0) {
        statusParts.push(t('notice.inherited', { tokens: formatTokens(data.inheritedTokens) }))
      }
      if (statusParts.length > 0) {
        children.push(
          h(
            'div',
            { key: 'status', style: { marginTop: 4, color: 'var(--dsw-alias-label-tertiary)', fontSize: 11, lineHeight: '16px' } },
            statusParts.join(' · '),
          ),
        )
      }

      children.push(
        h(
          'div',
          { key: 'notice', style: { marginTop: 6, color: 'var(--dsw-alias-label-tertiary)', fontSize: 11, lineHeight: '16px' } },
          t('notice.source'),
        ),
      )

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 2 } }, children)
    }

    /**
     * The composer chip. Renders nothing when the account is signed out; a
     * spinning ring while no balance is available; the balance itself once it
     * arrives; `--` when the read failed.
     */
    function BalanceChip(props) {
      var sessionId = props.sessionId
      var t = translatorOf(props.t)
      var chipRef = React.useRef(null)
      var panelRef = React.useRef(null)

      var balanceRef = React.useRef({ status: 'idle', wallet: null, bonus: null })
      var balanceState = React.useState(balanceRef.current)
      var balance = balanceState[0]
      var setBalance = balanceState[1]
      var balanceSeq = React.useRef(0)

      var costRef = React.useRef({ status: 'idle', data: null, at: 0 })
      var costState = React.useState(costRef.current)
      var cost = costState[0]
      var setCost = costState[1]
      var costSeq = React.useRef(0)

      var openState = React.useState(false)
      var open = openState[0]
      var setOpen = openState[1]
      var hoverState = React.useState(false)
      var hover = hoverState[0]
      var setHover = hoverState[1]
      var positionState = React.useState(null)
      var position = positionState[0]
      var setPosition = positionState[1]
      var closeTimer = React.useRef(null)
      var openRef = React.useRef(false)
      var lastBalanceAt = React.useRef(0)

      openRef.current = open

      function publishBalance(next) {
        balanceRef.current = next
        setBalance(next)
      }

      function publishCost(next) {
        costRef.current = next
        setCost(next)
      }

      function refreshBalance(force) {
        // A hover refreshes the balance, but not more than once every two
        // seconds: moving the pointer across the chip must not reach Platform
        // on every pass.
        if (force !== true && Date.now() - lastBalanceAt.current < 2000) return
        lastBalanceAt.current = Date.now()
        var seq = (balanceSeq.current += 1)
        if (balanceRef.current.wallet === null) {
          publishBalance({ status: 'loading', wallet: null, bonus: null })
        }
        readBalance()
          .then(function (value) {
            if (seq !== balanceSeq.current) return
            if (value === null) {
              publishBalance({ status: 'signed-out', wallet: null, bonus: null })
              return
            }
            if (value !== null && typeof value === 'object' && value.status === 'ready') {
              publishBalance({
                status: 'ready',
                wallet: Array.isArray(value.value) ? value.value : [],
                bonus: Array.isArray(value.bonusWallets) ? value.bonusWallets : [],
              })
              return
            }
            failedBalance()
          })
          .catch(function () {
            if (seq !== balanceSeq.current) return
            failedBalance()
          })
      }

      function failedBalance() {
        var previous = balanceRef.current
        if (previous.wallet !== null) {
          publishBalance({ status: 'stale', wallet: previous.wallet, bonus: previous.bonus })
          return
        }
        publishBalance({ status: 'error', wallet: null, bonus: null })
      }

      function refreshCost() {
        if (typeof sessionId !== 'string' || sessionId === '') return
        var seq = (costSeq.current += 1)
        var previous = costRef.current
        publishCost({ status: previous.data === null ? 'loading' : 'refreshing', data: previous.data, at: previous.at })
        readCost(sessionId)
          .then(function (data) {
            if (seq !== costSeq.current) return
            publishCost({ status: 'ready', data: data, at: Date.now() })
          })
          .catch(function () {
            if (seq !== costSeq.current) return
            publishCost({ status: previous.data === null ? 'error' : 'stale', data: previous.data, at: previous.at })
          })
      }

      function openPanel() {
        setHover(true)
        if (closeTimer.current !== null) {
          clearTimeout(closeTimer.current)
          closeTimer.current = null
        }
        setOpen(true)
        refreshCost()
        refreshBalance()
      }

      function scheduleClose() {
        setHover(false)
        if (closeTimer.current !== null) clearTimeout(closeTimer.current)
        closeTimer.current = setTimeout(function () {
          closeTimer.current = null
          setOpen(false)
          setHover(false)
        }, 150)
      }

      React.useEffect(function () {
        refreshBalance()
        return function () {
          if (closeTimer.current !== null) clearTimeout(closeTimer.current)
        }
      }, [])

      React.useEffect(
        function () {
          // Drop the previous session's priced result and, if the panel is
          // already open, price the new one instead of leaving it "computing".
          costSeq.current += 1
          publishCost({ status: 'idle', data: null, at: 0 })
          if (openRef.current) refreshCost()
        },
        [sessionId],
      )

      React.useEffect(
        function () {
          if (!open) {
            setPosition(null)
            return undefined
          }
          function update() {
            var node = chipRef.current
            if (node === null || typeof window === 'undefined') return
            var rect = node.getBoundingClientRect()
            var width = Math.min(320, Math.max(220, window.innerWidth - 24))
            var left = Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12))
            setPosition({
              left: left,
              top: Math.max(12, rect.top - 8),
              width: width,
              maxHeight: Math.max(160, rect.top - 20),
            })
          }
          update()
          window.addEventListener('resize', update)
          window.addEventListener('scroll', update, true)
          return function () {
            window.removeEventListener('resize', update)
            window.removeEventListener('scroll', update, true)
          }
        },
        [open],
      )

      React.useEffect(
        function () {
          if (!open) return undefined
          function onKeyDown(event) {
            if (event.key === 'Escape') setOpen(false)
          }
          document.addEventListener('keydown', onKeyDown)
          return function () {
            document.removeEventListener('keydown', onKeyDown)
          }
        },
        [open],
      )

      var wallets = Array.isArray(balance.wallet) ? balance.wallet : []
      var label = wallets.length > 0 ? wallets.map(function (wallet) { return formatBalance(wallet.balance, wallet.currency) }).join(' · ') : null
      var waiting = balance.status === 'idle' || balance.status === 'loading'
      var ariaLabel = label === null ? t('balance.loading') : t('balance.aria', { amount: label })
      var chipStyle = {
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        flex: 'none',
        border: 'none',
        borderRadius: 'var(--dsw-radius-sm)',
        background: hover || open ? 'var(--dsw-alias-interactive-bg-hover)' : 'transparent',
        color: hover || open ? 'var(--dsw-alias-label-secondary)' : 'var(--dsw-alias-label-tertiary)',
        font: 'inherit',
        fontSize: 'var(--dsh-content-font-size-secondary, 13px)',
        lineHeight: 'calc(20px + var(--dsh-content-font-delta-secondary, 0px))',
        fontVariantNumeric: 'tabular-nums',
        whiteSpace: 'nowrap',
        cursor: 'pointer',
        padding: '1px 8px',
        minWidth: 64,
        boxSizing: 'border-box',
      }

      if (balance.status === 'signed-out') return null

      var chip = h(
        'span',
        { style: { flex: 'none', order: 1, display: 'inline-flex' } },
        h(
          'button',
          {
            ref: chipRef,
            type: 'button',
            'data-composer-stat': 'balance',
            'aria-label': ariaLabel,
            'aria-haspopup': 'true',
            'aria-expanded': open,
            'aria-busy': waiting ? 'true' : undefined,
            style: chipStyle,
            onPointerEnter: openPanel,
            onPointerLeave: scheduleClose,
            onFocus: openPanel,
            onBlur: scheduleClose,
            onClick: openPanel,
          },
          waiting ? Ring(14) : null,
          waiting ? null : walletGlyph(),
          waiting
            ? null
            : h('span', { style: { display: 'inline-block' } }, label !== null ? label : '--'),
        ),
      )

      var panel = null
      if (open && typeof document !== 'undefined' && position !== null) {
        panel = ReactDOM.createPortal(
          h(
            'div',
            {
              ref: panelRef,
              role: 'tooltip',
              'aria-label': t('cost.title'),
              onPointerEnter: function () {
                if (closeTimer.current !== null) {
                  clearTimeout(closeTimer.current)
                  closeTimer.current = null
                }
              },
              onPointerLeave: scheduleClose,
              style: {
                position: 'fixed',
                left: position.left,
                top: position.top,
                width: position.width,
                maxHeight: position.maxHeight,
                transform: 'translateY(-100%)',
                overflowY: 'auto',
                boxSizing: 'border-box',
                zIndex: 1100,
                padding: 12,
                borderRadius: 'var(--dsw-radius-lg)',
                background: 'var(--dsw-specific-menu)',
                border: '1px solid var(--dsw-alias-border-l1)',
                boxShadow: 'var(--dsw-elevation-prominent)',
                backdropFilter: 'var(--dsw-menu-backdrop-filter)',
                color: 'var(--dsw-alias-label-secondary)',
                fontSize: 12,
                lineHeight: '20px',
              },
            },
            h(PanelBody, { t: t, balance: balance, cost: cost }),
          ),
          document.body,
        )
      }

      return h(React.Fragment, null, chip, panel)
    }

    /* ----------------------------------------------------------- plugin */

    /** Services the plugin object itself requires. */
    var inject = ['slots', 'locale']

    function apply(ctx) {
      ctx.effect(function () {
        return ctx.locale.register(NS, { zh: zh, en: en })
      }, 'dsh-balance: dictionaries')

      activeLocale = function () {
        try {
          return ctx.locale.getSnapshot().active
        } catch {
          return 'en'
        }
      }

      // The account Remote is optional: a composition without it keeps the chip
      // parked in its reading state instead of crashing the slot.
      ctx.inject(['remote', 'remote.account'], function (scope) {
        bindAccountApi(scope.remote.account)
        return function () {
          bindAccountApi(null)
        }
      })

      ctx.slots.inject('conversation.composer.dock', function () {
        return ctx.slots.register(
          { name: 'conversation.composer.dock', id: 'balance', order: 2, locale: NS },
          BalanceChip,
        )
      })
    }

    exports.apply = apply
    exports.inject = inject

    /** Exposed for the package's own tests only; not part of the plugin contract. */
    exports.__internals = {
      formatBalance: formatBalance,
      formatCost: formatCost,
      formatTokens: formatTokens,
      formatClock: formatClock,
      translatorOf: translatorOf,
      totalsOf: totalsOf,
      zh: zh,
      en: en,
    }

    return module.exports
  },
})
