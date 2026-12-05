# claude-multi

**When Claude Pro isn't enough, but Max is more than you need.**

Run two (or more) Claude Code accounts as if they were one. When one account hits its usage limit, your conversation carries on in the next one: same session, same context, one keypress.

```sh
curl -fsSL https://raw.githubusercontent.com/GonzaloMB/claude-multi/main/install.sh | zsh
```

---

## The gap between Pro and Max

You're deep in a refactor and Claude Code stops: *"You've hit your 5-hour limit · resets 11pm."*

At the time of writing, Pro costs $20 a month and the next plan up, Max, costs $100 for five times the usage. Nothing sits in between. A second Pro account does: **$40 a month for twice the usage**, the step that isn't on the pricing page.

The catch has always been the juggling: logging out and back in, losing your conversation, re-explaining the task, and guessing which account still has room. claude-multi removes all of it.

> With two Pro accounts I code around 8 hours a day without hitting a wall. When one runs out, I press `1` and keep going.
> — the author

## What you get

- **One `claude` command.** It opens the account with room left. If your default account is at its limit, it opens the next one.
- **No dead end at the limit.** Instead of Claude Code's upgrade menu, you get a question, in Claude Code's own dialog in place of the prompt:
  ```
  Account A hit its usage limit (resets 23:00). How should this conversation go on?
  ❯ 1. Continue on account B · 5h 12% · week 30%
    2. Wait here: carry on by itself at 23:01
    3. Claude Code's own options: usage credits, upgrade…
  ```
  Press Enter (or `1`) and the same conversation reopens on account B, and Claude carries on where it stopped. Esc leaves it for now: a line above the prompt and the status line say `/account` brings the question back.
- **One setup shared by every account.** Sessions, history, memory, `CLAUDE.md`, settings, skills, agents, commands and plugins are shared, so `--resume` works across accounts. Logins stay separate.
- **Real usage for every account.** You see each account's live 5-hour and weekly figures, the same numbers `/usage` shows, counted across all your devices:
  - in the status line: `Account A · one · 5h 33% · week 80%`
  - in `/account` inside Claude: every account and its usage, then a question that moves the conversation to the one you pick
  - in `claude --account --status` in your terminal
- **Wait instead of switching.** Choose *wait* and the session continues by itself the minute the limit resets.

## Install

