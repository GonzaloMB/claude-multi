import { expect, mock, test } from 'claude-code/testing'
import type { CommandRunInput, On, SessionRateLimit } from 'claude-code'

const NOW = Date.parse('2026-11-26T05:00:00Z')
const RESET = '2026-11-26T14:00:00.000Z'
const MENU = 'rate-limit-options'

const run = (kind: 'composer' | 'plugin' = 'composer'): CommandRunInput => ({
  command: MENU,
  args: '',
  origin: kind === 'plugin' ? { kind: 'plugin', name: 'accounts' } : { kind: 'composer' },
  presentation: { isFullscreen: false, columns: 120 },
})

const BAND = {
  plugin: 'accounts',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 20, bodyColumns: 100, scroll: { offset: 0, bodyRows: 20 }, view: {} },
} as const

type WorldOptions = { atLimit?: boolean; bLoggedIn?: boolean; mode?: string }

/**
 * A session on account A, opened by the launcher, with account B beside it:
 * files in memory; Claude Code's own menu recorded where it would open.
 */
function world(on: On, { atLimit = true, bLoggedIn = true, mode }: WorldOptions = {}) {
  const files: Record<string, string> = {
    '/h/.claude.json': JSON.stringify({ oauthAccount: { emailAddress: 'one@example.com' } }),
    ...(bLoggedIn ? { '/h/.claude-b/.claude.json': JSON.stringify({ oauthAccount: { emailAddress: 'two@example.com' } }) } : {}),
  }
  const claudeMenus: CommandRunInput[] = []
  const rateLimits: SessionRateLimit[] = atLimit ? [{ kind: 'five_hour', percentUsed: 100, resetsAt: RESET }] : []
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
  on('process.run', (_, e) => ({
    value: { exitCode: 0, stdout: String(e.argv[0]).endsWith('date') ? '+0900\n' : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false, stream: 'stdout' as const },
  }))
  on('classic.StopFailure', () => ({}))
  on('command.run', { command: MENU }, (_, e) => {
    claudeMenus.push(e)
    return {}
  })
  return { files, claudeMenus, clock }
}

test("at a usage limit, the menu Claude Code opens by itself is the question, and a later /rate-limit-options is Claude Code's", async ($, on) => {
  const w = world(on)
  await $.classic.StopFailure({ error: 'rate_limit' })
  await w.clock.settle()

  const first = await $.command.run(run())
  expect(w.claudeMenus).toHaveLength(0)
  expect(first.text).toContain('Account A hit its usage limit')

  const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await band.find({ type: 'Button', key: 'go-b' }))?.text).toContain('Continue on account B')
  expect(await band.find({ type: 'Button', key: 'wait' })).toBeDefined()
  expect(await band.find({ type: 'Button', key: 'claude-menu' })).toBeDefined()
  await band.unmount()

  await $.command.run(run())
  expect(w.claudeMenus).toHaveLength(1)
})

test("the question's row opens Claude Code's own menu and takes the question away", async ($, on) => {
  const w = world(on)
  await $.classic.StopFailure({ error: 'rate_limit' })
  await $.command.run(run())
  await w.clock.settle()

  const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await band.press({ key: 'claude-menu' })
  expect(w.claudeMenus).toHaveLength(1)
  expect(w.claudeMenus[0]?.origin.kind).toBe('plugin')
  expect(await band.find({ type: 'Button', key: 'go-b' })).toBeUndefined()
  await band.unmount()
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

test("CC_AT_LIMIT=stop leaves Claude Code's menu alone", async ($, on) => {
  const w = world(on, { mode: 'stop' })
  await $.classic.StopFailure({ error: 'rate_limit' })
  await $.command.run(run())
  expect(w.claudeMenus).toHaveLength(1)
})

test('the mark of a limit lapses: a /rate-limit-options typed minutes later opens the menu', async ($, on) => {
  const w = world(on, { atLimit: false })
  await $.classic.StopFailure({ error: 'rate_limit' })
  await w.clock.advance(5 * 60_000)
  await $.command.run(run())
  expect(w.claudeMenus).toHaveLength(1)
})
