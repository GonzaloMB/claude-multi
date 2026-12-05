/** An account's letter: `a` (~/.claude), or `x` for ~/.claude-x. */
export type Acct = string

/** One rate-limit window, as usage.zsh and `$.session.usage()` report it. */
export type Limit = { kind: string; percentUsed: number; resetsAt?: string }

/** What `usage-<acct>.json` in the state folder holds: the last reading. */
export type Snapshot = { at: string; limits: Limit[] }

export type Account = {
  id: Acct
  email?: string
  plan?: string
  /** The last reading of this account's global usage (every session and device). */
  limits: Limit[]
  /** When `limits` was read (ms). */
  limitsAt?: number
  /** Why the latest attempt to read the usage failed, when it did. */
  usageProblem?: string
  /** Until when the account is known to be at its limit (ms); 0 = it isn't. */
  limitedUntil: number
  isCurrent: boolean
  isDefault: boolean
}

/** Every account as the questions and the line above the prompt draw them. */
export type View = {
  accounts: Account[]
  /** True while usage.zsh is asking the API for fresh readings. */
  isRefreshing: boolean
  tzOffsetMin: number
  now: number
}

/** This session's account hit its usage limit: the question, and the line above the prompt once it's left. */
export type Alert = {
  /** The account that hit its limit. */
  from: Acct
  /** When its limit is expected to lift (ms). */
  until: number
  /** Set once "wait" was chosen: when the conversation carries on by itself (ms). */
  waitUntil?: number
  /** True while the question is open in Claude Code's dialog. */
  isAsking?: boolean
}

declare module 'claude-code' {
  interface PluginState {
    'accounts': { view: Shaped<View>; alert: Shaped<Alert | null> }
  }
}