You need macOS, zsh (the default shell), [Claude Code](https://claude.com/claude-code), `jq` (`brew install jq`) and `git`.

**One line:**

```sh
curl -fsSL https://raw.githubusercontent.com/GonzaloMB/claude-multi/main/install.sh | zsh
```

**Or from a clone**, if you'd rather read the script first:

```sh
git clone https://github.com/GonzaloMB/claude-multi.git
cd claude-multi && ./install.sh
```

The installer:

1. copies claude-multi to `~/.config/claude-multi`
2. adds one `source` line to `~/.zshrc`
3. adds its hook to `~/.claude/settings.json`, keeping everything else in that file
4. installs the `/account` mod (a Claude Code plugin)

It backs up every file it touches to `~/.config/claude-multi/backups/`. Run it again any time to update.

**Then add your second account:**

```sh
source ~/.zshrc      # or open a new terminal
account add b        # creates ~/.claude-b, sharing everything with your main account
claude-b             # opens Claude on it: log in with your second account
```

Your main account is `a` (`~/.claude`, as always). Add `c`, `d`… the same way.

## Everyday use

| In the terminal | |
|---|---|
| `claude` | open Claude on the account with room (your default first) |
| `claude --account b` · `claude-b` | open Claude on account B |
| `claude --account --status` · `account` | every account: email, plan, live usage, limits |
| `account b` | make B the default for new sessions |
| `account add c` | add another account |

| Inside Claude | |
|---|---|
| `/account` | every account and its usage, then a question: pick one to move this conversation there |
| `/account b` | move this conversation to account B (it reopens there) |
| `/account other` | move it to the next account that has room |

The switch reopens the conversation in a fresh process on the other account. If the context is larger than 200k tokens, it's compacted on the way.

### Goes well with gonnawork

[**gonnawork**](https://github.com/GonzaloMB/gonnawork) is a macOS workspace for coding with agents: one installer for the terminal tools, dotfiles and a [Herdr](https://herdr.dev) setup with Files, Changes, Git, Skills, Stats and Ports panels. Its **Stats** panel reads claude-multi: every account's 5-hour and weekly limits and when they reset, next to what each agent in the space is doing and what your sessions cost.

<p align="center"><img src="https://raw.githubusercontent.com/GonzaloMB/gonnawork/main/screenshots/stats-panel.jpg" alt="gonnawork's Stats panel with three claude-multi accounts" width="340"></p>

### More mods for Claude Code

Small mods that fix other everyday annoyances. Each one installs on its own, never calls the model and spends no credits.

| Mod | What it does | Install in Claude Code |
|---|---|---|
| [claude-progress](https://github.com/GonzaloMB/claude-progress) | A progress bar above the prompt while Claude works | `/plugin install progress --marketplace GonzaloMB/claude-progress` |
| [claude-thumbnails](https://github.com/GonzaloMB/claude-thumbnails) | Previews of the images you attach, before and after sending | `/plugin install thumbnails --marketplace GonzaloMB/claude-thumbnails` |
| [claude-paste](https://github.com/GonzaloMB/claude-paste) | Edit a pasted block in a roomy panel before you send it | `/plugin install paste --marketplace GonzaloMB/claude-paste` |

## Settings

Set these in `~/.zshrc` **before** the `source` line:

| Variable | Default | |
|---|---|---|
| `CC_AT_LIMIT` | `ask` | `ask`: the question above. `switch`: move to the next free account right away. `stop`: do nothing (Claude Code's own menu). |
| `CC_SWITCH_AUTOCOMPACT` | `200k` | compact when resuming on another account above this size (`''` = never) |
| `CC_SWITCH_PROMPT` | *"…continue exactly where you left off."* | what's sent after a switch at a limit (`''` = nothing) |

## How it works

- **Accounts are folders.** Account A is `~/.claude`. Any other account X is `~/.claude-x`, run with `CLAUDE_CONFIG_DIR`. A sync step symlinks everything shareable into A's folder. Login files and caches are never shared.
- **The launcher** (`claude-multi.zsh`) wraps `claude` in a loop. When the mod or the hook asks for a switch, Claude exits and the launcher resumes the same session ID on the next account.
- **Usage** comes from the endpoint Claude Code's own `/usage` reads, asked with each account's login. It's cached for a minute, so a few sessions open at once still make about one request a minute per account.
- **The mod** (`mod/accounts`) is a Claude Code plugin. It provides `/account`, the status line, and the question at the limit.

## Privacy and security

- Everything runs on your Mac. There's no server, no telemetry and no analytics.
- Each account's OAuth token is read from your macOS keychain, where Claude Code keeps it, and is sent to one place only: `api.anthropic.com`, to read that account's usage. The token goes to `curl` through stdin, so it never appears in a process list, and it's never written to disk.
- The first time, macOS may ask whether `security` can read the *Claude Code-credentials* item. Choose *Always Allow* so it stops asking.
- When a token has expired, claude-multi doesn't renew it by itself: it runs `claude -p /usage` on that account, a local command with no model call, so Claude Code renews it with its own code.

## Uninstall

```sh
~/.config/claude-multi/uninstall.sh   # or ./uninstall.sh from a clone; add --purge to delete its folder too
```

The uninstaller removes the hook, the mod and the `.zshrc` line. Your `~/.claude-x` folders and their logins stay. Delete them by hand if you want to.

## FAQ

**Is this allowed?** claude-multi only automates switching between accounts you already have. Each account must be your own paid subscription, used by you. Don't share accounts. Read Anthropic's [Consumer Terms](https://www.anthropic.com/legal/consumer-terms) and [Usage Policy](https://www.anthropic.com/legal/aup): you're responsible for how you use your accounts.

**Linux? Windows?** Not yet. claude-multi relies on the macOS keychain and zsh.

**Will it break?** It might. It reads an endpoint that Claude Code uses internally and that isn't a public API. If Anthropic changes it, the usage figures go blank until claude-multi is updated. Switching accounts still works without them.

**Does it change my main setup?** Only three things: the `source` line, one hook entry in `settings.json`, and the plugin. All three are backed up first and removed by the uninstaller.

---

claude-multi is an independent project. It isn't affiliated with, endorsed by or supported by Anthropic. Claude and Claude Code are trademarks of Anthropic.

[MIT License](LICENSE)
