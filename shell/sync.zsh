#!/bin/zsh
# claude-multi · sync
# Keeps every other account's folder (~/.claude-b, ~/.claude-c, …) linked to ~/.claude
# (account A) so all accounts share sessions, memory, settings, CLAUDE.md, skills, agents,
# commands, etc. Runs before launching claude / claude-<letter> and on every SessionStart
# (hook). Idempotent and fast: if everything is linked properly it does nothing.
emulate -L zsh
setopt null_glob extended_glob

H=${CLAUDE_MULTI_HOME:-$HOME/.config/claude-multi}
source $H/lib.zsh
A=$(cc_dir a)
[[ -d $A ]] || exit 0
mkdir -p $H/state $H/backups

# Never shared: each account's login/state, running processes and caches.
PRIVATE=(
  '.claude.json*' .credentials.json backups cache 'daemon*' jobs sessions statsig ide
  telemetry debug feedback logs downloads local '*cache*.json' remote-settings.json
  policy-limits.json 'stats*' '.last-*' '*.bak*' '*.lock' '*.log' '*.tmp' .DS_Store
)
# What gets created from another account and is "adopted" into A to share it (a conservative
# list: anything else new that account creates stays its own).
ADOPT=(
  CLAUDE.md '*.md' settings.json keybindings.json 'statusline*' '*.sh' agents commands
  output-styles hooks rules skills plugins todos plans history.jsonl projects
  file-history session-env shell-snapshots paste-cache
)

matches() { local n=$1 pat; shift; for pat in "$@"; do [[ $n == ${~pat} ]] && return 0; done; return 1 }
note()    { local m="$*"; print -u2 -P "%F{242}claude-multi: ${m//\%/%%}%f" }

# Lock so two simultaneous starts don't step on each other (freed by itself if left orphaned).
lock=$H/state/sync.lock
if ! mkdir $lock 2>/dev/null; then
  stale=($lock(N/mm+1))
  (( $#stale )) && rmdir $lock 2>/dev/null && mkdir $lock 2>/dev/null || exit 0
fi
trap 'rmdir $lock 2>/dev/null' EXIT
ts=$(date +%Y%m%d-%H%M%S)

# sync_account <letter>: links that account's folder ($D) to A.
sync_account() {
  local id=$1 X=${(U)1} D=$(cc_dir $1) p n
  link() { ln -s "$A/$1" "$D/$1" }

  # 1) X → A: something shareable that exists in X as a real file/folder (created from X,
  #    or a link Claude Code replaced when saving). It's moved to A and linked again.
  for p in $D/*(D); do
    n=${p:t}
    [[ -L $p ]] && continue
    matches $n $PRIVATE && continue
    matches $n $ADOPT || continue
    if [[ ! -e $A/$n && ! -L $A/$n ]]; then
      mv $p $A/$n && link $n && note "$n created in $X → now shared"
    elif [[ -f $p && -f $A/$n ]]; then
      if [[ $p -nt $A/$n ]]; then
        mv $A/$n $H/backups/$n.A.$ts && mv $p $A/$n
      else
        mv $p $H/backups/$n.$X.$ts
      fi
      link $n && note "$n: there were two versions, keeping the newest (copy in $H/backups)"
    elif [[ -d $p && -d $A/$n ]]; then
      cp -Rpn $p/. $A/$n/ && mv $p $H/backups/$n.$X.$ts && link $n \
        && note "$n: $X's content merged into A (copy in $H/backups)"
    else
      note "$n: file/folder conflict between A and $X, check it by hand"
    fi
  done

  # 2) A → X: link whatever shareable is missing in X and repair broken or mis-pointed links.
  for p in $A/*(D); do
    n=${p:t}
    matches $n $PRIVATE && continue
    if [[ -L $D/$n ]]; then
      [[ $(readlink $D/$n) == $A/$n ]] && continue
      rm $D/$n
    elif [[ -e $D/$n ]]; then
      continue
    fi
    link $n
  done

  # 3) Remove links from X whose target no longer exists in A.
  for p in $D/*(D@); do
    [[ -e $p ]] || rm $p
  done
}

for id in ${${(z)$(cc_accounts)}:#a}; do
  sync_account $id
done
exit 0
