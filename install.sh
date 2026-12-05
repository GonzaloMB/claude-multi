#!/bin/zsh
# claude-multi installer · macOS + zsh
#
#   One line:     curl -fsSL https://raw.githubusercontent.com/GonzaloMB/claude-multi/main/install.sh | zsh
#   From a clone: ./install.sh
#
# Installs into ~/.config/claude-multi and:
#   · sources claude-multi.zsh from ~/.zshrc
#   · adds its hook (SessionStart, and StopFailure on rate_limit) to ~/.claude/settings.json
#   · installs the /account mod (the Claude Code plugin `accounts`)
# Moves an earlier claude-dual setup over. Backs up every file it changes first.
# Run it again to update: your accounts, logins and state are kept.
#
# Everything runs inside main(), so a download cut short runs nothing.

main() {
  emulate -L zsh
  setopt err_exit pipe_fail no_unset

  local repo=${CLAUDE_MULTI_REPO:-GonzaloMB/claude-multi}
  local dest=$HOME/.config/claude-multi
  local old=$HOME/.config/claude-dual
  local ts=$(date +%Y%m%d-%H%M%S)
  local src=$SCRIPT_DIR tmp= migrated=0

  [[ $OSTYPE == darwin* ]] || die "claude-multi needs macOS: it reads each account's login from the macOS keychain."
  local c
  for c in jq curl claude; do
    (( $+commands[$c] )) || die "$c is missing: install it first (jq: brew install jq · claude: https://claude.com/claude-code)."
  done

  # The files to install: this clone, or a fresh download when run through curl.
  if [[ ! -r $src/shell/lib.zsh || ! -d $src/mod/accounts ]]; then
    (( $+commands[git] )) || die "git is needed to download claude-multi."
    tmp=$(mktemp -d)
    trap "rm -rf ${(q)tmp}" EXIT
    say "Downloading $repo…"
    git clone -q --depth 1 "https://github.com/$repo.git" $tmp/claude-multi </dev/null \
      || die "Couldn't download https://github.com/$repo"
    src=$tmp/claude-multi
  fi

  say "Installing into ${dest/#$HOME/~}"
  mkdir -p $dest/state $dest/backups $dest/mod $dest/.claude-plugin
  install -m 755 $src/shell/{claude-multi,lib,usage,sync,hook}.zsh $src/uninstall.sh $dest/
  rm -rf $dest/mod/accounts.new
  cp -R $src/mod/accounts $dest/mod/accounts.new
  rm -rf $dest/mod/accounts
  mv $dest/mod/accounts.new $dest/mod/accounts
  cp $src/.claude-plugin/marketplace.json $dest/.claude-plugin/

  # An earlier claude-dual setup: keep its default account, limits and usage readings.
  if [[ -d $old && $old != $dest ]]; then
    local f
    for f in $old/state/{active,usage-*.json,limit-*}(N); do
      [[ -e $dest/state/${f:t} ]] || cp -p $f $dest/state/
    done
    migrated=1
  fi

  # ~/.claude/settings.json: the hook in, any claude-dual hook and plugin folder out.
  # Edited through its real path, so a settings.json that is a link stays one.
  local settings=$HOME/.claude/settings.json
  mkdir -p $HOME/.claude
  [[ -e $settings ]] || print '{}' > $settings
  settings=${settings:A}
  jq empty $settings 2>/dev/null || die "$settings isn't valid JSON: fix it and run the installer again."
  cp -p $settings $dest/backups/settings.json.$ts
  # The new file starts as a copy, so it keeps settings.json's permissions (it may hold keys).
  cp -p $settings $settings.claude-multi.tmp
  jq --arg hook "$dest/hook.zsh" --arg oldhook "$old/hook.zsh" --arg oldmod "$old/mod/accounts" '
    def without_old: map(.hooks |= map(select(.command != $oldhook))) | map(select(.hooks | length > 0));
    def with_hook($matcher):
      if any(.[]; any(.hooks[]?; .command == $hook)) then .
      else . + [{hooks: [{type: "command", command: $hook, timeout: 10}]} + (if $matcher then {matcher: $matcher} else {} end)]
      end;
    .hooks.SessionStart = ((.hooks.SessionStart // []) | without_old | with_hook(null))
    | .hooks.StopFailure = ((.hooks.StopFailure // []) | without_old | with_hook("rate_limit"))
    | if (.env.CLAUDE_CODE_PLUGIN_DIRS // "") != "" then
        .env.CLAUDE_CODE_PLUGIN_DIRS |= (split(":") | map(select(. != $oldmod and . != "")) | join(":"))
      else . end
    | if .env.CLAUDE_CODE_PLUGIN_DIRS == "" then del(.env.CLAUDE_CODE_PLUGIN_DIRS) else . end
    | if .env == {} then del(.env) else . end
  ' $settings > $settings.claude-multi.tmp
  mv $settings.claude-multi.tmp $settings

  # ~/.zshrc: source claude-multi.zsh; a claude-dual line is commented out.
  local zshrc=${ZDOTDIR:-$HOME}/.zshrc
  [[ -e $zshrc ]] || : > $zshrc
  zshrc=${zshrc:A}
  cp -p $zshrc $dest/backups/zshrc.$ts
  if grep -q '^[^#]*claude-dual/claude-dual\.zsh' $zshrc; then
    sed -i '' -e '/^[^#]*claude-dual\/claude-dual\.zsh/s/^/# (replaced by claude-multi) /' $zshrc
  fi
  if ! grep -q '^[^#]*claude-multi/claude-multi\.zsh' $zshrc; then
    local file="${dest/#$HOME/\$HOME}/claude-multi.zsh"
    print -r -- "
# claude-multi: several Claude Code accounts working as one · https://github.com/$repo
[[ -r \"$file\" ]] && source \"$file\"" >> $zshrc
  fi

  # The /account mod, installed from the folder above (a local marketplace). Claude Code
  # loads its own copy of each version, so an update is the files copied in plus
  # `plugin update`, which takes the new version's copy for the next sessions.
  if command claude plugin list --json </dev/null 2>/dev/null | jq -e 'any(.[]; .id == "accounts@claude-multi")' >/dev/null; then
    if command claude plugin update accounts@claude-multi </dev/null >$dest/backups/plugin-update.$ts.log 2>&1; then
      say "The /account mod is up to date: new sessions load this version."
    else
      warn "Couldn't update the /account mod (see ${dest/#$HOME/~}/backups/plugin-update.$ts.log): run claude plugin update accounts@claude-multi"
    fi
  elif command claude plugin install accounts --marketplace $dest </dev/null >$dest/backups/plugin-install.$ts.log 2>&1; then
    say "Installed the /account mod."
  else
    # Fallback: load it from its folder, as Claude Code loads a plugin under development.
    warn "Couldn't install the mod as a plugin (see ${dest/#$HOME/~}/backups/plugin-install.$ts.log): loading it from its folder instead."
    # The new file starts as a copy, so it keeps settings.json's permissions (it may hold keys).
    cp -p $settings $settings.claude-multi.tmp
    jq --arg mod "$dest/mod/accounts" '
      .env.CLAUDE_CODE_PLUGIN_DIRS = ((.env.CLAUDE_CODE_PLUGIN_DIRS // "") | split(":") | map(select(. != "" and . != $mod)) + [$mod] | join(":"))
    ' $settings > $settings.claude-multi.tmp
    mv $settings.claude-multi.tmp $settings
  fi

  print
  ok "claude-multi is installed."
  (( migrated )) && print -r -- "  Your claude-dual setup was moved over: ~/.config/claude-dual is no longer used (you can delete it)."
  print -r -- "
  Next:
    1. Open a new terminal (or run: source ~/.zshrc)
    2. Add an account:   account add b    then   claude-b   and log in with that account
    3. See them all:     claude --account --status
  From then on just run \`claude\`: when an account hits its usage limit, Claude asks
  where to carry on, and the conversation follows you to the next account."
}

say()  { print -r -- $'\e[36m▸\e[0m' "$*" }
ok()   { print -r -- $'\e[32m✔\e[0m' "$*" }
warn() { print -u2 -r -- $'\e[33m⚠\e[0m' "$*" }
die()  { print -u2 -r -- $'\e[31m✖\e[0m' "$*"; exit 1 }

# Where this script sits: a clone holds shell/ and mod/ beside it (under curl it is the
# current folder, which holds neither, so main() downloads them).
SCRIPT_DIR=${0:A:h}
main "$@"
