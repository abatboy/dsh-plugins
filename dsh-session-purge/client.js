/**
 * Browser half of `@local/dsh-session-purge`.
 *
 * Adds one destructive action to the Session right-click menu, directly below
 * the built-in Archive action (a `contextMenus` contribution at order 700 with
 * `afterContent`, which is where Archive itself lands), and one confirmation
 * dialog in the frame overlay.
 *
 * The dialog is the only surface: it describes the session, lists every file
 * DSH stored for it with checkboxes (all exclusive files checked by default,
 * shared files disabled and kept), and the two standard actions — confirm the
 * permanent delete, or cancel and leave everything alone. Escape and the mask
 * cancel like any host dialog; while a delete is in flight they stop working.
 *
 * Hand-written lazy-CJS bundle, no DSH client package imports beyond the
 * baseline `react`/`react-dom` table; the dialog copies the host Modal's
 * geometry, tokens and keyboard behaviour from `dsh-client-ui-primitives`.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-session-purge',
  factory(require) {
    var module = { exports: {} }
    var exports = module.exports
    var React = require('react')
    var ReactDOM = require('react-dom')
    var h = React.createElement

    /** Locale namespace this bundle registers. */
    var NS = 'dsh-session-purge'
    /**
     * Host routes, document-relative on purpose (no leading slash): the Web
     * page may be mounted under a sub-path, and DSH's browser route convention
     * is the relative form.
     */
    var SCAN_ROUTE = 'api/dsh-session-purge/scan'
    var DELETE_ROUTE = 'api/dsh-session-purge/delete'

    /* ------------------------------------------------------------ copy */

    var zh = {
      'menu.purgeSession': '彻底删除会话',
      'dialog.title': '彻底删除会话',
      'dialog.desc': '将永久删除会话「{title}」的全部对话记录、会话日志、投影缓存、工作区登记，以及已勾选的关联文件。此操作不可恢复。',
      'dialog.descNoTitle': '将永久删除该会话的全部对话记录、会话日志、投影缓存、工作区登记，以及已勾选的关联文件。此操作不可恢复。',
      'dialog.sessionData': '会话数据（日志目录 {files} 个文件，{size}）将始终删除',
      'dialog.descendants': '同时删除衍生会话：{names}',
      'dialog.forks': '另有 {count} 个你 fork 出的副本会话将保留',
      'dialog.live': '该会话仍在运行，删除前会先停止其工作',
      'dialog.filesTitle': '关联文件（{count}）',
      'dialog.filesHint': '勾选的文件随会话一并删除；与其他会话共享的文件不会被删除。',
      'dialog.selectAll': '全选',
      'dialog.shared': '与其他会话共享，保留',
      'dialog.missing': '文件已不存在',
      'dialog.noFiles': '未检测到关联文件。',
      'dialog.scanFailed': '关联文件检测失败：{error}。仍可删除会话本身，其关联文件将被保留。',
      'dialog.scanFailedKept': '文件列表不可用，关联文件将被保留。',
      'dialog.namesJoin': '、',
      'dialog.scanning': '正在检测关联文件…',
      'dialog.deleting': '正在删除…',
      'dialog.deleteFailed': '删除未完全成功：{error}',
      'dialog.confirm': '彻底删除',
      'dialog.cancel': '取消',
      'dialog.close': '关闭',
      'toast.purged': '会话已彻底删除',
      'size.bytes': '{count} B',
      'size.kb': '{count} KB',
      'size.mb': '{count} MB',
      'size.unknown': '未知大小',
    }

    var en = {
      'menu.purgeSession': 'Permanently delete session',
      'dialog.title': 'Permanently delete session',
      'dialog.desc': 'This permanently deletes session "{title}": the full conversation history, its logs, projection cache and workspace accounting, plus the checked associated files. This cannot be undone.',
      'dialog.descNoTitle': 'This permanently deletes the session: the full conversation history, its logs, projection cache and workspace accounting, plus the checked associated files. This cannot be undone.',
      'dialog.sessionData': 'Session data ({files} log files, {size}) is always deleted',
      'dialog.descendants': 'Derived sessions deleted with it: {names}',
      'dialog.forks': '{count} forked copies you created will be kept',
      'dialog.live': 'This session is still running; its work stops before deletion',
      'dialog.filesTitle': 'Associated files ({count})',
      'dialog.filesHint': 'Checked files are deleted with the session; files shared with other sessions are kept.',
      'dialog.selectAll': 'Select all',
      'dialog.shared': 'Shared with other sessions, kept',
      'dialog.missing': 'File no longer on disk',
      'dialog.noFiles': 'No associated files detected.',
      'dialog.scanFailed': 'Associated-file detection failed: {error}. The session itself can still be deleted; its associated files are kept.',
      'dialog.scanFailedKept': 'The file list is unavailable; associated files will be kept.',
      'dialog.namesJoin': ', ',
      'dialog.scanning': 'Detecting associated files…',
      'dialog.deleting': 'Deleting…',
      'dialog.deleteFailed': 'Deletion did not complete: {error}',
      'dialog.confirm': 'Delete permanently',
      'dialog.cancel': 'Cancel',
      'dialog.close': 'Close',
      'toast.purged': 'Session permanently deleted',
      'size.bytes': '{count} B',
      'size.kb': '{count} KB',
      'size.mb': '{count} MB',
      'size.unknown': 'unknown size',
    }

    /* --------------------------------------------------------- helpers */

    /** Active translator seat; replaced on every apply. */
    var boundTranslate = function translate(key) { return key }

    function translatorOf() {
      return function translate(key, params) {
        var text
        try {
          text = boundTranslate(key, params)
        } catch {
          text = undefined
        }
        if (typeof text !== 'string' || text === '' || text === key) text = zh[key] !== undefined ? zh[key] : key
        return interpolate(text, params)
      }
    }

    function interpolate(text, params) {
      if (params === undefined || params === null) return text
      return text.replace(/\{(\w+)\}/g, function (match, name) {
        return params[name] === undefined ? match : String(params[name])
      })
    }

    function formatBytes(bytes, t) {
      if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return t('size.unknown')
      if (bytes < 1024) return t('size.bytes', { count: bytes })
      if (bytes < 1024 * 1024) return t('size.kb', { count: (bytes / 1024).toFixed(1) })
      return t('size.mb', { count: (bytes / (1024 * 1024)).toFixed(1) })
    }

    /** POST one JSON payload to an authenticated Host route. */
    function postRoute(url, payload, lenient) {
      return fetch(url, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify(payload),
      }).then(function (response) {
        return response.text().then(function (text) {
          var body = null
          try {
            body = JSON.parse(text)
          } catch {
            body = null
          }
          if (!response.ok || body === null || (!lenient && body.ok !== true)) {
            var code = body !== null && typeof body.error === 'string' ? body.error : 'http-' + response.status
            throw new Error(code)
          }
          return body
        })
      })
    }

    /* ---------------------------------------------------- request store */

    var requestStore = { current: null, listeners: new Set() }

    function setPurgeRequest(next) {
      requestStore.current = next
      for (const listener of requestStore.listeners) listener(next)
    }

    function usePurgeRequest() {
      var value = React.useState(requestStore.current)
      var current = value[0]
      var setCurrent = value[1]
      React.useEffect(function () {
        var listener = function (next) { setCurrent(next) }
        requestStore.listeners.add(listener)
        return function () { requestStore.listeners.delete(listener) }
      }, [])
      return current
    }

    /* ----------------------------------------------------------- glyph */

    /**
     * The product trash glyph, copied from the primitives' artwork so the menu
     * row matches its neighbours without importing client packages.
     * @returns The 16px trash outline.
     */
    function PurgeIcon() {
      var stroke = { vectorEffect: 'non-scaling-stroke', stroke: 'currentColor' }
      return h('svg', {
        width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none',
        'stroke-width': 1, 'aria-hidden': true, style: { display: 'block' },
      },
      h('path', Object.assign({ d: 'M1.28149 3.88831H14.7187' }, stroke)),
      h('path', Object.assign({ d: 'M5.41602 3.88833V2.47962C5.41602 2.29282 5.52492 2.11366 5.71876 1.98157C5.9126 1.84948 6.17551 1.77527 6.44964 1.77527H9.55053C9.82466 1.77527 10.0876 1.84948 10.2814 1.98157C10.4753 2.11366 10.5842 2.29282 10.5842 2.47962V3.88833' }, stroke)),
      h('path', Object.assign({ d: 'M2.57349 3.88831L3.19366 13.2943C3.21937 13.5502 3.33952 13.7872 3.53065 13.9593C3.72178 14.1313 3.97016 14.2259 4.22729 14.2246H11.7728C12.0299 14.2259 12.2783 14.1313 12.4694 13.9593C12.6605 13.7872 12.7807 13.5502 12.8064 13.2943L13.4266 3.88831' }, stroke)),
      h('path', Object.assign({ d: 'M6.44946 6.98926V11.1238' }, stroke)),
      h('path', Object.assign({ d: 'M9.55054 6.98926V11.1238' }, stroke)))
    }

    /* ------------------------------------------------------------ modal */

    var rootStyle = {
      position: 'fixed', inset: 0, zIndex: 1000, pointerEvents: 'auto',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      padding: 'max(24px, var(--dsh-frame-overlay-top, 24px)) 24px',
    }
    var maskStyle = {
      position: 'absolute', inset: 'var(--dsh-frame-chrome-top, 0px) 0 0 0',
      backdropFilter: 'var(--dsw-mask-blur)', background: 'var(--dsw-alias-bg-mask-1)',
      border: 'none', padding: 0, cursor: 'default',
    }
    var dialogStyle = {
      position: 'relative', zIndex: 1, boxSizing: 'border-box',
      display: 'flex', flexDirection: 'column', width: 'min(460px, 100%)',
      maxHeight: '100%', overflow: 'hidden', border: 0,
      borderRadius: 'var(--dsw-radius-panel)',
      background: 'var(--dsw-alias-bg-layer-2)',
      boxShadow: 'var(--dsw-elevation-prominent)',
      paddingBottom: 24,
    }
    var headerStyle = {
      display: 'flex', alignItems: 'center', justifyContent: 'space-between',
      gap: 8, padding: '22px 24px 12px',
    }
    var titleStyle = {
      margin: 0, fontSize: 16, lineHeight: '24px', fontWeight: 500,
      color: 'var(--dsw-alias-label-primary)',
    }
    var closeButtonStyle = {
      flex: 'none', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
      width: 28, height: 28, padding: 0, border: 'none',
      borderRadius: 'var(--dsw-radius-sm)', background: 'transparent',
      cursor: 'pointer', color: 'var(--dsw-alias-label-secondary)',
    }
    var descriptionStyle = {
      margin: 0, padding: '0 24px', fontSize: 14, lineHeight: '22px',
      color: 'var(--dsw-alias-label-primary)',
    }
    var bodyStyle = {
      display: 'flex', flexDirection: 'column', minWidth: 0,
      marginTop: 8, padding: '0 24px', overflowY: 'auto',
    }
    var footerStyle = {
      display: 'flex', alignItems: 'center', justifyContent: 'flex-end',
      gap: 8, padding: '16px 24px 0',
    }
    var buttonBase = {
      boxSizing: 'border-box', display: 'inline-flex', alignItems: 'center',
      justifyContent: 'center', gap: 4, border: 'none', height: 36,
      borderRadius: 'var(--dsw-radius-md)', cursor: 'pointer', fontSize: 14,
      lineHeight: '22px', padding: '0 14px', background: 'transparent',
      color: 'var(--dsw-alias-label-primary)',
    }
    var buttonOutline = Object.assign({}, buttonBase, {
      boxShadow: 'inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsh-button-outline-color, var(--dsw-alias-border-l3))',
    })
    var buttonDanger = Object.assign({}, buttonOutline, {
      color: 'var(--dsw-alias-state-error-primary)',
    })

    var focusSelector = 'button:not(:disabled), input:not(:disabled), [href], [tabindex="0"]'

    /**
     * The host Modal's geometry and keyboard ownership, hand-written: mask
     * click and Escape cancel, Tab cycles inside the card, focus enters at the
     * `data-modal-autofocus` control and returns on unmount.
     * @param props - title, closeLabel, description, children, footer, onClose, closable.
     * @returns The portaled overlay tree, or null when closed.
     */
    function Modal(props) {
      var dialogRef = React.useRef(null)
      var restoreRef = React.useRef(null)
      var closeRef = React.useRef(props.onClose)
      closeRef.current = props.onClose
      var closableRef = React.useRef(props.closable !== false)
      closableRef.current = props.closable !== false

      React.useLayoutEffect(function () {
        var element = dialogRef.current
        if (element === null) return undefined
        var doc = element.ownerDocument
        var previous = doc.activeElement
        restoreRef.current = previous instanceof HTMLElement ? previous : null
        var initial = element.querySelector('[data-modal-autofocus]')
          || element.querySelector(focusSelector) || element
        if (!element.contains(doc.activeElement)) initial.focus()
        var onKeyDown = function (event) {
          if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return
          if (event.key === 'Escape' && !event.shiftKey) {
            event.preventDefault()
            if (!event.repeat && closableRef.current) closeRef.current()
            return
          }
          if (event.key !== 'Tab') return
          var items = Array.prototype.slice.call(element.querySelectorAll(focusSelector))
            .filter(function (item) { return !item.closest('[hidden]') && !item.disabled })
          if (items.length === 0) return
          var first = items[0]
          var last = items[items.length - 1]
          var atEdge = event.shiftKey ? doc.activeElement === first : doc.activeElement === last
          if (doc.activeElement === element || !element.contains(doc.activeElement) || atEdge) {
            event.preventDefault()
            ;(event.shiftKey ? last : first).focus()
          }
        }
        doc.addEventListener('keydown', onKeyDown, true)
        return function () {
          doc.removeEventListener('keydown', onKeyDown, true)
          var target = restoreRef.current
          if (target !== null && target.isConnected && !target.closest('[inert], [hidden]')) {
            try { target.focus({ preventScroll: true }) } catch { /* focus return is best-effort */ }
          }
        }
      }, [])

      if (!props.open) return null
      return ReactDOM.createPortal(
        h('div', { style: rootStyle, role: 'presentation' },
          h('button', {
            type: 'button', 'aria-hidden': 'true', tabIndex: -1,
            style: maskStyle, onClick: function () { if (closableRef.current) closeRef.current() },
          }),
          h('div', {
            ref: dialogRef, tabIndex: -1, style: dialogStyle,
            role: 'dialog', 'aria-modal': 'true', 'aria-label': props.title,
          },
          h('div', { style: { display: 'flex', flexDirection: 'column', minWidth: 0 } },
            h('div', { style: headerStyle },
              h('h2', { style: titleStyle }, props.title),
              h('button', {
                type: 'button', 'aria-label': props.closeLabel, style: closeButtonStyle,
                onClick: function () { if (closableRef.current) closeRef.current() },
              }, h('span', { 'aria-hidden': true }, '×'))),
            props.description === undefined || props.description === '' ? null
              : h('p', { style: descriptionStyle }, props.description),
            props.children === undefined ? null : h('div', { style: bodyStyle }, props.children)),
          props.footer === undefined ? null : h('div', { style: footerStyle }, props.footer))),
        document.body,
      )
    }

    /* ----------------------------------------------------------- spinner */

    /** The 14px ring the host uses for in-flight reads. */
    function Ring(size) {
      var radius = size / 2 - 1.5
      return h(React.Fragment, null,
        h('style', null, '@keyframes dsh-purge-spin { to { transform: rotate(360deg); } }'),
        h('svg', {
        width: size, height: size, viewBox: '0 0 ' + size + ' ' + size,
        'aria-hidden': true,
        style: { display: 'block', animation: 'dsh-purge-spin 0.9s linear infinite' },
      }, h('circle', {
        cx: size / 2, cy: size / 2, r: radius, fill: 'none',
        stroke: 'var(--dsw-alias-label-secondary)', 'stroke-width': 1.5,
        'stroke-linecap': 'round', 'stroke-dasharray': (2 * Math.PI * radius * 0.75).toFixed(2) + ' ' + (2 * Math.PI * radius).toFixed(2),
      })))
    }

    /* ------------------------------------------------------------ dialog */

    var listStyle = {
      margin: '12px 0 0', padding: 0, listStyle: 'none',
      display: 'flex', flexDirection: 'column',
      maxHeight: 260, overflowY: 'auto',
    }
    var rowStyle = {
      display: 'flex', alignItems: 'center', gap: 10, padding: '7px 4px',
      borderTop: '0.5px solid var(--dsw-alias-border-l1)',
    }
    var rowTextStyle = {
      display: 'flex', flexDirection: 'column', minWidth: 0, flex: '1 1 auto',
    }
    var rowNameStyle = {
      fontSize: 13, lineHeight: '20px', color: 'var(--dsw-alias-label-primary)',
      overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
    }
    var rowPathStyle = {
      fontSize: 11, lineHeight: '16px', color: 'var(--dsw-alias-label-secondary)',
      overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
      direction: 'rtl', textAlign: 'left', unicodeBidi: 'plaintext',
    }
    var rowSideStyle = {
      flex: 'none', display: 'flex', flexDirection: 'column', alignItems: 'flex-end',
      fontSize: 11, lineHeight: '16px', color: 'var(--dsw-alias-label-secondary)',
      fontVariantNumeric: 'tabular-nums',
    }
    var sharedStyle = { color: 'var(--dsw-alias-state-warn-primary)' }
    var checkboxStyle = {
      flex: 'none', width: 15, height: 15, margin: 0,
      accentColor: 'var(--dsw-alias-brand-primary)', cursor: 'pointer',
    }
    var metaStyle = {
      margin: 0, fontSize: 12, lineHeight: '18px',
      color: 'var(--dsw-alias-label-secondary)',
    }
    var errorStyle = {
      margin: '12px 0 0', fontSize: 12, lineHeight: '18px',
      color: 'var(--dsw-alias-state-error-primary)', overflowWrap: 'anywhere',
    }
    var statusStyle = { margin: '12px 0 0', fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-label-secondary)' }

    /**
     * One purge request's dialog: scan on mount, list files with checkboxes,
     * confirm or cancel. In-flight and error state die with the request.
     * @param props - the captured request and the translator seat.
     * @returns The open dialog, or null when no request is pending.
     */
    function PurgeDialog(props) {
      var request = props.request
      var t = props.t
      var scanRef = React.useRef(null)
      var phaseState = React.useState('scanning')
      var phase = phaseState[0]
      var setPhase = phaseState[1]
      var dataState = React.useState(null)
      var scanData = dataState[0]
      var setScanData = dataState[1]
      var errorState = React.useState(null)
      var scanError = errorState[0]
      var setError = errorState[1]
      var checkedState = React.useState(function () { return new Set() })
      var checked = checkedState[0]
      var setChecked = checkedState[1]
      var deleteErrorState = React.useState(null)
      var deleteError = deleteErrorState[0]
      var setDeleteError = deleteErrorState[1]

      var close = React.useCallback(function () {
        if (phase === 'deleting') return
        setPurgeRequest(null)
      }, [phase])

      // One scan routine, reused: on mount, and again after a partially
      // failed delete so the checklist never offers files that are gone.
      var runScan = React.useCallback(function (clearError) {
        if (scanRef.current !== null) scanRef.current.abort()
        var lifetime = new AbortController()
        scanRef.current = lifetime
        setPhase('scanning')
        setScanData(null)
        if (clearError) setError(null)
        postRoute(SCAN_ROUTE, { sessionId: request.sessionId })
          .then(function (body) {
            if (lifetime.signal.aborted) return
            setScanData(body)
            var next = new Set()
            for (const file of Array.isArray(body.files) ? body.files : []) {
              if (!file.shared && file.exists) next.add(file.path)
            }
            setChecked(next)
            setPhase('ready')
          })
          .catch(function (reason) {
            if (lifetime.signal.aborted) return
            setError(reason instanceof Error ? reason.message : String(reason))
            setPhase('ready')
          })
      }, [request])

      React.useEffect(function () {
        runScan(true)
        return function () { if (scanRef.current !== null) scanRef.current.abort() }
      }, [runScan])

      var files = scanData !== null && Array.isArray(scanData.files) ? scanData.files : []
      var deletable = files.filter(function (file) { return !file.shared && file.exists })
      var allChecked = deletable.length > 0 && deletable.every(function (file) { return checked.has(file.path) })
      var deleting = phase === 'deleting'

      var toggle = React.useCallback(function (file, next) {
        setChecked(function (previous) {
          var copy = new Set(previous)
          if (next) copy.add(file.path)
          else copy.delete(file.path)
          return copy
        })
      }, [])

      var toggleAll = React.useCallback(function (next) {
        setChecked(function () {
          if (!next) return new Set()
          var copy = new Set()
          for (const file of deletable) copy.add(file.path)
          return copy
        })
      }, [deletable])

      var confirm = React.useCallback(function () {
        if (deleting) return
        setPhase('deleting')
        setDeleteError(null)
        var paths = []
        for (const file of deletable) if (checked.has(file.path)) paths.push(file.path)
        // Lenient: a partially failed purge answers 200 with its failure list
        // so the dialog can show what survived instead of a bare code.
        postRoute(DELETE_ROUTE, { sessionId: request.sessionId, paths: paths }, true)
          .then(function (body) {
            var failures = Array.isArray(body.failed) ? body.failed : []
            if (failures.length > 0) {
              setDeleteError(failures.map(function (entry) { return entry.id || entry.path || String(entry.error) }).join('; ') + ' (' + entryCode(failures[0]) + ')')
              runScan(false)
              return
            }
            setPurgeRequest(null)
            if (props.onNotify !== undefined) props.onNotify(t('toast.purged'), true)
          })
          .catch(function (reason) {
            setDeleteError(reason instanceof Error ? reason.message : String(reason))
            runScan(false)
          })
      }, [deleting, deletable, checked, request, props, t, runScan])

      var session = scanData !== null && scanData.session !== undefined ? scanData.session : null
      var logSize = 0
      if (scanData !== null && Array.isArray(scanData.sessionFiles)) {
        for (const file of scanData.sessionFiles) {
          if (typeof file.size === 'number') logSize += file.size
        }
      }

      var body = null
      if (phase === 'scanning') {
        body = h('div', {
          role: 'status', 'aria-live': 'polite',
          style: Object.assign({}, statusStyle, { display: 'flex', alignItems: 'center', gap: 8 }),
        }, Ring(14), h('span', null, t('dialog.scanning')))
      } else if (scanError !== null) {
        body = h(React.Fragment, null,
          h('p', { style: errorStyle, role: 'alert' }, t('dialog.scanFailed', { error: scanError })),
          h('p', { style: metaStyle }, t('dialog.scanFailedKept')))
      } else {
        var info = []
        if (session !== null) {
          info.push(h('p', { key: 'data', style: metaStyle },
            t('dialog.sessionData', {
              files: scanData.sessionFiles.length,
              size: formatBytes(logSize, t),
            })))
          if (session.descendantCount > 0) {
            var names = (Array.isArray(session.descendants) ? session.descendants : [])
              .map(function (entry) {
                return typeof entry.title === 'string' && entry.title !== '' ? entry.title : entry.id
              })
              .join(t('dialog.namesJoin'))
            info.push(h('p', { key: 'desc', style: metaStyle }, t('dialog.descendants', { names: names })))
          }
          if (session.forkCount > 0) {
            info.push(h('p', { key: 'forks', style: metaStyle }, t('dialog.forks', { count: session.forkCount })))
          }
          if (session.running) {
            info.push(h('p', { key: 'live', style: metaStyle }, t('dialog.live')))
          }
        }
        body = h(React.Fragment, null,
          info,
          files.length === 0
            ? h('p', { style: Object.assign({}, metaStyle, { marginTop: 12 }) }, t('dialog.noFiles'))
            : h(React.Fragment, null,
              h('p', { style: Object.assign({}, metaStyle, { marginTop: 12 }) },
                t('dialog.filesTitle', { count: files.length })),
              h('p', { style: metaStyle }, t('dialog.filesHint')),
              deletable.length > 1
                ? h('label', { style: Object.assign({}, rowStyle, { cursor: 'pointer' }) },
                  h('input', {
                    type: 'checkbox', style: checkboxStyle, checked: allChecked,
                    disabled: deleting,
                    ref: function (node) {
                      if (node !== null) {
                        node.indeterminate = !allChecked && deletable.some(function (file) { return checked.has(file.path) })
                      }
                    },
                    onChange: function (event) { toggleAll(event.target.checked) },
                  }),
                  h('span', { style: rowNameStyle }, t('dialog.selectAll')))
                : null,
              h('ul', { style: listStyle }, files.map(function (file, index) {
                var locked = file.shared || !file.exists
                var noteId = 'dsh-purge-file-' + index + '-shared'
                return h('li', { key: file.path, style: rowStyle },
                  h('input', {
                    type: 'checkbox', style: checkboxStyle,
                    checked: !locked && checked.has(file.path),
                    disabled: locked || deleting,
                    'aria-label': file.name,
                    'aria-describedby': file.shared ? noteId : undefined,
                    onChange: function (event) { toggle(file, event.target.checked) },
                  }),
                  h('span', { style: rowTextStyle },
                    h('span', { style: rowNameStyle, title: file.name }, file.name),
                    h('span', { style: rowPathStyle, title: file.path }, file.path)),
                  h('span', { style: rowSideStyle },
                    file.exists ? h('span', null, formatBytes(file.size, t)) : h('span', null, t('dialog.missing')),
                    file.shared ? h('span', { id: noteId, style: sharedStyle }, t('dialog.shared')) : null))
              }))))
      }
      if (deleteError !== null || deleting) {
        var extra = []
        if (deleting) {
          extra.push(h('p', { key: 'status', role: 'status', 'aria-live': 'polite', style: statusStyle }, t('dialog.deleting')))
        }
        if (deleteError !== null) {
          extra.push(h('p', { key: 'error', style: errorStyle, role: 'alert' }, t('dialog.deleteFailed', { error: deleteError })))
        }
        body = h(React.Fragment, null, body, extra)
      }

      return h(Modal, {
        open: true,
        title: t('dialog.title'),
        closeLabel: t('dialog.close'),
        description: session !== null && session.title !== ''
          ? t('dialog.desc', { title: session.title })
          : t('dialog.descNoTitle'),
        closable: !deleting,
        onClose: close,
        footer: h(React.Fragment, null,
          h('button', {
            type: 'button', style: buttonOutline, disabled: deleting,
            'data-modal-autofocus': deleting ? undefined : '',
            onClick: close,
          }, t('dialog.cancel')),
          h('button', {
            type: 'button', style: buttonDanger,
            disabled: deleting || phase === 'scanning',
            onClick: confirm,
          }, deleting ? t('dialog.deleting') : t('dialog.confirm'))),
      }, body)
    }

    function entryCode(failure) {
      return failure !== null && typeof failure === 'object' && typeof failure.error === 'string' ? failure.error : ''
    }

    /** The `shell.overlay` entry: the dialog while a purge is pending. */
    function PurgeOverlayHost(props) {
      var request = usePurgeRequest()
      if (request === null) return null
      return h(PurgeDialog, {
        key: request.at,
        request: request,
        t: translatorOf(),
        onNotify: props.contextMenus !== undefined ? function (text, success) {
          props.contextMenus.notify(text, success)
        } : undefined,
      })
    }

    /* ------------------------------------------------------------ plugin */

    var inject = ['slots', 'locale', 'contextMenus']

    function apply(ctx) {
      ctx.effect(function () {
        return ctx.locale.register(NS, { zh: zh, en: en })
      }, 'dsh-session-purge: dictionaries')

      boundTranslate = function (key, params) {
        return ctx.locale.bind(NS)(key, params)
      }
      var t = ctx.locale.bind(NS)

      // Order 700 with afterContent lands in the menu footer right after the
      // built-in Archive action (order 600), which is what "below Archive"
      // means in the shared popup.
      ctx.effect(function () {
        return ctx.contextMenus.register({
          id: 'session-purge.delete',
          target: 'session',
          order: 700,
          observe: function () { return [ctx.locale] },
          resolve: function (target) {
            return [{
              id: 'purge',
              label: t('menu.purgeSession'),
              icon: { key: 'session-purge.trash' },
              danger: true,
              afterContent: true,
              run: function () {
                setPurgeRequest({
                  sessionId: target.sessionId,
                  displayTitle: target.displayTitle,
                  at: Date.now(),
                })
              },
            }]
          },
        })
      }, 'dsh-session-purge: session menu item')

      ctx.slots.inject('contextMenu.icon', function* () {
        yield ctx.slots.register({ name: 'contextMenu.icon', key: 'session-purge.trash' }, PurgeIcon)
      })

      ctx.slots.inject('shell.overlay', function () {
        return ctx.slots.register(
          { name: 'shell.overlay', id: 'session-purge-dialog', order: 60 },
          function OverlayEntry() {
            return h(PurgeOverlayHost, { contextMenus: ctx.contextMenus })
          },
        )
      })
    }

    exports.apply = apply
    exports.inject = inject

    /** Exposed for the package's own tests only; not part of the plugin contract. */
    exports.__internals = {
      formatBytes: formatBytes,
      interpolate: interpolate,
      translatorOf: translatorOf,
      zh: zh,
      en: en,
    }

    return module.exports
  },
})
