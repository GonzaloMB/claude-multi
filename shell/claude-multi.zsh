# claude-multi · several Claude Code accounts that work as one, sharing sessions
# Account A = ~/.claude (the normal one) · any other account X = ~/.claude-x (b, c, …)
# Sourced from ~/.zshrc. Options: set these variables BEFORE the `source` to change them.
#
#   claude [args]        opens Claude with the default account; if it's at its limit, with the next free one
#   claude-a / -b / -c…  forces that account
#   claude --account b   the same (also --account -b, --account=b)
#   claude --account     see every account (also --account --status), as `account`
#   account              see every account: email, plan, global usage, whether it's at its limit
#   account <letter>     choose the default account for new sessions
#   account add <letter> add another account (then open it with claude-<letter> and /login)
#
# Inside Claude:
#   /account             every account and its usage, then a question: which one to move to
#   /account c           moves THIS conversation to account C (it reopens by itself)
# When the usage limit hits, a question opens in place of the prompt: continue on another account,
# wait here until the limit resets (it carries on by itself), or Claude Code's own options. See CC_AT_LIMIT.

export CLAUDE_MULTI_HOME=${CLAUDE_MULTI_HOME:-$HOME/.config/claude-multi}
source $CLAUDE_MULTI_HOME/lib.zsh

# What happens when an account hits its usage limit:
#   ask    = ask in place of the prompt: continue on another account, wait for the reset, or Claude Code's own options (default)
#   switch = close at once and carry on by itself on the next free account
#   stop   = nothing: just Claude Code's own message
export CC_AT_LIMIT=${CC_AT_LIMIT:-ask}
# When resuming on another account, compact if the context is larger than this ('' = never)
CC_SWITCH_AUTOCOMPACT=${CC_SWITCH_AUTOCOMPACT-200k}
# Message sent by itself after a switch at the limit, so the task goes on ('' = none)
CC_SWITCH_PROMPT=${CC_SWITCH_PROMPT-"The previous session was cut off by the other account's usage limit. Continue exactly where you left off."}

zmodload zsh/datetime 2>/dev/null

# Claude Code's Bash tool runs commands in a copy of this shell that keeps its functions but
# drops those starting with _ and every unexported variable: there, `claude`, `claude-<letter>`
# and `account` load this file again before running.
cc_load() { (( $+functions[_cc_launch] )) || source ${CLAUDE_MULTI_HOME:-$HOME/.config/claude-multi}/claude-multi.zsh }

typeset -g _CC_STATE=$CLAUDE_MULTI_HOME/state
# claude subcommands that don't open a conversation: they run directly, without the launcher.
typeset -ga _CC_SUBCMDS=(agents attach auth auto-mode doctor gateway import install logs mcp
  plugin plugins purge respawn rm setup-token stop kill ultrareview update upgrade)

