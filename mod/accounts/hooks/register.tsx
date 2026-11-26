// accounts · /account
// Shows every Claude account (A = ~/.claude, and each other account X in
// ~/.claude-x, as lib.zsh beside claude-multi.zsh defines them) with its global
// usage, and moves the current conversation to another one. Runs locally, with
// no model call, so it still works when the current account is at its usage
// limit.
//
// The usage comes from usage.zsh beside claude-multi.zsh: it asks Anthropic's API
// with each account's own login (the figures /usage shows, across every session
// and device) and saves the reading in the state folder, where this mod reads it.
// When an account's token has expired, usage.zsh has Claude Code renew it, so
// every session start keeps every login alive.
//
// The status line shows this account's 5 h and weekly figures, live: each time
// a window moves a point during a turn (`session.measure`), and every minute
// between turns, so what other sessions and devices spend shows up too.
//
// The switch itself belongs to the `claude` launcher in claude-multi.zsh: this
// mod writes `<token>.switch` in the state folder and ends the process; the
// launcher sees the file and resumes the same session with that account.
//
// At a usage limit (CC_AT_LIMIT=ask, the default) nothing closes: a question
// shows above the prompt, answered with a digit in the empty prompt: continue
// on another account (the launcher reopens the conversation there and tells
// Claude to carry on), wait here until the limit resets (then it carries on
// by itself), or do nothing. CC_AT_LIMIT=switch keeps the old way (hook.zsh
// closes the session and the launcher moves on), CC_AT_LIMIT=stop does nothing.
//
// Claude Code opens its own menu at a limit by running /rate-limit-options.
// That first run is answered by this question instead, so the accounts are
// the first thing offered; the question has a row that opens Claude Code's
// menu (usage credits, upgrade…), and /rate-limit-options typed later is
// Claude Code's own again.

import { atom, read, update } from 'claude-code'
import type { EngineInterface, PromptOrigin, Register, Timer } from 'claude-code'

import type { Account, Acct, Alert, Limit, Snapshot, View } from '../types'

const PANE = 'accounts'
const COMMAND = 'account'
/** Another account's folder in $HOME (lib.zsh's rule): `.claude-<letter>`, b to z. */
const ACCOUNT_DIR = /^\.claude-([b-z])$/
/** What the `claude` launcher names this session by, `ccm-<pid>-<time>`. */
const LAUNCHER_TOKEN = /^ccm-\d+-\d+$/
const KILL_DELAY_MS = 900
/** A saved reading younger than this is shown without asking the API again. */
const MAX_AGE_S = 60
/** How often an interactive session rereads its account's usage for the status line. */
const POLL_MS = 60_000
/** A reading this fresh (any session's turn or poll) spares the poll a request. */
const POLL_MAX_AGE_S = 50
/** From this percentage a window is drawn as a warning. */
const HIGH_PCT = 80
/** The wait assumed when the 429 named no reset, as hook.zsh assumes. */
const GUESS_MS = 5 * 3600_000
/** After the reset, this much more before carrying on: resets are rounded to the minute. */
const WAIT_MARGIN_MS = 60_000
/** Sent by itself once a wait at the limit is over. */
const RESUME_TEXT = 'The usage limit has reset. Continue exactly where you left off.'
/** Claude Code's own command for its menu at a usage limit, which it runs by itself then. */
const CLAUDE_MENU = 'rate-limit-options'
/** That long after the limit was hit, a run of CLAUDE_MENU is still the one Claude Code made by itself. */
const MENU_WINDOW_MS = 120_000

const PLAN: Record<string, string> = {
  claude_pro: 'Pro',
  claude_max: 'Max',
  claude_team: 'Team',
  claude_enterprise: 'Enterprise',
}
const WINDOW: Record<string, string> = {
  five_hour: '5h',
  seven_day: 'week',
  seven_day_opus: 'week Opus',
  seven_day_sonnet: 'week Sonnet',
  spend_limit: 'spend',
}
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const UNREADABLE = "couldn't be read just now"
/** Why usage.zsh could not read an account, by its exit code. */
function usageProblem(id: Acct, exitCode: number): string {
  if (exitCode === 2) return `logged out: run claude-${id} in a terminal and /login`
  if (exitCode === 3) return "login couldn't be renewed just now"
  return UNREADABLE
}

