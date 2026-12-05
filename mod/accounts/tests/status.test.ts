import { expect, mock, test } from 'claude-code/testing'
import type { CommandRunInput, On } from 'claude-code'

import type { Snapshot } from '../types'

const NOW = Date.parse('2026-11-25T14:00:00Z')
const STATE = '/h/.config/claude-multi/state'
const SNAP_B = `${STATE}/usage-b.json`
const FIVE_H_RESET = '2026-11-25T18:30:00.000Z'
const WEEK_RESET = '2026-11-29T20:00:00.000Z'

const reading = (fiveHour: number, at = NOW): string =>
  JSON.stringify({
    at: new Date(at).toISOString(),
    limits: [
      { kind: 'five_hour', percentUsed: fiveHour, resetsAt: FIVE_H_RESET },
      { kind: 'seven_day', percentUsed: 99, resetsAt: WEEK_RESET },
    ],
  } satisfies Snapshot)

/** `/account <args>` as the person types it. */
const accountCommand = (args: string): CommandRunInput => ({
  command: 'account',
  args,
  origin: { kind: 'composer' },
  presentation: { isFullscreen: false, columns: 120 },
})

type WorldOptions = { onUsage?: (files: Record<string, string>) => void; configDir?: string }

/**
 * Accounts A, B and C (C's folder exists, never logged in), a session on account
 * B unless told otherwise: files in memory, the status line and usage.zsh's runs recorded.
 */
function world(on: On, { onUsage = () => undefined, configDir = '/h/.claude-b' }: WorldOptions = {}) {
  const files: Record<string, string> = {
    '/h/.claude-b/.claude.json': JSON.stringify({ oauthAccount: { emailAddress: 'two@example.com' } }),
    [SNAP_B]: reading(41),
  }
  const statuses: (string | undefined)[] = []
  const usageRuns: string[][] = []
  const clock = mock.clock(on, { now: NOW })
  mock.env(on, { HOME: '/h', CLAUDE_CONFIG_DIR: configDir })
  on('fs.list', (_, e) => {
    if (e.path !== '/h') throw new Error(`ENOENT: ${e.path}`)
    const entry = (name: string, kind: 'file' | 'dir') => ({ name, kind, size: 0, mtimeMs: 0, isLink: false })
    return { value: [entry('.claude', 'dir'), entry('.claude.json', 'file'), entry('.claude-c', 'dir'), entry('.claude-b', 'dir'), entry('.config', 'dir')] }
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
  on('ui.status', (_, e) => {
    statuses.push(e.text)
    return { value: undefined }
  })
  on('command.register', () => ({ value: { command: 'account' } }))
  on('session.id', () => ({ value: 'sid-1' }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('process.run', (_, e) => {
    if (String(e.argv[1]).endsWith('/usage.zsh')) {
      usageRuns.push(e.argv.slice(2).map(String))
      onUsage(files)
    }
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false, stream: 'stdout' as const } }
  })
  return { files, statuses, usageRuns, clock }
}

test('a window that moves during a turn reaches the status line and the saved reading', async ($, on) => {
  const w = world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await w.clock.settle()
  expect(w.statuses.at(-1)).toBe('Account B · two · 5h 41% · week 99%')

  await $.session.measure({
    context: { window: 200_000 },
    rateLimits: [
      { kind: 'five_hour', percentUsed: 42.4, resetsAt: FIVE_H_RESET },
      { kind: 'seven_day', percentUsed: 99, resetsAt: WEEK_RESET },
    ],
    changed: ['rateLimits'],
  })
  await w.clock.settle()

  expect(w.statuses.at(-1)).toBe('Account B · two · 5h 42% · week 99%')
  const saved = JSON.parse(w.files[SNAP_B] ?? '{}') as Snapshot
  expect(saved.limits[0]?.percentUsed).toBe(42.4)
})

test('at its limit the status line says until when, and that /account switches', async ($, on) => {
  const w = world(on)
  w.files[`${STATE}/limit-b`] = String(Date.parse(FIVE_H_RESET) / 1000)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await w.clock.settle()

  expect(w.statuses.at(-1)).toBe('Account B · two · 5h 41% · week 99% · at its limit until 18:30 · /account to switch')
})

test('between turns the status line picks up what other sessions spent, once a minute', async ($, on) => {
  let isElsewhereSpent = false
  const w = world(on, {
    onUsage: files => {
      if (isElsewhereSpent) files[SNAP_B] = reading(55, NOW + 60_000)
    },
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await w.clock.settle()
  const startRuns = w.usageRuns.length

  isElsewhereSpent = true
  await w.clock.advance(60_000)

  expect(w.usageRuns.slice(startRuns)).toEqual([['b', '50']])
  expect(w.statuses.at(-1)).toBe('Account B · two · 5h 55% · week 99%')
})

test('a non-interactive session does not poll', async ($, on) => {
  const w = world(on)
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await w.clock.settle()
  const startRuns = w.usageRuns.length

  await w.clock.advance(5 * 60_000)

  expect(w.usageRuns.length).toBe(startRuns)
})

test('a session start reads every account, a new one included', async ($, on) => {
  const w = world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await w.clock.settle()

  expect(w.usageRuns.map(([id]) => id).sort()).toEqual(['a', 'b', 'c'])
})

test('a session on account C is drawn as C', async ($, on) => {
  const w = world(on, { configDir: '/h/.claude-c/' })
  w.files[`${STATE}/usage-c.json`] = reading(7)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await w.clock.settle()

  expect(w.statuses.at(-1)).toBe('Account C · 5h 7% · week 99%')
})

test('/account other skips an account at its limit', async ($, on) => {
  const w = world(on, { configDir: '' })
  w.files['/h/.claude-c/.claude.json'] = JSON.stringify({ oauthAccount: { emailAddress: 'three@example.com' } })
  w.files[`${STATE}/limit-b`] = String(NOW / 1000 + 3600)
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await w.clock.settle()

  const { text } = await $.command.run(accountCommand('other'))

  expect(w.files[`${STATE}/active`]).toBe('c')
  expect(text).toContain('Account C (three@example.com) is now the default')
})

test('/account other skips an account that has not logged in yet', async ($, on) => {
  const w = world(on)
  w.files['/h/.claude.json'] = JSON.stringify({ oauthAccount: { emailAddress: 'one@example.com' } })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await w.clock.settle()

  await $.command.run(accountCommand('other'))

  expect(w.files[`${STATE}/active`]).toBe('a')
})

test('/account with an unknown letter lists the accounts there are', async ($, on) => {
  const w = world(on)
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await w.clock.settle()

  const { text } = await $.command.run(accountCommand('z'))

  expect(text).toBe('Usage: /account (pick) · /account a | b | c · /account other')
})
