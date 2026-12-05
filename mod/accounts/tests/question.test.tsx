import { expect, mock, test } from 'claude-code/testing'
import type { CommandRunInput, On, SessionRateLimit } from 'claude-code'

import type { Snapshot } from '../types'

const NOW = Date.parse('2026-11-26T05:00:00Z')
const RESET = '2026-11-26T14:00:00.000Z'
const MENU = 'rate-limit-options'
const STATE = '/h/.config/claude-multi/state'

const command = (name: string, args = '', kind: 'composer' | 'plugin' = 'composer'): CommandRunInput => ({
  command: name,
  args,
  origin: kind === 'plugin' ? { kind: 'plugin', name: 'accounts' } : { kind: 'composer' },
  presentation: { isFullscreen: false, columns: 120 },
})
const run = (kind: 'composer' | 'plugin' = 'composer') => command(MENU, '', kind)

const BAND = {
  plugin: 'accounts',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 20, bodyColumns: 100, scroll: { offset: 0, bodyRows: 20 }, view: {} },
} as const

const READING_B: Snapshot = {
  at: new Date(NOW).toISOString(),
  limits: [
    { kind: 'five_hour', percentUsed: 12, resetsAt: '2026-11-26T08:00:00.000Z' },
    { kind: 'seven_day', percentUsed: 30, resetsAt: '2026-11-30T08:00:00.000Z' },
  ],
}

/** What the person does in Claude Code's question dialog: pick the option that starts so, type text, or Esc (null). */
type Reply = { pick: string } | { type: string } | null
type Asked = { header: string; question: string; options: string[] }

type WorldOptions = { atLimit?: boolean; bLoggedIn?: boolean; mode?: string; resetsAt?: string }

/**
 * A session on account A, opened by the launcher, with account B beside it:
 * files in memory; Claude Code's own menu, the question dialog, the transcript's
 * lines and the processes run recorded. `w.replies` answers the dialog, one per
 * question, Esc when none is left; `w.hold` keeps the next question open.
 */
function world(on: On, { atLimit = true, bLoggedIn = true, mode, resetsAt = RESET }: WorldOptions = {}) {
  const files: Record<string, string> = {
    '/h/.claude.json': JSON.stringify({ oauthAccount: { emailAddress: 'one@example.com' } }),
    [`${STATE}/usage-b.json`]: JSON.stringify(READING_B),
    ...(bLoggedIn ? { '/h/.claude-b/.claude.json': JSON.stringify({ oauthAccount: { emailAddress: 'two@example.com' } }) } : {}),
  }
  const claudeMenus: CommandRunInput[] = []
  const asked: Asked[] = []
  const replies: Reply[] = []
  const logs: string[] = []
  const runs: string[][] = []
  let hold: Promise<void> | undefined
  const rateLimits: SessionRateLimit[] = atLimit ? [{ kind: 'five_hour', percentUsed: 100, resetsAt }] : []
  const clock = mock.clock(on, { now: NOW })
  mock.env(on, { HOME: '/h', CC_MULTI_TOKEN: 'ccm-123-456', ...(mode ? { CC_AT_LIMIT: mode } : {}) })
  on('fs.list', (_, e) => {
    if (e.path !== '/h') throw new Error(`ENOENT: ${e.path}`)
    const entry = (name: string) => ({ name, kind: 'dir' as const, size: 0, mtimeMs: 0, isLink: false })
    return { value: [entry('.claude'), entry('.claude-b')] }
  })
  on('fs.read', (_, e) => {
    const text = files[e.path]
    if (text === undefined) throw new Error(`ENOENT: ${e.path}`)
    return { value: text }
  })
  on('fs.write', (_, e) => {
    files[e.path] = e.text
    return { value: undefined }
  })
  on('session.usage', () => ({ value: { startedAt: NOW - 3600_000, context: { window: 200_000 }, rateLimits } }))
  on('session.surface', () => ({ value: 'terminal' as const }))
  on('session.id', () => ({ value: 'sid-1' }))
  on('ui.notify', () => ({ value: { isSent: true as const, channel: 'iterm2' as const } }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.log', (_, e) => {
    logs.push(e.text)
    return { value: undefined }
  })
  on('process.hookEnv', () => ({ value: { CLAUDE_PID: '4242' } }))
  on('process.run', (_, e) => {
    runs.push(e.argv.map(String))
    return {
      value: { exitCode: 0, stdout: String(e.argv[0]).endsWith('date') ? '+0900\n' : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false, stream: 'stdout' as const },
    }
  })
  on('classic.StopFailure', () => ({}))
  on('command.run', { command: MENU }, (_, e) => {
    claudeMenus.push(e)
    return {}
  })
  on('tool.call', { tool: 'AskUserQuestion' }, async (_, e) => {
    const [q] = e.questions
    if (!q) return { deny: 'no question' }
    const options = q.options.map(o => o.label)
    asked.push({ header: q.header, question: q.question, options })
    await hold
    const reply = replies.shift()
    if (!reply) return { deny: 'dismissed' }
    const answer = 'type' in reply ? reply.type : options.find(o => o.startsWith(reply.pick))
    if (answer === undefined) throw new Error(`no option starts with "${'pick' in reply ? reply.pick : ''}": ${options.join(' | ')}`)
    return { result: { questions: e.questions, answers: { [q.question]: answer } } }
  })
  const keepOpen = () => {
    let close = () => {}
    hold = new Promise<void>(resolve => {
      close = resolve
    })
    return () => {
      hold = undefined
      close()
    }
  }
  return { files, claudeMenus, asked, replies, logs, runs, clock, keepOpen }
}