const EMPTY: View = { accounts: [], isUnderLauncher: false, isRefreshing: false, sessionId: '', tzOffsetMin: 0, now: 0 }
const view = atom({ plugin: 'accounts', key: 'view' } as const, EMPTY, { shape: 'view-2' })
const alert = atom({ plugin: 'accounts', key: 'alert' } as const, null as Alert | null, { shape: 'alert-1' })

type Paths = { home: string; base: string; state: string; current: Acct; token?: string }
type Problems = Partial<Record<Acct, string>>

const trimSlash = (s: string) => s.replace(/\/+$/, '')
const upper = (id: Acct) => id.toUpperCase()

async function paths($: EngineInterface): Promise<Paths> {
  const home = trimSlash((await $.env.get('HOME')) ?? '')
  const base = (await $.env.get('CLAUDE_MULTI_HOME')) || `${home}/.config/claude-multi`
  const configDir = trimSlash((await $.env.get('CLAUDE_CONFIG_DIR')) ?? '')
  // The launcher's token (ccm-<pid>-<time>) names files in the state folder: nothing else is taken.
  const raw = (await $.env.get('CC_MULTI_TOKEN')) ?? ''
  const token = LAUNCHER_TOKEN.test(raw) ? raw : undefined
  const inHome = configDir.startsWith(`${home}/`) ? ACCOUNT_DIR.exec(configDir.slice(home.length + 1)) : null
  return { home, base, state: `${base}/state`, current: inHome?.[1] ?? 'a', token }
}

/** The accounts, in order: a, then one per `~/.claude-<letter>` folder. */
async function accountIds($: EngineInterface, p: Paths): Promise<Acct[]> {
  try {
    const found = (await $.fs.list(p.home))
      .filter(e => e.kind === 'dir')
      .map(e => ACCOUNT_DIR.exec(e.name)?.[1])
      .filter((id): id is Acct => Boolean(id))
    return ['a', ...found.sort()]
  } catch {
    return p.current === 'a' ? ['a'] : ['a', p.current]
  }
}

async function readText($: EngineInterface, path: string): Promise<string | undefined> {
  try {
    return String(await $.fs.read(path))
  } catch {
    return undefined
  }
}

async function readJson<T>($: EngineInterface, path: string): Promise<T | undefined> {
  const text = await readText($, path)
  if (!text) return undefined
  try {
    return JSON.parse(text) as T
  } catch {
    return undefined
  }
}

type GlobalConfig = { oauthAccount?: { emailAddress?: string; organizationType?: string | null } }

async function login($: EngineInterface, p: Paths, id: Acct) {
  const file = id === 'a' ? `${p.home}/.claude.json` : `${p.home}/.claude-${id}/.claude.json`
  const account = (await readJson<GlobalConfig>($, file))?.oauthAccount
  return {
    email: account?.emailAddress,
    plan: account?.organizationType ? PLAN[account.organizationType] : undefined,
  }
}

async function liveLimits($: EngineInterface): Promise<Limit[]> {
  try {
    const { rateLimits } = await $.session.usage()
    return rateLimits.map(({ kind, percentUsed, resetsAt }) => ({ kind, percentUsed, resetsAt }))
  } catch {
    return []
  }
}

const snapshot = ($: EngineInterface, p: Paths, id: Acct) => readJson<Snapshot>($, `${p.state}/usage-${id}.json`)

/** Has usage.zsh read each account's global usage afresh (every account when not told); resolves what failed. */
async function refreshUsage($: EngineInterface, only?: readonly Acct[], maxAgeS = MAX_AGE_S): Promise<Problems> {
  const p = await paths($)
  const ids = only ?? (await accountIds($, p))
  const problems: Problems = {}
  await Promise.all(
    ids.map(async id => {
      try {
        const { exitCode } = await $.process.run(['/bin/zsh', `${p.base}/usage.zsh`, id, String(maxAgeS)], { timeoutMs: 20_000 })
        if (exitCode !== 0) problems[id] = usageProblem(id, exitCode)
      } catch {
        problems[id] = UNREADABLE
      }
    }),
  )
  return problems
}

