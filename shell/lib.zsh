# claude-multi · which accounts there are, and where each one lives
# Account A is Claude Code's default folder, ~/.claude. Every other account X lives
# in ~/.claude-x (one letter, b to z): creating that folder adds the account, which
# is what `account add x` does. Sourced by claude-multi.zsh and the scripts beside it.

# The accounts, in order: a, then each ~/.claude-<letter> folder.
cc_accounts() {
  emulate -L zsh
  local -a dirs=($HOME/.claude-[b-z](N/))
  print -r -- a ${dirs##*/.claude-}
}

cc_has() { [[ -n $1 ]] && (( ${${(z)$(cc_accounts)}[(Ie)$1]} )) }

cc_dir() { [[ $1 == a ]] && print -r -- $HOME/.claude || print -r -- $HOME/.claude-$1 }

# Claude Code's global config for the account: for A it sits in $HOME, not in ~/.claude.
cc_config() { [[ $1 == a ]] && print -r -- $HOME/.claude.json || print -r -- $HOME/.claude-$1/.claude.json }

# The account a CLAUDE_CONFIG_DIR belongs to (unset or any other folder = a).
cc_id_of() {
  emulate -L zsh
  local d=${1%/}
  [[ $d == $HOME/.claude-[b-z] ]] && print -r -- ${d##*/.claude-} || print a
}

# Where the account's login sits in the macOS keychain: the default folder as
# "Claude Code-credentials", any other with its path's hash appended.
cc_keychain() {
  [[ $1 == a ]] && { print -r -- 'Claude Code-credentials'; return }
  print -r -- "Claude Code-credentials-$(print -rn -- $(cc_dir $1) | shasum -a 256 | cut -c1-8)"
}
