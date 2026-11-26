#!/bin/zsh
# claude-multi · Claude Code hook (SessionStart, and StopFailure with matcher rate_limit).
# It must NOT print anything: at SessionStart, whatever goes to stdout enters Claude's context.
emulate -L zsh
zmodload zsh/datetime 2>/dev/null
H=${CLAUDE_MULTI_HOME:-$HOME/.config/claude-multi}
source $H/lib.zsh

input=$(cat)
event=$(jq -r '.hook_event_name // empty' <<<"$input" 2>/dev/null)
sid=$(jq -r '.session_id // empty' <<<"$input" 2>/dev/null)
err=$(jq -r '.error // empty' <<<"$input" 2>/dev/null)

# On every start (also from an IDE or the app) the links between accounts get repaired.
[[ $event == SessionStart ]] && $H/sync.zsh >/dev/null 2>&1

# Usage limit: note until when this account is blocked (however it was launched), so that
# `claude` starts with the other one. The /account mod has already written the exact time if
# the API gave it; otherwise 5 h is assumed. A successful answer on that account clears the mark.
if [[ $event == StopFailure && $err == rate_limit ]]; then
  acct=$(cc_id_of "$CLAUDE_CONFIG_DIR")
  mkdir -p $H/state
  f=$H/state/limit-$acct u=0
  [[ -r $f ]] && u=$(<$f)
  [[ $u == <-> ]] || u=0
  (( u > EPOCHSECONDS )) || print $(( EPOCHSECONDS + 5 * 3600 )) > $f
fi

# The rest only applies to sessions opened with the launcher (claude / claude-a / claude-b),
# whose token (ccm-<pid>-<time>) names files in the state folder.
[[ $CC_MULTI_TOKEN == ccm-<->-<-> ]] || exit 0
mkdir -p $H/state
[[ -n $sid ]] && print -r -- $sid > $H/state/$CC_MULTI_TOKEN.sid

# Usage limit with CC_AT_LIMIT=switch: mark the switch and close this claude so the launcher
# carries on with the next free account. With `ask` (the default) the /account mod asks instead.
if [[ $event == StopFailure && $err == rate_limit && $CC_AT_LIMIT == switch ]]; then
  print auto > $H/state/$CC_MULTI_TOKEN.switch
  pid=$PPID
  while (( pid > 1 )); do
    comm=$(ps -o comm= -p $pid 2>/dev/null)
    [[ ${comm:t} == claude || ${comm:t} == claude.exe ]] && break
    pid=$(ps -o ppid= -p $pid 2>/dev/null | tr -d ' ')
    [[ -n $pid ]] || pid=0
  done
  (( pid > 1 )) && { ( sleep 2; kill -TERM $pid ) </dev/null >/dev/null 2>&1 &! }
fi
exit 0