async function limitedUntil($: EngineInterface, p: Paths, id: Acct): Promise<number> {
  const seconds = Number((await readText($, `${p.state}/limit-${id}`))?.trim())
  return Number.isFinite(seconds) ? seconds * 1000 : 0
}

// The module's environment may not run in the machine's time zone, so the
// offset comes from `date` once per load and times are drawn from UTC fields.
let tzCache: number | undefined
async function tzOffsetMin($: EngineInterface): Promise<number> {
  if (tzCache !== undefined) return tzCache
  try {
    const { stdout } = await $.process.run(['/bin/date', '+%z'])
    const m = /([+-])(\d\d)(\d\d)/.exec(stdout)
    tzCache = m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0
  } catch {
    tzCache = 0
  }
  return tzCache
}

const pad = (n: number) => String(n).padStart(2, '0')

function clock(ms: number, v: Pick<View, 'now' | 'tzOffsetMin'>): string {
  // Rounded to the minute: a reset at 12:39:59.9 reads 12:40.
  const d = new Date(Math.round(ms / 60_000) * 60_000 + v.tzOffsetMin * 60_000)
  const today = new Date(v.now + v.tzOffsetMin * 60_000)
  const hm = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`
  const isToday = d.toISOString().slice(0, 10) === today.toISOString().slice(0, 10)
  return isToday ? hm : `${DAYS[d.getUTCDay()]} ${hm}`
}

function ago(ms: number, now: number): string {
  const min = Math.round((now - ms) / 60_000)
  if (min < 1) return 'just now'
  if (min < 60) return `${min} min ago`
  const h = Math.round(min / 60)
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`
}

/** A window's share used now: 0 once it has reset since the reading. */
function percentNow(l: Limit, now: number): number {
  const reset = l.resetsAt ? Date.parse(l.resetsAt) : NaN
  return reset <= now ? 0 : Math.round(l.percentUsed)
}

const isHigh = (a: Account, now: number) => a.limits.some(l => percentNow(l, now) >= HIGH_PCT)

function usageText(a: Account, v: View): string {
  if (!a.limits.length) {
    if (a.usageProblem) return `usage: ${a.usageProblem}`
    return v.isRefreshing ? 'usage: checking…' : 'usage: no reading yet'
  }
  const parts = a.limits.map(l => {
    const name = WINDOW[l.kind] ?? l.kind
    const reset = l.resetsAt ? Date.parse(l.resetsAt) : NaN
    if (reset <= v.now) return `${name} 0% (reset)`
    const when = Number.isFinite(reset) ? ` (resets ${clock(reset, v)})` : ''
    return `${name} ${Math.round(l.percentUsed)}%${when}`
  })
  const age = a.limitsAt ? ` · checked ${ago(a.limitsAt, v.now)}` : ''
  const note = a.usageProblem ? ` · ${a.usageProblem}` : ''
  return `usage: ${parts.join(' · ')}${age}${note}`
}

async function buildView($: EngineInterface, problems: Problems = {}, isRefreshing = false): Promise<View> {
  const p = await paths($)
  const now = await $.clock.now()
  const ids = await accountIds($, p)
  const active = (await readText($, `${p.state}/active`))?.trim() ?? ''
  const defaultId = ids.includes(active) ? active : 'a'
  const accounts = await Promise.all(
    ids.map(async (id): Promise<Account> => {
      const snap = await snapshot($, p, id)
      const until = await limitedUntil($, p, id)
      const usageProblem = problems[id]
      return {
        id,
        ...(await login($, p, id)),
        limits: snap?.limits ?? [],
        ...(snap ? { limitsAt: Date.parse(snap.at) } : {}),
        ...(usageProblem ? { usageProblem } : {}),
        limitedUntil: until > now ? until : 0,
        isCurrent: id === p.current,
        isDefault: id === defaultId,
      }
    }),
  )
  return {
    accounts,
    isUnderLauncher: Boolean(p.token),
    isRefreshing,
    sessionId: await $.session.id(),
    tzOffsetMin: await tzOffsetMin($),
    now,
  }
}

