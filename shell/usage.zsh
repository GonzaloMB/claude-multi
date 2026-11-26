#!/bin/zsh
# claude-multi · usage <account> [max-age-seconds]
# Reads an account's global usage (the figures /usage shows, across every session
# and device) from Anthropic's API with that account's own login, and saves it to
# state/usage-<account>.json. It also keeps state/limit-<account> in step with it, so
# `claude` starts with the account that has room.
#
# Keeps the login alive: the access token lasts ~8 h, but the login also holds a
# refresh token (about a month, `claude auth status` shows until when). When the
# access token has expired, this runs `claude -p /usage` on that account: a local
# command, no model call, that makes Claude Code renew the token itself, with its
# own locks. So an account you haven't opened in hours still reads.
#
# Skips the request when the saved reading is younger than max-age (default 60 s).
# Prints nothing. Exit: 0 read (or fresh enough) · 2 logged out (run that account
# and /login) · 3 login expired and couldn't be renewed just now · 1 other failure.
emulate -L zsh
zmodload zsh/datetime 2>/dev/null
path+=(/opt/homebrew/bin /usr/local/bin)

H=${CLAUDE_MULTI_HOME:-$HOME/.config/claude-multi}
source $H/lib.zsh
id=$1 maxage=${2:-60}
cc_has $id && [[ $maxage == <-> ]] || { print -u2 "usage: usage.zsh <$(cc_accounts | tr ' ' '|')> [max-age-seconds]"; exit 1 }
snap=$H/state/usage-$id.json
mkdir -p $H/state

# A fresh enough reading (each turn in Claude also saves one) needs no request.
if (( maxage > 0 )) && [[ -r $snap ]]; then
  at=$(jq -r '.at | sub("\\.[0-9]+";"") | fromdateiso8601' $snap 2>/dev/null)
  [[ $at == <-> ]] && (( EPOCHSECONDS - at < maxage )) && exit 0
fi

# Claude Code keeps each config folder's login in the macOS keychain, under the
# user's name (see cc_keychain in lib.zsh).
user=${USER:-$(id -un)}
svc=$(cc_keychain $id)
creds=
read_creds() { creds=$(security find-generic-password -a $user -s $svc -w 2>/dev/null) }
# Through a pipe: a zsh here-string (<<<) is a temporary file, and the login must not touch disk.
field()      { print -r -- $creds | jq -r ".claudeAiOauth.$1 // empty" 2>/dev/null }
# Valid for 5 more minutes, as Claude Code judges it before it renews.
is_fresh()   { local e=$(field 'expiresAt | floor'); [[ $e == <-> ]] && (( e / 1000 > EPOCHSECONDS + 300 )) }

# renew → 0 renewed · 2 logged out · 3 couldn't now. Claude Code renews the token on
# its own before it asks for the usage; CC_MULTI_RENEWING keeps the mod in that
# Claude from calling back here, and perl's alarm keeps a hung run from blocking.
renew() {
  [[ -n $CC_MULTI_RENEWING ]] && return 3
  local before=$(field accessToken)
  local -a run=(env CC_MULTI_RENEWING=1)
  if [[ $id == a ]]; then run+=(-u CLAUDE_CONFIG_DIR); else run+=(CLAUDE_CONFIG_DIR=$(cc_dir $id)); fi
  $run /usr/bin/perl -e 'alarm 25; exec @ARGV' claude -p /usage --no-session-persistence \
    </dev/null >/dev/null 2>&1
  read_creds
  [[ -n $(field accessToken) ]] || return 2
  [[ $(field accessToken) != $before ]] || is_fresh || return 3
  return 0
}

read_creds
[[ -n $(field accessToken) ]] || exit 2
if ! is_fresh; then
  renew; rc=$?
  (( rc )) && exit $rc
fi

ask_usage() {
  local token=$(field accessToken)
  out=$(print -r -- "Authorization: Bearer $token" | curl -sS -m 10 -H @- \
    -H 'anthropic-beta: oauth-2025-04-20' -H 'Accept: application/json' \
    -w '\n%{http_code}' https://api.anthropic.com/api/oauth/usage 2>/dev/null)
  code=${out##*$'\n'} body=${out%$'\n'*}
}
ask_usage
# A token the server no longer takes, though its date says otherwise: renew once.
if [[ $code == 401 ]]; then
  renew; rc=$?
  (( rc )) && exit $rc
  ask_usage
fi
creds=
[[ $code == 401 ]] && exit 3
[[ $code == 200 ]] || exit 1

json=$(jq -c --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" '
  def iso: sub("\\.[0-9]+";"") | sub("\\+00:00$";"Z");
  { at: $at,
    limits: [ ("five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet") as $k
      | .[$k] | select(type == "object" and .utilization != null)
      | { kind: $k, percentUsed: .utilization }
        + (if .resets_at then { resetsAt: (.resets_at | iso) } else {} end) ] }
' <<<$body 2>/dev/null)
[[ -n $json ]] && (( $(jq '.limits | length' <<<$json) )) || exit 1
print -r -- $json > $snap.tmp && mv $snap.tmp $snap

# At 100% in any window the account is at its limit until that window resets;
# below it, a limit mark left from before no longer holds.
until=$(jq --argjson now $EPOCHSECONDS '[.limits[] | select(.percentUsed >= 100 and .resetsAt)
  | .resetsAt | fromdateiso8601 | select(. > $now)] | max // 0' <<<$json 2>/dev/null)
f=$H/state/limit-$id old=0
[[ -r $f ]] && old=$(<$f)
[[ $old == <-> ]] || old=0
if (( until > 0 )); then print $until > $f
elif (( old > EPOCHSECONDS )); then print 0 > $f; fi
exit 0