const hasKill = (runs: string[][]) => runs.some(r => r[0] === '/bin/kill' && r.includes('4242'))

test("at a usage limit the question opens in Claude Code's dialog instead of its menu, and a later /rate-limit-options is Claude Code's", async ($, on) => {
  const w = world(on)
  await $.classic.StopFailure({ error: 'rate_limit' })
  const first = await $.command.run(run())
  await w.clock.settle()

  expect(w.claudeMenus).toHaveLength(0)
  expect(first.text).toContain('Account A hit its usage limit')
  expect(w.asked).toHaveLength(1)
  expect(w.asked[0]?.header).toBe('Usage limit')
  expect(w.asked[0]?.question).toBe('Account A hit its usage limit (resets 23:00). How should this conversation go on?')
  expect(w.asked[0]?.options).toEqual([
    'Continue on account B · 5h 12% · week 30%',
    'Wait here: carry on by itself at 23:01',
    "Claude Code's own options: usage credits, upgrade…",
  ])

  await $.command.run(run())
  expect(w.claudeMenus).toHaveLength(1)
})

test('choosing another account moves the conversation there, telling the launcher to carry on', async ($, on) => {
  const w = world(on)
  w.replies.push({ pick: 'Continue on account B' })
  await $.classic.StopFailure({ error: 'rate_limit' })
  await w.clock.settle()

  expect(w.files[`${STATE}/ccm-123-456.switch`]).toBe('b continue')
  expect(w.files[`${STATE}/ccm-123-456.sid`]).toBe('sid-1')
  expect(w.logs.at(-1)).toContain('Switching to account B (two@example.com)')
  await w.clock.advance(1000)
  expect(hasKill(w.runs)).toBe(true)
})

test('Esc leaves one line above the prompt, with no buttons, saying /account asks again', async ($, on) => {
  const w = world(on)
  await $.classic.StopFailure({ error: 'rate_limit' })
  await w.clock.settle()

  for (const surface of ['terminal', 'desktop'] as const) {
    const band = await $.ui.mount({ ...BAND, surface })
    expect((await band.find({ type: 'Text', text: /\/account/ }))?.text).toBe(
      '⚠ Account A at its limit until 23:00 · /account to switch',
    )
    expect(await band.find({ type: 'Button' })).toBeUndefined()
    await band.unmount()
  }
  expect(w.files[`${STATE}/ccm-123-456.switch`]).toBeUndefined()
})

test('while the question is open the line above the prompt stays away', async ($, on) => {
  const w = world(on)
  const close = w.keepOpen()
  await $.classic.StopFailure({ error: 'rate_limit' })
  await w.clock.settle()

  expect(w.asked).toHaveLength(1)
  const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await band.find({ type: 'Text', text: /usage limit/ })).toBeUndefined()
  await band.unmount()
  close()
})

test('/account at the limit asks the question again; waiting shows when it carries on', async ($, on) => {
  const w = world(on)
  await $.classic.StopFailure({ error: 'rate_limit' })
  await w.clock.settle()

  w.replies.push({ pick: 'Wait here' })
  await $.command.run(command('account'))
  await w.clock.settle()

  expect(w.asked).toHaveLength(2)
  expect(w.asked[1]?.header).toBe('Usage limit')
  const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await band.find({ type: 'Text', text: /Waiting on/ }))?.text).toBe(
    '⏳ Waiting on account A · resumes 23:01 · /account to switch',
  )
  await band.unmount()

  await $.command.run(command('account'))
  await w.clock.settle()
  expect(w.asked[2]?.options.slice(-2)).toEqual(['Keep waiting: carry on by itself at 23:01', 'Stop waiting'])
})

test("the question's option opens Claude Code's own menu and takes the question away", async ($, on) => {
  const w = world(on)
  w.replies.push({ pick: "Claude Code's own options" })
  await $.classic.StopFailure({ error: 'rate_limit' })
  await $.command.run(run())
  await w.clock.settle()

  expect(w.claudeMenus).toHaveLength(1)
  expect(w.claudeMenus[0]?.origin.kind).toBe('plugin')
  const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await band.find({ type: 'Text', text: /usage limit/ })).toBeUndefined()
  await band.unmount()
})

