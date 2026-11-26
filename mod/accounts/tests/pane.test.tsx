import { expect, test } from 'claude-code/testing'

import type { Account, View } from '../types'

const NOW = Date.parse('2026-11-17T08:00:00Z')

const A: Account = {
  id: 'a',
  email: 'one@example.com',
  plan: 'Pro',
  limits: [{ kind: 'five_hour', percentUsed: 100, resetsAt: '2026-11-17T10:00:00Z' }],
  limitsAt: NOW,
  limitedUntil: Date.parse('2026-11-17T10:00:00Z'),
  isCurrent: true,
  isDefault: true,
}

const B: Account = {
  id: 'b',
  email: 'two@example.com',
  limits: [
    { kind: 'five_hour', percentUsed: 12, resetsAt: '2026-11-17T12:00:00Z' },
    { kind: 'seven_day', percentUsed: 40, resetsAt: '2026-11-17T07:00:00Z' },
  ],
  limitsAt: NOW - 2 * 3600_000,
  limitedUntil: 0,
  isCurrent: false,
  isDefault: false,
}

const VIEW: View = {
  accounts: [A, B],
  isUnderLauncher: true,
  isRefreshing: false,
  sessionId: 'sid-1',
  tzOffsetMin: 540,
  now: NOW,
}

const PANE = {
  plugin: 'accounts',
  component: 'Pane',
  requestId: 'accounts',
  props: {
    title: 'Claude accounts',
    isFocused: true,
    bodyColumns: 70,
    placement: 'inline',
    scroll: { offset: 0, bodyRows: 20 },
    view: {},
  },
} as const

const seed = (value: View) => () => ({ value: { value: { shape: 'view-2', value }, version: 1 } })

test('the picker shows both accounts with their global usage, on every surface', async ($, on) => {
  on('state.get', seed(VIEW))

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })

    expect(await ui.find({ type: 'Button', key: 'use-a' })).toBeDefined()
    expect(await ui.find({ type: 'Button', key: 'use-b' })).toBeDefined()
    expect((await ui.find({ type: 'Text', text: /at its limit until/ }))?.text).toContain('19:00')
    expect((await ui.find({ type: 'Text', text: /5h 100%/ }))?.text).toContain('checked just now')
    const b = (await ui.find({ type: 'Text', text: /5h 12%/ }))?.text
    expect(b).toContain('resets 21:00')
    expect(b).toContain('week 0% (reset)')
    expect(b).toContain('2 h ago')
    await ui.unmount()
  }
})

test('a third account that has not logged in yet gets its letter and says how to log in', async ($, on) => {
  const C: Account = {
    id: 'c',
    limits: [],
    usageProblem: 'logged out: run claude-c in a terminal and /login',
    limitedUntil: 0,
    isCurrent: false,
    isDefault: false,
  }
  on('state.get', seed({ ...VIEW, accounts: [A, B, C] }))
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect(await ui.find({ type: 'Button', key: 'use-c' })).toBeDefined()
  expect((await ui.find({ type: 'Text', text: 'not logged in' }))).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /logged out/ }))?.text).toBe('usage: logged out: run claude-c in a terminal and /login')
  await ui.unmount()
})

test('before the view is read the picker says so', async ($, on) => {
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect((await ui.find({ type: 'Text' }))?.text).toBe('Reading accounts…')
  await ui.unmount()
})