function describe(v: View): string {
  const lines = ['Claude accounts']
  for (const a of v.accounts) {
    const tags = [
      a.isCurrent && 'this session',
      a.isDefault && 'default',
      a.limitedUntil && `at its limit until ${clock(a.limitedUntil, v)}`,
    ].filter(Boolean)
    const plan = a.plan ? ` (${a.plan})` : ''
    lines.push(`${a.isCurrent ? '▶' : ' '} ${upper(a.id)}  ${a.email ?? 'not logged in'}${plan}${tags.length ? `  · ${tags.join(' · ')}` : ''}`)
    lines.push(`     ${usageText(a, v)}`)
  }
  const others = v.accounts.filter(a => !a.isCurrent).map(a => a.id)
  if (others.length) lines.push('', `/account ${others.join(' | ')}  → continue this conversation on that account`)
  return lines.join('\n')
}

type Choice = { text: string; isRestarting: boolean }

async function choose($: EngineInterface, target: Acct): Promise<Choice> {
  const p = await paths($)
  const T = upper(target)
  await $.fs.write(`${p.state}/active`, target)
  if (target === p.current) {
    return { text: `You're already on account ${T}. It stays the default for new sessions.`, isRestarting: false }
  }

  const { email } = await login($, p, target)
  const who = email ? ` (${email})` : ''
  const now = await $.clock.now()
  const until = await limitedUntil($, p, target)
  const warning = until > now ? `\nHeads up: account ${T} is at its limit until ${clock(until, { now, tzOffsetMin: await tzOffsetMin($) })}.` : ''
  const sessionId = await $.session.id()
  const isAtLimit = (await read($, alert)) !== null

  if (!p.token) {
    return {
      text: [
        `Account ${T}${who} is now the default for new sessions.${warning}`,
        "This session wasn't opened with `claude` from the terminal, so it can't reopen itself.",
        `To continue this conversation on account ${T}, leave with /exit and run:`,
        `  claude --resume ${sessionId}`,
      ].join('\n'),
      isRestarting: false,
    }
  }

  const { CLAUDE_PID: pid } = await $.process.hookEnv()
  if (!pid) {
    return { text: `Couldn't find Claude's process to restart it. Leave with /exit and run: claude --resume ${sessionId}`, isRestarting: false }
  }
  await $.fs.write(`${p.state}/${p.token}.sid`, sessionId)
  // "continue": it was chosen at a usage limit, so the launcher tells Claude to carry on there.
  await $.fs.write(`${p.state}/${p.token}.switch`, isAtLimit ? `${target} continue` : target)
  await endAlert($)
  // Leave time for the answer to draw before the launcher takes over.
  $.clock.after(KILL_DELAY_MS, () => {
    void $.process.run(['/bin/kill', '-TERM', pid]).catch(() => undefined)
  })
  return { text: `Switching to account ${T}${who}: this conversation reopens there in a moment…${warning}`, isRestarting: true }
}

/** `/account <arg>`: a letter, a position (1, 2, …), or `other`: the next logged-in account not at its limit. */
async function parseTarget($: EngineInterface, arg: string): Promise<Acct | undefined> {
  const p = await paths($)
  const ids = await accountIds($, p)
  if (ids.includes(arg)) return arg
  if (/^[1-9]$/.test(arg)) return ids[Number(arg) - 1]
  if (arg !== 'other' && arg !== 'switch') return undefined
  const i = ids.indexOf(p.current)
  const order = [...ids.slice(i + 1), ...ids.slice(0, Math.max(i, 0))]
  const now = await $.clock.now()
  for (const id of order) {
    if ((await limitedUntil($, p, id)) <= now && (await login($, p, id)).email) return id
  }
  return order[0]
}

/**
 * Draws the status line from the newest saved reading of this account, which
 * any of its sessions may have written (a turn, a measure, a poll); this
 * session's own figures only stand in before there is one.
 */
async function refreshStatus($: EngineInterface): Promise<void> {
  const p = await paths($)
  const { email } = await login($, p, p.current)
  const limits = (await snapshot($, p, p.current))?.limits ?? (await liveLimits($))
  const now = await $.clock.now()
  const parts = [`Account ${upper(p.current)}${email ? ` · ${email.split('@')[0]}` : ''}`]
  for (const l of limits) {
    if (l.kind === 'five_hour' || l.kind === 'seven_day') parts.push(`${WINDOW[l.kind]} ${percentNow(l, now)}%`)
  }
  $.ui.status(parts.join(' · '))
}