test('an account at its limit is not offered, and the question says no other has room', async ($, on) => {
  const w = world(on)
  w.files[`${STATE}/limit-b`] = String(NOW / 1000 + 7200)
  await $.classic.StopFailure({ error: 'rate_limit' })
  await w.clock.settle()

  expect(w.asked[0]?.question).toBe('Account A hit its usage limit (resets 23:00). No other account has room right now. How should this conversation go on?')
  expect(w.asked[0]?.options).toEqual(['Wait here: carry on by itself at 23:01', "Claude Code's own options: usage credits, upgrade…"])
})

test('/account lists every account and asks which one this conversation moves to', async ($, on) => {
  const w = world(on, { atLimit: false })
  w.replies.push({ pick: 'Account B' })
  const { text } = await $.command.run(command('account'))
  await w.clock.settle()

  expect(text).toContain('Claude accounts')
  expect(text).toContain('two@example.com')
  expect(w.asked[0]?.header).toBe('Account')
  expect(w.asked[0]?.question).toBe('This conversation is on account A (usage not read yet). Move it to which account?')
  // With one other account, a way to stay keeps the dialog from padding it with Yes/No.
  expect(w.asked[0]?.options).toEqual(['Account B · two@example.com · 5h 12% · week 30%', 'Stay on account A'])
  expect(w.files[`${STATE}/ccm-123-456.switch`]).toBe('b')
})

test("a letter typed under the dialog's Other is the account it names", async ($, on) => {
  const w = world(on, { atLimit: false })
  w.replies.push({ type: ' B ' })
  await $.command.run(command('account'))
  await w.clock.settle()

  expect(w.files[`${STATE}/ccm-123-456.switch`]).toBe('b')
})

test('staying, or Esc, moves nothing', async ($, on) => {
  const w = world(on, { atLimit: false })
  w.replies.push({ pick: 'Stay on account A' }, null)
  await $.command.run(command('account'))
  await $.command.run(command('account'))
  await w.clock.advance(5000)

  expect(w.asked).toHaveLength(2)
  expect(w.files[`${STATE}/ccm-123-456.switch`]).toBeUndefined()
  expect(hasKill(w.runs)).toBe(false)
})

test('when Claude Code opens its menu before the limit hook ran, the live figures at 100% stand in', async ($, on) => {
  const w = world(on)
  await $.command.run(run())
  expect(w.claudeMenus).toHaveLength(0)
  await w.clock.settle()
  await $.command.run(run())
  expect(w.claudeMenus).toHaveLength(1)
})

test("/rate-limit-options away from any limit is Claude Code's", async ($, on) => {
  const w = world(on, { atLimit: false })
  await $.command.run(run())
  expect(w.claudeMenus).toHaveLength(1)
})

test("with no other account logged in, Claude Code's menu shows as before", async ($, on) => {
  const w = world(on, { bLoggedIn: false })
  await $.classic.StopFailure({ error: 'rate_limit' })
  await $.command.run(run())
  expect(w.claudeMenus).toHaveLength(1)
})

test("CC_AT_LIMIT=stop leaves Claude Code's menu alone, and asks nothing", async ($, on) => {
  const w = world(on, { mode: 'stop' })
  await $.classic.StopFailure({ error: 'rate_limit' })
  await $.command.run(run())
  await w.clock.settle()
  expect(w.claudeMenus).toHaveLength(1)
  expect(w.asked).toHaveLength(0)
})

test('the mark of a limit lapses: a /rate-limit-options typed minutes later opens the menu', async ($, on) => {
  const w = world(on, { atLimit: false })
  await $.classic.StopFailure({ error: 'rate_limit' })
  await w.clock.advance(5 * 60_000)
  await $.command.run(run())
  expect(w.claudeMenus).toHaveLength(1)
})

test('a reset days away is not offered as a wait', async ($, on) => {
  const w = world(on, { resetsAt: '2026-11-29T14:00:00.000Z' })
  await $.classic.StopFailure({ error: 'rate_limit' })
  await w.clock.settle()

  expect(w.asked[0]?.options).toEqual(['Continue on account B · 5h 12% · week 30%', "Claude Code's own options: usage credits, upgrade…"])
})

test('/account after the limit has reset asks the account question, not the stale limit one', async ($, on) => {
  const w = world(on)
  await $.classic.StopFailure({ error: 'rate_limit' })
  await w.clock.settle()
  await w.clock.advance(10 * 3600_000)

  await $.command.run(command('account'))
  await w.clock.settle()
  expect(w.asked[1]?.header).toBe('Account')
})
