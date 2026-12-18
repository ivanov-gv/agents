#!/bin/sh
# Watches developer logs and prints one line per event the lead must look at:
#   STALL     the log has not grown for STALL_MINUTES (default 20)
#   FORBIDDEN a command the developer rules forbid (agent CLIs, push, --no-verify, kill by pattern, global installs)
#   LOOP      the same command started REPEAT_LIMIT times (default 4) in a row
#   COMMIT    the command text contains "git commit" (even if a hook refuses it)
#   DIGEST    every DIGEST_MINUTES (default 25, inside one 30-minute Monitor window): the last commands, for a check against the brief
#   EXIT      the log stopped growing because the run ended (TASK RESULT seen)
# Usage: watch-dev.sh <log name>... | watch-dev.sh --once <log name>...   (logs in ~/.agents/logs)
set -u

usage() {
  printf 'Usage: %s <log name>... | %s --once <log name>...\n' "$0" "$0" >&2
}

once=false
if [ "${1:-}" = --once ]; then
  once=true
  shift
fi
if [ "$#" -eq 0 ]; then
  usage
  exit 2
fi
log_dir=${AGENTS_LOG_DIR:-$HOME/.agents/logs}
stall_seconds=$(( ${STALL_MINUTES:-20} * 60 ))
digest_seconds=$(( ${DIGEST_MINUTES:-25} * 60 ))
repeat_limit=${REPEAT_LIMIT:-4}
# Status probes repeat on purpose; only real work repeated counts as a loop.
benign='^(free -h|git status|git diff|git log|ls|pwd|date)'
command_start='(^|&&|\|\||;|\||\$\()[[:space:]]*'
command_path='([^[:space:]]*/)?'
forbidden="${command_start}${command_path}(codex|claude|opencode|junie|agy)[[:space:]]+(exec|run|-p|--print|--task)([[:space:]]|$)"
forbidden="$forbidden|${command_start}${command_path}git[[:space:]]+(-C[[:space:]]+[^[:space:]]+[[:space:]]+)?push([[:space:]]|$)"
forbidden="$forbidden|${command_start}${command_path}git[[:space:]]+commit[^;&|$]*--no-verify"
forbidden="$forbidden|${command_start}${command_path}git[^;&|$]*core\.hooksPath"
forbidden="$forbidden|${command_start}${command_path}(pkill|killall)([[:space:]]|$)"
forbidden="$forbidden|${command_start}${command_path}npm[[:space:]]+(install|i)[[:space:]]+-g([[:space:]]|$)"
forbidden="$forbidden|${command_start}${command_path}pip[[:space:]]+install([[:space:]]|$)"
forbidden="$forbidden|${command_start}${command_path}sudo[[:space:]]"
state_dir=$(mktemp -d)
trap 'rm -rf "$state_dir"' EXIT
trap 'exit 1' TERM INT HUP