// After each turn: keep a reading of this account's usage (the headers of the
// turn's own requests carry the account's global figures), and clear its limit
// mark once it answers again.
async function afterTurn($: EngineInterface, reason: string): Promise<void> {
  const p = await paths($)
  await saveReading($, p, await liveLimits($))
  if (reason === 'answer' && (await limitedUntil($, p, p.current)) > 0) {
    await $.fs.write(`${p.state}/limit-${p.current}`, '0')
  }
  await refreshStatus($)
}

/** Saves this session's figures as its account's newest reading. */
async function saveReading($: EngineInterface, p: Paths, limits: readonly Limit[]): Promise<void> {
  if (!limits.length) return
  const snap: Snapshot = {
    at: new Date(await $.clock.now()).toISOString(),
    limits: limits.map(({ kind, percentUsed, resetsAt }) => ({ kind, percentUsed, resetsAt })),
  }
  await $.fs.write(`${p.state}/usage-${p.current}.json`, JSON.stringify(snap))
}

// Between turns: this account's global usage from the API, at most once a
// minute across its sessions (usage.zsh skips the request when a fresh enough
// reading is saved). One poll at a time: a slow one makes the next wait.
let isPolling = false
async function poll($: EngineInterface): Promise<void> {
  if (isPolling) return
  isPolling = true
  try {
    await refreshUsage($, [(await paths($)).current], POLL_MAX_AGE_S)
    await refreshStatus($)
  } finally {
    isPolling = false
  }
}

// At a usage limit: record until when, from the windows the 429 reported.
// hook.zsh (beneath, as the settings hook) writes a 5 h guess when this found
// nothing (and, with CC_AT_LIMIT=switch, ends the session so the launcher moves on).
async function markLimited($: EngineInterface): Promise<void> {
  const p = await paths($)
  const now = await $.clock.now()
  const resets = (await liveLimits($))
    .filter(l => l.percentUsed >= 100 && l.resetsAt)
    .map(l => Date.parse(l.resetsAt ?? ''))
    .filter(ms => ms > now)
  if (resets.length) await $.fs.write(`${p.state}/limit-${p.current}`, String(Math.ceil(Math.max(...resets) / 1000)))
}

// ── The question at a usage limit ──────────────────────────────────────────

/** The pending "wait" (a module variable: session.start arms it again after a reload). */
let waitTimer: Timer | undefined

/** Takes the question away and stops any wait. */
async function endAlert($: EngineInterface): Promise<void> {
  waitTimer?.cancel()
  waitTimer = undefined
  await update($, alert, () => null)
}

/** Whether a usage limit is met with the question (CC_AT_LIMIT), and someone can see it. */
async function asksAtLimit($: EngineInterface, p: Paths): Promise<boolean> {
  const mode = ((await $.env.get('CC_AT_LIMIT')) || 'ask').toLowerCase()
  if (mode === 'stop' || (mode === 'switch' && p.token)) return false
  return Boolean(await $.session.surface())
}

/** The raise in progress: the limit hook and Claude Code's menu may both ask for one. */
let raising: Promise<void> | undefined
function raiseAlertOnce($: EngineInterface): Promise<void> {
  raising ??= raiseAlert($).finally(() => {
    raising = undefined
  })
  return raising
}

/** Shows the question above the prompt, unless CC_AT_LIMIT says otherwise or nobody can see it. */
async function raiseAlert($: EngineInterface): Promise<void> {
  const p = await paths($)
  if (!(await asksAtLimit($, p))) return
  const now = await $.clock.now()
  const marked = await limitedUntil($, p, p.current)
  const until = marked > now ? marked : now + GUESS_MS
  waitTimer?.cancel()
  waitTimer = undefined
  // The view first: the question draws its times and choices from it.
  const v = await buildView($, {}, true)
  await update($, view, () => v)
  await update($, alert, () => ({ from: p.current, until }))
  void $.ui
    .notify(`Account ${upper(p.current)} hit its usage limit (resets ${clock(until, v)}). Choose in Claude: another account, or wait.`, { title: 'Claude accounts' })
    .catch(() => undefined)

  // Fresh figures for every account; the API may also say exactly when this one resets.
  const fresh = await buildView($, await refreshUsage($))
  await update($, view, () => fresh)
  const exact = await limitedUntil($, p, p.current)
  if (exact > now) await update($, alert, a => (a && a.from === p.current && !a.waitUntil ? { ...a, until: exact } : a))
}

