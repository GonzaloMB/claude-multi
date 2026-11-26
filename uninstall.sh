#!/bin/zsh
# claude-multi uninstaller · undoes what install.sh did:
#   · the hook in ~/.claude/settings.json, the /account mod, the line in ~/.zshrc
#   · with --purge, also ~/.config/claude-multi (state and backups)
# Your accounts are left alone: each ~/.claude-<letter> folder keeps its login and still
# opens with CLAUDE_CONFIG_DIR=~/.claude-<letter> claude. Delete them by hand if you want.

main() {
  emulate -L zsh
  setopt err_exit pipe_fail no_unset

  local dest=$HOME/.config/claude-multi
  local ts=$(date +%Y%m%d-%H%M%S)
  local purge=0
  [[ ${1:-} == --purge ]] && purge=1
  (( $+commands[jq] )) || die "jq is missing: brew install jq"
  mkdir -p $dest/backups

  if (( $+commands[claude] )); then
    command claude plugin uninstall accounts@claude-multi </dev/null >/dev/null 2>&1 && say "Removed the /account mod." || true
    command claude plugin marketplace remove claude-multi </dev/null >/dev/null 2>&1 || true
  fi

  local settings=$HOME/.claude/settings.json
  if [[ -e $settings ]]; then
    settings=${settings:A}
    cp -p $settings $dest/backups/settings.json.$ts
    # The new file starts as a copy, so it keeps settings.json's permissions (it may hold keys).
    cp -p $settings $settings.claude-multi.tmp
    jq --arg hook "$dest/hook.zsh" --arg mod "$dest/mod/accounts" '
      def without_hook: map(.hooks |= map(select(.command != $hook))) | map(select(.hooks | length > 0));
      if .hooks.SessionStart then .hooks.SessionStart |= without_hook else . end
      | if .hooks.StopFailure then .hooks.StopFailure |= without_hook else . end
      | if .hooks.SessionStart == [] then del(.hooks.SessionStart) else . end
      | if .hooks.StopFailure == [] then del(.hooks.StopFailure) else . end
      | if .hooks == {} then del(.hooks) else . end
      | if (.env.CLAUDE_CODE_PLUGIN_DIRS // "") != "" then
          .env.CLAUDE_CODE_PLUGIN_DIRS |= (split(":") | map(select(. != $mod and . != "")) | join(":"))
        else . end
      | if .env.CLAUDE_CODE_PLUGIN_DIRS == "" then del(.env.CLAUDE_CODE_PLUGIN_DIRS) else . end
      | if .env == {} then del(.env) else . end
    ' $settings > $settings.claude-multi.tmp
    mv $settings.claude-multi.tmp $settings
    say "Removed the hook from ${settings/#$HOME/~}"
  fi

  local zshrc=${ZDOTDIR:-$HOME}/.zshrc
  if [[ -e $zshrc ]]; then
    zshrc=${zshrc:A}
    cp -p $zshrc $dest/backups/zshrc.$ts
    sed -i '' -e '/^# claude-multi: several Claude Code accounts/d' -e '/^[^#]*claude-multi\/claude-multi\.zsh/d' $zshrc
    say "Removed claude-multi from ${zshrc/#$HOME/~} (open a new terminal for it to take effect)"
  fi

  if (( purge )); then
    rm -rf $dest
    say "Deleted ${dest/#$HOME/~}"
  else
    say "Kept ${dest/#$HOME/~} (state and backups): run with --purge to delete it too."
  fi
  ok "claude-multi is uninstalled. Your account folders (~/.claude-<letter>) and their logins are untouched."
}

say()  { print -r -- $'\e[36m▸\e[0m' "$*" }
ok()   { print -r -- $'\e[32m✔\e[0m' "$*" }
die()  { print -u2 -r -- $'\e[31m✖\e[0m' "$*"; exit 1 }

main "$@"
