/**
 * Git Truck in the right Sidebar of the DeepSeek Harness web client.
 *
 * The tab body embeds the git-truck web application the Host supervises. Only
 * the frame is third-party: the panel around it, its states, and its controls
 * belong to the Harness and use its theme tokens and locale service.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-git-truck',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const KIND = 'git-truck'
    const TAB_ID = '@local/dsh-git-truck'
    const NAMESPACE = 'dshGitTruck'
    const PREPARE_ROUTE = '/dsh-git-truck/prepare'
    const STATE_ROUTE = '/dsh-git-truck/state'
    /** The Host stops an unused server, so a visible panel keeps it warm. */
    const KEEPALIVE_MS = 60_000
    const PROGRESS_POLL_MS = 2_000

    const COPY = {
      en: {
        title: 'Git Truck',
        guideTitle: 'Git Truck',
        guideDescription: 'Repository history and authorship for this project',
        open: 'Open Git Truck',
        starting: 'Starting Git Truck…',
        startingHint: 'The first launch downloads git-truck (about 150 MB, DuckDB included), so it can take a few minutes.',
        failed: 'Git Truck could not start',
        noDirectory: 'This Session has no project directory yet.',
        retry: 'Retry',
        reload: 'Reload',
        fullscreen: 'Fullscreen',
        openInBrowser: 'Open in browser',
        repository: 'Repository path', chooseRepository: 'Open repository', useSession: 'Use Session',
        repositoryHint: 'Paste a repository folder path or select a recent path. Defaults to this Session.',
      },
      zh: {
        title: 'Git Truck',
        guideTitle: 'Git Truck',
        guideDescription: '查看本项目的仓库历史与作者分布',
        open: '打开 Git Truck',
        starting: '正在启动 Git Truck…',
        startingHint: '首次启动会下载 git-truck（约 150 MB，含 DuckDB），可能需要几分钟。',
        failed: 'Git Truck 未能启动',
        noDirectory: '当前会话还没有项目目录。',
        retry: '重试',
        reload: '刷新',
        fullscreen: '全屏',
        openInBrowser: '在浏览器中打开',
        repository: '仓库目录', chooseRepository: '打开仓库', useSession: '使用会话目录',
        repositoryHint: '粘贴仓库文件夹路径，或选择近期路径。默认使用当前会话目录。',
      },
    }

    let translate = key => COPY.en[key] ?? key
    const t = key => translate(key)

    /**
     * Ask the Host to prepare a server for this Session's project directory.
     * @param fetchImpl - HTTP carrier, injectable so the panel logic stays testable.
     * @param cwd - absolute Session directory.
     * @returns a ready URL, a failure with its reason, or the missing-directory state.
     */
    async function loadPanel(fetchImpl, cwd) {
      if (typeof cwd !== 'string' || cwd === '') return { status: 'no-cwd' }
      try {
        const response = await fetchImpl(PREPARE_ROUTE, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ path: cwd }),
        })
        // The failure reason travels in the body, including with a 503, so the
        // body is read before the status is judged.
        let payload = null
        try {
          payload = await response.json()
        } catch {
          payload = null
        }
        if (payload !== null && payload.status === 'ready' && typeof payload.url === 'string') {
          const ready = { status: 'ready', url: payload.url, origin: payload.origin }
          if (typeof payload.root === 'string') ready.root = payload.root
          if (typeof payload.viewUrl === 'string') ready.viewUrl = payload.viewUrl
          return ready
        }
        if (payload !== null && typeof payload.error === 'string' && payload.error !== '') {
          return { status: 'failed', error: payload.error }
        }
        return { status: 'failed', error: `Git Truck host answered HTTP ${String(response.status)}` }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return { status: 'failed', error: message }
      }
    }

    const TOKENS = {
      label: 'var(--dsw-alias-label-primary)',
      muted: 'var(--dsw-alias-label-secondary)',
      border: 'var(--dsw-alias-border-l1)',
      danger: 'var(--dsw-alias-state-error-primary)',
      accent: 'var(--dsw-alias-brand-primary)',
      layer: 'var(--dsw-alias-bg-layer-1)',
    }

    const buttonStyle = {
      font: 'inherit',
      fontSize: 12,
      lineHeight: '20px',
      color: TOKENS.label,
      background: 'transparent',
      border: '1px solid var(--dsw-alias-border-l1)',
      borderRadius: 7,
      padding: '4px 9px',
      whiteSpace: 'nowrap',
      backgroundColor: 'var(--dsw-alias-bg-layer-1)',
      cursor: 'pointer',
    }

    /**
     * The hover and focus rules inline styles cannot express. Installed once by
     * `apply` through `ctx.effect`, which removes the element on unload.
     */
    const LOCAL_STYLES = [
      '[data-dsh-git-truck-button]{transition:background-color 120ms ease}',
      '[data-dsh-git-truck-button]:hover{background:var(--dsw-alias-bg-layer-2)}',
      '[data-dsh-git-truck-button]:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}',
    ].join('')

    function TruckGlyph(props) {
      const size = props.size ?? 16
      return h(
        'svg',
        { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true, style: { display: 'block' } },
        h('path', {
          d: 'M2 7v3.5M2 7h6M2 17v-3.5M2 17h4',
          stroke: TOKENS.accent,
          strokeWidth: 1.6,
          strokeLinecap: 'round',
        }),
        h('rect', { x: 6, y: 8, width: 9, height: 8, rx: 1.6, fill: TOKENS.accent }),
        h('path', { d: 'M15 10h3.2l2.3 3v3H15z', fill: TOKENS.accent, opacity: 0.75 }),
        h('circle', { cx: 9.5, cy: 17.5, r: 1.8, fill: TOKENS.accent }),
        h('circle', { cx: 17.5, cy: 17.5, r: 1.8, fill: TOKENS.accent }),
      )
    }

    /**
     * The panel's drawing for one state. Pure on purpose: every branch is
     * exercised by the tests without a renderer or a Host.
     * @param props - the state, elapsed seconds, and the controls' handlers.
     */
    function PanelView({ state, elapsed, frameKey, onReload, onRetry, onToggleFullscreen }) {


      if (state.status === 'ready') {
        return h(
          'div',
          {
            style: {
              display: 'flex',
              flexDirection: 'column',
              flex: '1 1 auto',
              overflow: 'hidden',
              minHeight: 0,
              minWidth: 0,
              fontSize: 'var(--dsh-content-font-size-secondary, 13px)',
            },
          },
          h(
            'div',
            {
              style: {
                display: 'flex',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 6,
                padding: '2px 6px 4px',
                borderBottom: `0.5px solid ${TOKENS.border}`,
                color: TOKENS.muted,
                fontSize: 12,
              },
            },
            h(TruckGlyph, { size: 14 }),
            h(
              'span',
              {
                title: state.root,
                style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
              },
              state.root,
            ),
            h(
              'button',
              { type: 'button', 'data-dsh-git-truck-button': '', style: buttonStyle, onClick: onReload },
              t('reload'),
            ),
            h(
              'button',
              {
                type: 'button',
                'data-dsh-git-truck-button': '',
                style: buttonStyle,
                onClick: event => onToggleFullscreen(event.currentTarget),
              },
              t('fullscreen'),
            ),
            h(
              'a',
              {
                href: state.url,
                target: '_blank',
                rel: 'noreferrer',
                'data-dsh-git-truck-button': '',
                style: { ...buttonStyle, textDecoration: 'none' },
              },
              t('openInBrowser'),
            ),
          ),
          h('iframe', {
            key: frameKey,
            src: state.viewUrl || state.url,
            title: 'Git Truck',
            referrerPolicy: 'no-referrer',
            allow: 'fullscreen',
            style: { flex: 1, minHeight: 0, width: '100%', border: 0, background: TOKENS.layer },
          }),
        )
      }

      const failed = state.status === 'failed'
      const message = state.status === 'no-cwd' ? t('noDirectory') : failed ? state.error : t('starting')
      return h(
        'div',
        {
          role: failed ? 'alert' : 'status',
          style: {
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'flex-start',
            gap: 8,
            padding: '16px 12px',
            color: TOKENS.label,
            fontSize: 'var(--dsh-content-font-size-secondary, 13px)',
            lineHeight: '20px',
          },
        },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8 } },
          h(TruckGlyph, { size: 18 }),
          h('strong', { style: { fontWeight: 600 } }, failed ? t('failed') : t('title')),
        ),
        h(
          'div',
          { style: { color: failed ? TOKENS.danger : TOKENS.muted, wordBreak: 'break-word' } },
          state.status === 'loading' && elapsed > 0 ? `${message} ${String(elapsed)}s` : message,
        ),
        state.status === 'loading' ? h('div', { style: { color: TOKENS.muted } }, t('startingHint')) : null,
        failed
          ? h('button', { type: 'button', 'data-dsh-git-truck-button': '', style: buttonStyle, onClick: onRetry }, t('retry'))
          : null,
      )
    }

    function updateRecent(previous, path) {
      return [...new Set([path, ...previous].filter(value => typeof value === 'string' && value.trim()))].slice(0, 8)
    }

    function RepositoryPicker({ cwd, selected, draft, recent = [], onDraft, onOpen, onSession, listId = 'dsh-truck-recent' }) {
      return h('form', {
        'data-dsh-truck-picker': '',
        title: t('repositoryHint'),
        onSubmit: event => { event.preventDefault(); if (draft?.trim()) onOpen?.(draft.trim()) },
        style: { display: 'grid', gridTemplateColumns: 'minmax(100px, 1fr) auto auto', alignItems: 'center', gap: 6, padding: '8px 10px', borderBottom: `0.5px solid ${TOKENS.border}`, flex: 'none' },
      },
        h('label', { style: { minWidth: 0, fontSize: 12, color: TOKENS.muted } },
          h('span', { style: { position:'absolute',width:1,height:1,overflow:'hidden',clipPath:'inset(50%)' } }, t('repository')),
          h('input', { 'aria-label': t('repository'), value: draft, list: listId,
            placeholder: cwd || t('repository'), onChange: event => onDraft?.(event.target.value),
            style: { display: 'block', boxSizing: 'border-box', width: '100%', minWidth: 0, padding: '7px 9px', borderRadius: 6, border: `1px solid ${TOKENS.border}`, background: 'var(--dsw-alias-bg-base)', color: TOKENS.label, font: 'inherit' },
          })),
        h('datalist', { id: listId }, ...recent.map(path => h('option', { key: path, value: path }))),
        h('button', { type: 'submit', style: buttonStyle, 'data-dsh-git-truck-button': '' }, t('chooseRepository')),
        h('button', { type: 'button', disabled: !cwd, style: buttonStyle, onClick: onSession, 'data-dsh-git-truck-button': '' }, t('useSession')),
      )
    }

    const NO_SESSIONS = () => undefined

    /**
     * Stateful shell of the panel: owns the Host conversation, the progress
     * clock, and the keepalive poll, and hands one state to {@link PanelView}.
     * @param props - the Session's working directory.
     */
    function Panel({ cwd }) {
      const [selected, setSelected] = React.useState(cwd || '')
      const [draft, setDraft] = React.useState(cwd || '')
      const [recent, setRecent] = React.useState([])
      React.useEffect(() => { setSelected(cwd || ''); setDraft(cwd || '') }, [cwd])
      const choose = path => {
        setSelected(path); setDraft(path); setAttempt(value => value + 1)
        setRecent(previous => updateRecent(previous, path))
      }
      const [state, setState] = React.useState({ status: 'loading' })
      const [attempt, setAttempt] = React.useState(0)
      const [frameKey, setFrameKey] = React.useState(0)
      const [elapsed, setElapsed] = React.useState(0)

      React.useEffect(() => {
        if (typeof selected !== 'string' || selected === '') {
          setState({ status: 'no-cwd' })
          return () => {}
        }
        let live = true
        setState({ status: 'loading' })
        setElapsed(0)
        loadPanel(fetch, selected).then(next => {
          if (live) {
            setState(next)
            if (next.status === 'ready') setRecent(previous => updateRecent(previous, selected))
          }
        })
        return () => {
          live = false
        }
      }, [selected, attempt])

      // Progress while the Host starts a child: elapsed seconds, and the
      // Host's own state when it has something more to say.
      React.useEffect(() => {
        if (state.status !== 'loading') return () => {}
        const startedAt = Date.now()
        const ticker = setInterval(() => {
          setElapsed(Math.round((Date.now() - startedAt) / 1000))
        }, 1_000)
        const poll = async () => {
          try {
            const response = await fetch(STATE_ROUTE, { headers: { accept: 'application/json' } })
            if (!response.ok) return
            const payload = await response.json()
            if (
              payload !== null &&
              typeof payload === 'object' &&
              typeof payload.error === 'string' &&
              payload.error !== ''
            ) {
              setState({ status: 'failed', error: payload.error })
            }
          } catch {
            // A missing state read is not a failure of the launch itself.
          }
        }
        const poller = setInterval(poll, PROGRESS_POLL_MS)
        return () => {
          clearInterval(ticker)
          clearInterval(poller)
        }
      }, [state.status])

      // A live panel keeps the Host's server from idling out, and recovers the
      // page when the child died behind it.
      React.useEffect(() => {
        if (state.status !== 'ready') return () => {}
        let live = true
        const poll = async () => {
          try {
            const response = await fetch(STATE_ROUTE, { headers: { accept: 'application/json' } })
            if (!response.ok) return
            const payload = await response.json()
            if (live && payload !== null && typeof payload === 'object' && payload.status !== 'ready') {
              setAttempt(value => value + 1)
            }
          } catch {
            // Offline hosts recover on the next poll.
          }
        }
        const poller = setInterval(poll, KEEPALIVE_MS)
        return () => {
          live = false
          clearInterval(poller)
        }
      }, [state.status])

      return h('section', { style: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, minWidth: 0 } },
        h(RepositoryPicker, { cwd, selected, draft, recent, onDraft: setDraft, onOpen: choose, onSession: () => choose(cwd) }),
        h(PanelView, {
        state,
        elapsed,
        frameKey,
        onReload: () => {
          setFrameKey(value => value + 1)
          setAttempt(value => value + 1)
        },
        onRetry: () => {
          setAttempt(value => value + 1)
        },
        onToggleFullscreen: element => toggleFullscreen(element),
      }))
    }

    function Body(props) {
      // useSessions is a standard scope prop; the fallback keeps the hook call
      // unconditional in a composition that omits it.
      const useSessions = props.useSessions ?? NO_SESSIONS
      const sessionId = props.sessionId
      const cwd = useSessions(state => (state.byId[sessionId] ?? {}).cwd)
      return h(Panel, { cwd })
    }

    function HeaderButton() {
      const open = () => {
        try {
          openTab()
        } catch (error) {
          console.error('[git-truck] could not open the tab', error)
        }
      }
      return h(
        'button',
        {
          type: 'button',
          title: t('open'),
          'aria-label': t('open'),
          'data-dsh-git-truck-button': '',
          onClick: open,
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 28,
            height: 28,
            padding: 0,
            border: 'none',
            borderRadius: 6,
            background: 'transparent',
            color: TOKENS.label,
            cursor: 'pointer',
          },
        },
        h(TruckGlyph, { size: 16 }),
      )
    }

    let openTab = () => {}
    let toggleFullscreen = () => false

    return {
      inject: ['slots', 'locale', 'sidebarRightTabs', 'sidebarRight'],
      apply(ctx) {
        translate = typeof ctx.locale.bind === 'function' ? ctx.locale.bind(NAMESPACE) : translate
        openTab = () => {
          ctx.sidebarRight.openTab(KIND)
        }
        toggleFullscreen = element => {
          try {
            const target = ctx.sidebarRight.commandTarget(element)
            if (target === undefined || target === null) return false
            ctx.sidebarRight.toggleFullscreen(target)
            return true
          } catch (error) {
            console.error('[git-truck] could not switch the panel presentation', error)
            return false
          }
        }

        ctx.effect(() => ctx.locale.register(NAMESPACE, 'en', COPY.en), 'git-truck:copy-en')
        ctx.effect(() => ctx.locale.register(NAMESPACE, 'zh', COPY.zh), 'git-truck:copy-zh')

        ctx.effect(() => {
          if (typeof document === 'undefined' || document.head === undefined || document.head === null) {
            return () => {}
          }
          const element = document.createElement('style')
          element.setAttribute('data-dsh-git-truck', '')
          element.textContent = LOCAL_STYLES
          document.head.appendChild(element)
          return () => {
            element.remove()
          }
        }, 'git-truck:styles')

        ctx.effect(
          () =>
            ctx.sidebarRightTabs.register({
              id: TAB_ID,
              kind: KIND,
              priority: 'extension',
              title: () => t('title'),
              guide: [
                {
                  id: 'open',
                  order: 40,
                  title: () => t('guideTitle'),
                  description: () => t('guideDescription'),
                  icon: TruckGlyph,
                },
              ],
            }),
          'git-truck:type',
        )

        ctx.effect(
          () =>
            ctx.slots.inject('sidebar.right.pane.tab', () =>
              ctx.slots.register(
                // This seat is session-scoped, so the framework hands the body
                // `sessionId` and `useSessions` as standard props.
                { name: 'sidebar.right.pane.tab', key: TAB_ID, locale: NAMESPACE },
                Body,
              ),
            ),
          'git-truck:body',
        )

        ctx.effect(
          () =>
            ctx.slots.inject('conversation.session.header.utilities', () =>
              ctx.slots.register(
                { name: 'conversation.session.header.utilities', id: TAB_ID, order: 40, locale: NAMESPACE },
                HeaderButton,
              ),
            ),
          'git-truck:header',
        )
      },
      // Test seams: the panel's Host conversation, the presentation request,
      // and the drawing for one state (no renderer needed).
      __testing: {
        renderRepositoryPicker: props => RepositoryPicker(props),
        updateRecent,
        loadPanel,
        toggleFullscreen: element => toggleFullscreen(element),
        renderPanel: (state, elapsed = 0, frameKey = 0) =>
          PanelView({ state, elapsed, frameKey, onReload() {}, onRetry() {}, onToggleFullscreen() {} }),
      },
    }
  },
})