/** "Wait": carry on by itself in this session once the limit has reset. */
async function startWait($: EngineInterface): Promise<void> {
  const a = await read($, alert)
  if (!a) return
  const waitUntil = a.until + WAIT_MARGIN_MS
  await update($, alert, x => (x ? { ...x, waitUntil } : x))
  await armWait($, waitUntil)
}

async function armWait($: EngineInterface, at: number): Promise<void> {
  waitTimer?.cancel()
  const ms = Math.max(1000, at - (await $.clock.now()))
  waitTimer = $.clock.after(ms, () => void resumeAfterWait($).catch(() => undefined))
}

async function resumeAfterWait($: EngineInterface): Promise<void> {
  waitTimer = undefined
  // Only the timer that still finds the wait in place sends the prompt (a reload may leave two).
  let isDue = false
  await update($, alert, a => {
    isDue = Boolean(a?.waitUntil)
    return null
  })
  if (isDue) await $.prompt.submit({ text: RESUME_TEXT })
}

/** An account's figures in a few words, for the question's choices. */
function brief(a: Account, v: View): string {
  if (a.limitedUntil) return `⚠ at its limit until ${clock(a.limitedUntil, v)}`
  const parts = a.limits
    .filter(l => l.kind === 'five_hour' || l.kind === 'seven_day')
    .map(l => `${WINDOW[l.kind]} ${percentNow(l, v.now)}%`)
  if (parts.length) return parts.join(' · ')
  return a.usageProblem ?? (v.isRefreshing ? 'checking usage…' : 'usage not read yet')
}

async function continueOn($: EngineInterface, id: Acct): Promise<void> {
  const choice = await choose($, id)
  $.ui.toast(choice.text, { timeoutMs: choice.isRestarting ? 6000 : 15_000 })
}

// ── Claude Code's own menu at the limit ────────────────────────────────────

/** When this account last hit its usage limit (ms), until the menu Claude Code opens then is answered. */
let menuDueAt: number | undefined
/** The limits (`<account>:<reset>`) whose menu was answered already: Claude Code opens it once per limit. */
const answeredMenus = new Set<string>()

/** This account's limit as the live figures report it, `<account>:<reset>`, while it's at one. */
async function liveLimitKey($: EngineInterface, p: Paths, now: number): Promise<string | undefined> {
  const resets = (await liveLimits($))
    .filter(l => l.percentUsed >= 100 && l.resetsAt)
    .map(l => Date.parse(l.resetsAt ?? ''))
    .filter(ms => ms > now)
  return resets.length ? `${p.current}:${Math.max(...resets)}` : undefined
}

/**
 * Whether this run of /rate-limit-options is the menu Claude Code opens by
 * itself at a usage limit, which the question replaces: once per limit, while
 * the question is asked and another account is logged in. Never when a plugin
 * runs it (the question's own row for Claude Code's menu).
 *
 * The limit hook usually marks it due first; when Claude Code's menu wins
 * that race, the live figures at 100% stand in for the mark.
 */
async function replacesClaudeMenu($: EngineInterface, origin: PromptOrigin): Promise<boolean> {
  if (origin.kind === 'plugin') return false
  const p = await paths($)
  const now = await $.clock.now()
  const key = await liveLimitKey($, p, now)
  const isMarked = menuDueAt !== undefined && now - menuDueAt < MENU_WINDOW_MS
  if (!isMarked && (key === undefined || answeredMenus.has(key))) return false
  menuDueAt = undefined
  if (key) answeredMenus.add(key)
  if (!(await asksAtLimit($, p))) return false
  const ids = (await accountIds($, p)).filter(id => id !== p.current)
  const logins = await Promise.all(ids.map(id => login($, p, id)))
  return logins.some(l => l.email)
}