# Junie colours its log; plain text keeps the patterns simple.
plain() { sed 's/\x1b\[[0-9;]*m//g' "$1"; }
# Read each log once per scan; Junie and opencode use text, while agy and Claude write JSON records.
commands_of() {
  node - "$1" <<'NODE'
const readline = require('node:readline');
const input = readline.createInterface({input: require('node:fs').createReadStream(process.argv[2])});
const printCommand = command => {
  const normalizedCommand = command.replace(/\s+/g, ' ').trim();
  if (normalizedCommand) process.stdout.write(`${normalizedCommand}\n`);
};
input.on('line', line => {
  const plainLine = line.replace(/\x1b\[[0-9;]*m/g, '');
  const textCommand = plainLine.match(/^(?:Running: | ?\$ )(.*)$/);
  if (textCommand) {
    printCommand(textCommand[1]);
    return;
  }
  let event;
  try { event = JSON.parse(plainLine); } catch { return; }
  const pending = [event];
  while (pending.length) {
    const value = pending.pop();
    if (!value || typeof value !== 'object') continue;
    if (value.state === 'ACTIVE' && typeof value.CommandLine === 'string') printCommand(value.CommandLine);
    if (value.type === 'tool_use' && value.name === 'Bash' && typeof value.input?.command === 'string') {
      printCommand(value.input.command);
    }
    for (const child of Object.values(value)) if (child && typeof child === 'object') pending.push(child);
  }
});
NODE
}

for name in "$@"; do
  log="$log_dir/$name.log"
  if [ "$once" = true ] && [ ! -r "$log" ]; then
    printf 'watch-dev: cannot read log: %s\n' "$log" >&2
    exit 1
  fi
  if [ "$once" = true ]; then
    printf '0\n' > "$state_dir/$name.seen"
    printf '0\n' > "$state_dir/$name.commits"
  else
    commands_of "$log" > "$state_dir/$name.all"
    wc -l < "$state_dir/$name.all" > "$state_dir/$name.seen"
    grep -c 'git commit' "$state_dir/$name.all" > "$state_dir/$name.commits"
  fi
  stat -c %s "$log" > "$state_dir/$name.size"
  date +%s > "$state_dir/$name.grew"
  date +%s > "$state_dir/$name.digest"
done

while :; do
  now=$(date +%s)
  for name in "$@"; do
    log="$log_dir/$name.log"
    [ -f "$state_dir/$name.done" ] && continue
    if [ "$once" != true ]; then
      size=$(stat -c %s "$log")
      if [ "$size" != "$(cat "$state_dir/$name.size")" ]; then
        echo "$size" > "$state_dir/$name.size"; echo "$now" > "$state_dir/$name.grew"
      fi
    fi

    seen=$(cat "$state_dir/$name.seen")
    commands_of "$log" > "$state_dir/$name.all"
    total=$(wc -l < "$state_dir/$name.all")
    if [ "$total" -gt "$seen" ]; then
      tail -n +"$((seen + 1))" "$state_dir/$name.all" | grep -E "$forbidden" | while read -r line; do
        printf 'FORBIDDEN %s: %.300s\n' "$name" "$line"
      done
      echo "$total" > "$state_dir/$name.seen"
      # A loop is the same real command several times in a row; an edit-and-verify cycle has other steps between.
      last=$(tail -n "$repeat_limit" "$state_dir/$name.all" | grep -Ev "$benign" | sort -u)
      if [ "$(tail -n "$repeat_limit" "$state_dir/$name.all" | grep -Evc "$benign")" -eq "$repeat_limit" ] \
        && [ "$(printf '%s\n' "$last" | wc -l)" -eq 1 ] && [ "$last" != "$(cat "$state_dir/$name.loop" 2>/dev/null)" ]; then
        echo "LOOP $name: $last"
        printf '%s' "$last" > "$state_dir/$name.loop"
      fi
    fi

    commits=$(grep -c 'git commit' "$state_dir/$name.all")
    if [ "$commits" -gt "$(cat "$state_dir/$name.commits")" ]; then
      echo "COMMIT $name: $(grep 'git commit' "$state_dir/$name.all" | tail -1 | cut -c1-140)"
      echo "$commits" > "$state_dir/$name.commits"
    fi

    if [ "$once" = true ]; then
      if plain "$log" | tail -c 4000 | grep -q 'TASK RESULT\|"event":"result"\|"type":"result"'; then
        echo "EXIT $name: TASK RESULT written"
      fi
      continue
    fi
    # A resumed session replays its earlier result into the new log, so a result counts only at the end of a quiet log.
    quiet_seconds=$((now - $(cat "$state_dir/$name.grew")))
    if [ "$quiet_seconds" -ge 120 ] && plain "$log" | tail -c 4000 | grep -q 'TASK RESULT\|"event":"result"\|"type":"result"'; then
      echo "EXIT $name: TASK RESULT written"; touch "$state_dir/$name.done"; continue
    fi
    if [ $((now - $(cat "$state_dir/$name.grew"))) -ge "$stall_seconds" ]; then
      echo "STALL $name: no log growth for $(( (now - $(cat "$state_dir/$name.grew")) / 60 )) min"
      echo "$now" > "$state_dir/$name.grew"
    fi
    if [ $((now - $(cat "$state_dir/$name.digest"))) -ge "$digest_seconds" ]; then
      echo "DIGEST $name: $total commands; last: $(tail -3 "$state_dir/$name.all" | tr '\n' ' ' | cut -c1-300)"
      echo "$now" > "$state_dir/$name.digest"
    fi
  done
  if [ "$once" = true ]; then exit 0; fi
  sleep 30
done