# The account's email with each % doubled, as print -P needs it.
_cc_email()   { local e; e=$(jq -r '.oauthAccount.emailAddress // "not logged in"' "$(cc_config $1)" 2>/dev/null) || e='not logged in'; print -r -- ${e//\%/%%} }
_cc_plan()    { jq -r '.oauthAccount.organizationType // "" | {claude_pro:"Pro",claude_max:"Max",claude_team:"Team",claude_enterprise:"Enterprise"}[.] // ""' "$(cc_config $1)" 2>/dev/null }
_cc_default() { local a; [[ -r $_CC_STATE/active ]] && a=$(<$_CC_STATE/active); cc_has $a && print $a || print a }
_cc_until()   { local u=0; [[ -r $_CC_STATE/limit-$1 ]] && u=$(<$_CC_STATE/limit-$1); [[ $u == <-> ]] || u=0; print $u }
_cc_limited() { (( $(_cc_until $1) > EPOCHSECONDS )) }
_cc_logged_in() { jq -e '.oauthAccount.emailAddress' "$(cc_config $1)" >/dev/null 2>&1 }
# Local time of an epoch: "19:30", or "Mon 19:30" if it isn't today.
_cc_when() {
  if [[ $(strftime %F $1) == $(strftime %F $EPOCHSECONDS) ]]; then strftime %H:%M $1
  else LC_TIME=C strftime '%a %H:%M' $1; fi
}

# _cc_next_free <from> [skip…] → the first account after <from>, in order and round again,
# that is logged in, isn't at its limit and isn't skipped. Fails when there's none.
_cc_next_free() {
  local from=$1 id; shift
  local -a ids=($(cc_accounts)) skip=("$@")
  local i=${ids[(ie)$from]}
  for id in ${ids[i+1,-1]} ${ids[1,i-1]}; do
    (( ${skip[(Ie)$id]} )) && continue
    _cc_limited $id || ! _cc_logged_in $id || { print $id; return 0 }
  done
  return 1
}

# The account to start with: CC_ACCOUNT or the default; if that one is at its limit, the next free one.
_cc_pick() {
  local want=${CC_ACCOUNT:-$(_cc_default)} alt
  if _cc_limited $want && alt=$(_cc_next_free $want); then
    [[ $1 == quiet ]] || print -u2 -P "%F{yellow}⚠ Account ${(U)want} is at its limit until $(_cc_when $(_cc_until $want)) → using ${(U)alt}%f"
    want=$alt
  fi
  print $want
}

_cc_exec() {
  local acct=$1; shift
  if [[ $acct == a ]]; then
    ( unset CLAUDE_CONFIG_DIR; command claude "$@" )
  else
    CLAUDE_CONFIG_DIR=$(cc_dir $acct) command claude "$@"
  fi
}

# Run directly? No terminal (pipes, scripts), -p/--version/--help, or a subcommand.
_cc_is_direct() {
  [[ -t 0 && -t 1 ]] || return 0
  (( ${@[(Ie)-p]} || ${@[(Ie)--print]} || ${@[(Ie)-v]} || ${@[(Ie)--version]} || ${@[(Ie)-h]} || ${@[(Ie)--help]} )) && return 0
  [[ -n $1 && $1 != -* ]] && (( ${_CC_SUBCMDS[(Ie)$1]} )) && return 0
  return 1
}

# _cc_launch <account|''> [claude args]   ('' = pick by itself)
# Opens Claude and, while <token>.switch exists when it exits, reopens the SAME conversation on another account:
#  · /account <letter> inside Claude writes the target account in that file; "<letter> continue"
#    when it was chosen at a usage limit, so CC_SWITCH_PROMPT is sent there.
#  · hook.zsh writes "auto" when the usage limit hits and CC_AT_LIMIT=switch → the next free account.
#  · If you leave yourself (/exit, ctrl+c), it ends.
_cc_launch() {
  # print -P lines below hold emails and file contents: with prompt_subst (set by many
  # prompt themes) print -P would also run any $(…) in them.
  setopt local_options no_prompt_subst
  local forced=$1; shift
  $CLAUDE_MULTI_HOME/sync.zsh
  if _cc_is_direct "$@"; then
    _cc_exec ${forced:-$(_cc_pick quiet)} "$@"
    return
  fi

  local acct=${forced:-$(_cc_pick)} token="ccm-$$-$EPOCHSECONDS" sid= sw how target started cont=0 rc=0
  # Accounts that hit their limit in this run of quick automatic switches: none is tried twice.
  local -a args=("$@") orig=("$@") saved tried
  mkdir -p $_CC_STATE
  # Files of launchers that died without cleaning up (a closed terminal), over a week old.
  rm -f $_CC_STATE/ccm-*(N.mw+1)
  export CC_MULTI_TOKEN=$token

  while true; do
    rm -f $_CC_STATE/$token.switch
    print -P "%F{cyan}▶ Claude · account ${(U)acct} · $(_cc_email $acct)%f  %F{242}(/account to see or switch)%f"
    started=$EPOCHSECONDS
    _cc_exec $acct --settings '{"autoContinueAtUsageLimit":false}' "${args[@]}"
    rc=$?
    [[ -r $_CC_STATE/$token.sid ]] && sid=$(<$_CC_STATE/$token.sid)
    [[ -f $_CC_STATE/$token.switch ]] || break
    stty sane 2>/dev/null
    read -r sw how < $_CC_STATE/$token.switch

    if [[ $sw != auto ]] && cc_has $sw; then
      target=$sw tried=()
      if [[ $how == continue ]]; then
        cont=1
        print -P "%F{yellow}⚠ Usage limit on account ${(U)acct} → continuing on ${(U)target}%f"
      else
        cont=0
        print -P "%F{cyan}↻ Moving this conversation to account ${(U)target}%f"
      fi
    else
      # A session that ran a while before its limit starts a fresh round: by then an
      # account that was full earlier may have room again.
      (( EPOCHSECONDS - started >= 180 )) && tried=()
      tried+=($acct)
      if ! target=$(_cc_next_free $acct $tried); then
        print -P "%F{red}✖ Every account is at its limit.%f"
        account
        [[ -n $sid ]] && print "\n  When one frees up:  claude --resume $sid"
        break
      fi
      print -P "%F{yellow}⚠ Usage limit on account ${(U)acct} → continuing on ${(U)target}%f"
      cont=1
    fi

    # Claude Code only saves the conversation once there's a real message: if you switched
    # right after opening (just /account), there's nothing to resume → a new one opens.
    saved=()
    [[ -n $sid ]] && saved=($(cc_dir a)/projects/*/$sid.jsonl(N.L+0))
    if (( $#saved )); then
      args=(--resume $sid)
      [[ -n $CC_SWITCH_AUTOCOMPACT ]] && args+=(--autocompact $CC_SWITCH_AUTOCOMPACT)
      (( cont )) && [[ -n $CC_SWITCH_PROMPT ]] && args+=("$CC_SWITCH_PROMPT")
    else
      (( cont )) || print -P "%F{242}  (the conversation was still empty: starting a new one)%f"
      args=("${orig[@]}")
    fi
    acct=$target
  done

  unset CC_MULTI_TOKEN
  rm -f $_CC_STATE/$token.*(N)
  return $rc
}

claude() {
  cc_load
  case $1 in
    --account|--accounts|--account=*) _cc_account_flag "$@" ;;
    *) _cc_launch '' "$@" ;;
  esac
}

# claude --account [--status]         → every account and its status, as `account`
# claude --account <letter> [args…]   → Claude on that account, as claude-<letter>
#                                       (also --account -<letter>, --account=<letter>)
_cc_account_flag() {
  local arg id
  local -a ids=($(cc_accounts))
  if [[ $1 == --account=* ]]; then arg=${1#--account=}; shift
  else shift; arg=$1; (( $# )) && shift; fi
  case ${arg:l} in
    ''|status|--status|-s) account; return ;;
  esac
  id=${${arg:l}#-}
  if ! cc_has $id; then
    print -u2 "No account '$arg'. Accounts: ${(U)${(j:, :)ids}}"
    print -u2 "  claude --account [--status]  → see them · claude --account <letter> → open Claude on one"
    return 1
  fi
  _cc_launch $id "$@"
}
# claude-a, claude-b, … one per account.
_cc_define() { local id; for id in $(cc_accounts); do eval "claude-$id() { cc_load; _cc_launch $id \"\$@\" }"; done }
_cc_define

# account                → see every account, with its global usage read afresh
# account <letter>       → choose the default account for new sessions
# account add <letter>   → add an account
account() {
  cc_load
  setopt local_options no_prompt_subst   # as in _cc_launch: print -P lines hold emails and usage
  local id def usage plan tags rc
  local -a ids=($(cc_accounts))
  case ${1:l} in
    add)
      id=${2:l}
      if [[ $id != [b-z] ]]; then print "Usage: account add <letter>   (one letter, b to z)"; return 1; fi
      if cc_has $id; then print -P "Account %B${(U)id}%b already exists · $(_cc_email $id)"; return 0; fi
      mkdir -p $(cc_dir $id) && $CLAUDE_MULTI_HOME/sync.zsh && _cc_define
      print -P "Account %B${(U)id}%b added in $(cc_dir $id), sharing sessions, settings and memory with the rest."
      print -P "Log in once:  %Bclaude-$id%b  then pick the new account in the login screen (or run /login)."
      ;;
    '')
      # Every reading at once (each skips the request if it's under a minute old); in a
      # subshell, so no "[1] 12345" job lines show up.
      local -a codes=($(
        local -a pids
        for id in $ids; do $CLAUDE_MULTI_HOME/usage.zsh $id & pids+=($!); done
        for id in $pids; do wait $id; print -n "$? "; done
      ))
      local -A code
      for id in $ids; do code[$id]=${codes[${ids[(ie)$id]}]:-1}; done
      def=$(_cc_default)
      print -P "%BClaude accounts%b"
      for id in $ids; do
        plan=$(_cc_plan $id) tags=()
        [[ -n $plan ]] && plan=" %F{242}($plan)%f"
        [[ $id == $def ]] && tags+=('%F{blue}★ default%f')
        _cc_limited $id && tags+=("%F{yellow}⚠ at its limit until $(_cc_when $(_cc_until $id))%f")
        print -P "  %B${(U)id}%b  $(_cc_email $id)$plan  ${(j:  :)tags}"
        usage=
        if [[ -r $_CC_STATE/usage-$id.json ]]; then
          usage=$(jq -r --argjson now $EPOCHSECONDS '
            def epoch: sub("\\.[0-9]+";"") | fromdateiso8601;
            (.limits | map(
              ({five_hour:"5h", seven_day:"week", seven_day_opus:"week Opus", seven_day_sonnet:"week Sonnet"}[.kind] // .kind) + " "
              + (((.resetsAt // "") | epoch? // 0 | (. + 30) / 60 | floor * 60) as $r
                 | if $r < $now then "0% (reset)"
                   else "\(.percentUsed | round)% (resets "
                     + ($r | if strflocaltime("%F") == ($now | strflocaltime("%F")) then strflocaltime("%H:%M")
                             else strflocaltime("%a %H:%M") end) + ")" end)
            ) | join(" · "))
            + " · checked " + ((($now - (.at | epoch)) / 60 | floor) as $m
                | if $m < 1 then "just now" elif $m < 60 then "\($m) min ago" else "\($m / 60 | floor) h ago" end)
          ' $_CC_STATE/usage-$id.json 2>/dev/null)
        fi
        rc=${code[$id]}
        local -A problem=([2]="logged out: run claude-$id and /login" [3]="login couldn't be renewed just now")
        (( rc )) && usage+="${usage:+ · }${problem[$rc]:-couldn't be read just now}"
        print -P "      %F{242}usage: ${${usage:-no reading yet}//\%/%%}%f"
      done
      print -P "%F{242}  account <letter> → default account · claude --account <letter> (or claude-<letter>) → open a specific one · account add <letter> → new account · /account inside Claude%f"
      ;;
    *)
      id=${1:l}
      [[ $id == <-> ]] && id=${ids[$id]}
      if ! cc_has $id; then print "Usage: account [${(j:|:)ids}] · account add <letter>"; return 1; fi
      mkdir -p $_CC_STATE && print $id > $_CC_STATE/active
      print -P "Default account: %B${(U)id}%b · $(_cc_email $id)"
      if _cc_limited $id; then
        print -P "%F{yellow}  It's at its limit until $(_cc_when $(_cc_until $id)); until then \`claude\` opens another account.%f"
      fi
      ;;
  esac
}