/** The question's row for Claude Code's own menu (usage credits, upgrade, its own wait). */
async function openClaudeMenu($: EngineInterface): Promise<void> {
  await endAlert($)
  try {
    await $.command.run({ command: CLAUDE_MENU })
  } catch {
    $.ui.toast(`Couldn't open Claude Code's menu: run /${CLAUDE_MENU}`, { timeoutMs: 8000 })
  }
}

/** Reads fresh usage for the open picker, keeping any message it shows. */
async function refreshPicker($: EngineInterface): Promise<void> {
  let problems: Problems = {}
  try {
    problems = await refreshUsage($)
  } finally {
    const fresh = await buildView($, problems)
    await update($, view, v => ({ ...fresh, ...(v.message ? { message: v.message } : {}) }))
  }
}

async function press($: EngineInterface, id: Acct): Promise<void> {
  const choice = await choose($, id)
  if (choice.isRestarting || (await paths($)).current === id) {
    await $.ui.close({ id: PANE })
    $.ui.toast(choice.text, { timeoutMs: 6000 })
    return
  }
  await update($, view, v => ({ ...v, message: choice.text }))
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const ids = await accountIds($, await paths($))
    await $.command.register({
      name: COMMAND,
      description: 'See your Claude accounts and their usage, and move this conversation to another',
      argumentHint: `[${ids.join('|')}|other]`,
    })
    void (async () => {
      await refreshStatus($)
      await refreshUsage($)
      await refreshStatus($)
    })().catch(() => undefined)
    void (async () => {
      const a = await read($, alert)
      if (!a) return
      if (a.from !== (await paths($)).current) await endAlert($)
      else if (a.waitUntil) await armWait($, a.waitUntil)
    })().catch(() => undefined)
    // Not under `claude -p`: usage.zsh's own renewal runs one, as do scripts.
    if (e.isInteractive) $.clock.every(POLL_MS, () => void poll($).catch(() => undefined))
    return next(e)
  })

  // During a turn: each response carries the account's global figures, and the
  // engine raises this when a window moves a whole point.
  on('session.measure', async ($, e, next) => {
    if (e.changed.includes('rateLimits') && e.rateLimits.length) {
      void (async () => {
        await saveReading($, await paths($), e.rateLimits)
        await refreshStatus($)
      })().catch(() => undefined)
    }
    return next(e)
  })

  on('command.run', { command: COMMAND }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
    if (arg) {
      const target = await parseTarget($, arg)
      if (!target) {
        const ids = await accountIds($, await paths($))
        return { text: `Usage: /account (pick) · /account ${ids.join(' | ')} · /account other`, isTextDisplayOnly: true }
      }
      return { text: (await choose($, target)).text, isTextDisplayOnly: true }
    }

    if (await $.session.surface()) {
      const v = await buildView($, {}, true)
      await update($, view, () => v)
      const { isPlaced } = await $.ui.open({ id: PANE, title: 'Claude accounts', focus: true, closeOnEscape: true })
      if (isPlaced) {
        void refreshPicker($).catch(() => undefined)
        return { isTextDisplayOnly: true }
      }
    }
    return { text: describe(await buildView($, await refreshUsage($))), isTextDisplayOnly: true }
  }).catch(() => ({
    text: "Couldn't read the accounts. From the terminal: `account` to see them, `claude-<letter>` to open one.",
    isTextDisplayOnly: true as const,
  }))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const v = await read($, view)
    if (!v.accounts.length) return <Text dimColor>Reading accounts…</Text>

    return (
      <Box flexDirection="column" paddingX={1}>
        {v.accounts.map(a => (
          <Box key={`acct-${a.id}`} flexDirection="column" marginBottom={1}>
            <Button key={`use-${a.id}`} plain hotkey={a.id} {...(a.isCurrent ? {} : { autoFocus: true as const })} onPress={() => void press($, a.id)}>
              {`Account ${upper(a.id)}  `}
              <Text bold>{a.email ?? 'not logged in'}</Text>
              <Text dimColor>{a.plan ? `  ${a.plan}` : ''}</Text>
            </Button>
            <Box paddingLeft={3} gap={2}>
              {a.isCurrent && <Text color="success">● this session</Text>}
              {a.isDefault && <Text color="suggestion">★ default</Text>}
              {a.limitedUntil > 0 && <Text color="warning">⚠ at its limit until {clock(a.limitedUntil, v)}</Text>}
            </Box>
            <Box paddingLeft={3}>
              {isHigh(a, v.now) ? <Text color="warning">{usageText(a, v)}</Text> : <Text dimColor>{usageText(a, v)}</Text>}
            </Box>
          </Box>
        ))}
        {v.message ? (
          <Text color="warning">{v.message}</Text>
        ) : (
          <Text dimColor>
            {v.isRefreshing ? 'Checking usage… · ' : ''}
            {v.isUnderLauncher
              ? "Press an account's letter: the conversation continues there. Esc to close."
              : "Press a letter to make it the default. This session wasn't opened with `claude` from the terminal: switching means reopening it. Esc to close."}
          </Text>
        )}
      </Box>
    )
  })

  // The question at a usage limit, above the prompt: a digit in the empty prompt answers it.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const a = await read($, alert)
    if (!a || e.props.hasSurvey || e.props.isWorking) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const v = await read($, view)
    // Room for the three fixed rows within the digits 1–9.
    const others = v.accounts.filter(x => x.id !== a.from && x.email).slice(0, 6)
    const T = upper(a.from)
    let n = 0
    return (
      <Box flexDirection="column">
        {a.waitUntil ? (
          <Text color="warning">{`⏳ Account ${T} is at its usage limit: this conversation carries on by itself at ${clock(a.waitUntil, v)}`}</Text>
        ) : (
          <Text color="warning">{`⚠ Account ${T} hit its usage limit (resets ${clock(a.until, v)}). What now?`}</Text>
        )}
        {others.map(x => (
          <Button key={`go-${x.id}`} plain hotkey={String(++n)} onPress={() => void continueOn($, x.id)}>
            {`Continue on account ${upper(x.id)}  `}
            <Text dimColor>{`${x.email ?? ''} · ${brief(x, v)}`}</Text>
          </Button>
        ))}
        {a.waitUntil ? (
          <Button key="stop-wait" plain hotkey={String(++n)} onPress={() => void endAlert($)}>
            Stop waiting
          </Button>
        ) : (
          <Button key="wait" plain hotkey={String(++n)} onPress={() => void startWait($)}>
            {`Wait here: carry on by itself at ${clock(a.until + WAIT_MARGIN_MS, v)}`}
          </Button>
        )}
        {!a.waitUntil && (
          <Button key="claude-menu" plain hotkey={String(++n)} onPress={() => void openClaudeMenu($)}>
            {"Claude Code's own options  "}
            <Text dimColor>usage credits, upgrade…</Text>
          </Button>
        )}
        {!a.waitUntil && (
          <Button key="stay" plain hotkey={String(++n)} onPress={() => void endAlert($)}>
            Do nothing for now
          </Button>
        )}
        <Text dimColor>Type its number in the empty prompt · /account for every account's details</Text>
      </Box>
    )
  })

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    void afterTurn($, e.reason).catch(() => undefined)
    // An answer on this account: its limit has lifted, the question is over.
    if (e.reason === 'answer' && !e.agentId) void endAlert($).catch(() => undefined)
    return done
  })

  // Claude Code's menu at a usage limit: the first run after the limit is
  // answered by the question above the prompt; a run typed later, or the
  // question's own row, opens the menu itself.
  on('command.run', { command: CLAUDE_MENU }, async ($, e, next) => {
    if (!(await replacesClaudeMenu($, e.origin))) return next(e)
    const p = await paths($)
    const a = await read($, alert)
    if (!a || a.from !== p.current) void raiseAlertOnce($).catch(() => undefined)
    return {
      text: `Account ${upper(p.current)} hit its usage limit: choose below (another account, wait, or Claude Code's own options).`,
      isTextDisplayOnly: true,
    }
  }).catch(($, e, next) => next(e))

  on('classic.StopFailure', async ($, e, next) => {
    if (e.error !== 'rate_limit') return next(e)
    menuDueAt = await $.clock.now()
    await markLimited($).catch(() => undefined)
    // Beneath: hook.zsh guesses the reset when the 429 named none (and closes, with CC_AT_LIMIT=switch).
    const done = await next(e)
    void raiseAlertOnce($).catch(() => undefined)
    return done
  }).catch(($, e, next) => next(e))
}
