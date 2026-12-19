#!/usr/bin/env bash
set -euo pipefail

scoreboard_file=${AGENTS_SCOREBOARD:-$HOME/.agents/scoreboard.tsv}
scoreboard_header=$'date\trepo\tstep\tharness\ttool\tmodel\teffort\trounds\tminutes\tquota\tverdict\tnote'

error() {
  printf 'scoreboard.sh: %s\n' "$1" >&2
  exit "${2:-2}"
}

usage() {
  error 'usage: scoreboard.sh add|summary|migrate ...'
}

sanitize() {
  local value=$1
  value=${value//$'\t'/ }
  value=${value//$'\n'/ }
  value=${value//$'\r'/ }
  printf '%s' "$value"
}

ensure_scoreboard_directory() {
  local scoreboard_directory
  scoreboard_directory=$(dirname "$scoreboard_file")
  mkdir -p "$scoreboard_directory" || error "cannot create scoreboard directory: $scoreboard_directory" 1
}

require_flock() {
  command -v flock >/dev/null 2>&1 || error 'flock is required' 1
}

append_header_if_needed() {
  if [[ ! -s $scoreboard_file ]]; then
    printf '%s\n' "$scoreboard_header" >&9 || error "cannot write scoreboard: $scoreboard_file" 1
  fi
}

if (($# == 0)); then usage; fi
command_name=$1
shift

case "$command_name" in
  add)
    repo=
    step=
    harness=
    tool=
    model=
    effort=
    rounds=
    minutes=
    quota=
    verdict=
    note=
    while (($#)); do
      if (($# < 2)) || [[ $2 == --* ]]; then error "missing value for $1"; fi
      option=$1
      value=$2
      shift 2
      case "$option" in
        --repo) repo=$value ;;
        --step) step=$value ;;
        --harness) harness=$value ;;
        --tool) tool=$value ;;
        --model) model=$value ;;
        --effort) effort=$value ;;
        --rounds) rounds=$value ;;
        --minutes) minutes=$value ;;
        --quota) quota=$value ;;
        --verdict) verdict=$value ;;
        --note) note=$value ;;
        *) error "unknown option: $option" ;;
      esac
    done
    for required_option in repo step tool model rounds minutes verdict; do
      if [[ -z ${!required_option} ]]; then error "missing required argument --$required_option"; fi
    done
    [[ $rounds =~ ^[0-9]+$ ]] || error '--rounds must be a non-negative integer'
    [[ $minutes =~ ^[0-9]+$ ]] || error '--minutes must be a non-negative integer'
    case "$verdict" in
      approved|reworked|abandoned) ;;
      *) error '--verdict must be approved, reworked, or abandoned' ;;
    esac
    require_flock
    ensure_scoreboard_directory
    exec 9>>"$scoreboard_file" || error "cannot open scoreboard: $scoreboard_file" 1
    flock -x 9 || error "cannot lock scoreboard: $scoreboard_file" 1
    append_header_if_needed
    printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' \
      "$(date -u +%F)" "$(sanitize "$repo")" "$(sanitize "$step")" "$(sanitize "$harness")" \
      "$(sanitize "$tool")" "$(sanitize "$model")" "$(sanitize "$effort")" "$rounds" "$minutes" \
      "$(sanitize "$quota")" "$verdict" "$(sanitize "$note")" >&9 || error "cannot append scoreboard: $scoreboard_file" 1
    ;;
  summary)
    since=
    repo_filter=
    while (($#)); do
      if (($# < 2)) || [[ $2 == --* ]]; then error "missing value for $1"; fi
      option=$1
      value=$2
      shift 2
      case "$option" in
        --since) since=$value ;;
        --repo) repo_filter=$value ;;
        *) error "unknown option: $option" ;;
      esac
    done
    if [[ -n $since ]]; then
      [[ $since =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || error '--since must be YYYY-MM-DD'
      valid_since=$(date -u -d "$since" +%F 2>/dev/null) || error '--since must be a valid date'
      [[ $valid_since == "$since" ]] || error '--since must be a valid date'
    fi
    printf '%-14s %-24s %7s %10s %12s %13s\n' Tool Model Steps 'Approved %' 'Mean rounds' 'Mean minutes'
    [[ -f $scoreboard_file ]] || exit 0
    LC_ALL=C awk -F '\t' -v since="$since" -v repo_filter="$repo_filter" '
      NR == 1 { next }
      NF < 12 { next }
      since != "" && ($1 == "" || $1 < since) { next }
      repo_filter != "" && $2 != repo_filter { next }
      {
        key = $5 SUBSEP $6
        tool[key] = $5
        model[key] = $6
        steps[key]++
        if ($11 == "approved") approved[key]++
        if ($11 == "approved" || $11 == "reworked" || $11 == "abandoned") verdict_count[key]++
        if ($8 ~ /^[0-9]+([.][0-9]+)?$/) {
          rounds[key] += $8
          round_count[key]++
        }
        if ($9 ~ /^[0-9]+([.][0-9]+)?$/) {
          minutes[key] += $9
          minute_count[key]++
        }
      }
      END {
        for (key in steps) {
          share = verdict_count[key] ? approved[key] / verdict_count[key] : -1
          share_text = verdict_count[key] ? sprintf("%.0f%%", share * 100) : "n/a"
          mean_rounds = round_count[key] ? rounds[key] / round_count[key] : "n/a"
          mean_minutes = minute_count[key] ? minutes[key] / minute_count[key] : "n/a"
          sort_minutes = minute_count[key] ? mean_minutes : 999999999
          printf "%.12f\t%.12f\t%s\t%s\t%d\t%s\t%s\t%s\n", share, sort_minutes, tool[key], model[key], steps[key], share_text, mean_rounds, mean_minutes
        }
      }
    ' "$scoreboard_file" | LC_ALL=C sort -t $'\t' -k1,1nr -k2,2n | awk -F '\t' '
      {
        printf "%-14s %-24s %7d %9s %12s %13s\n", $3, $4, $5, $6, ($7 == "n/a" ? $7 : sprintf("%.1f", $7)), ($8 == "n/a" ? $8 : sprintf("%.1f", $8))
      }
    '
    ;;
  migrate)
    (($# == 1)) || usage
    old_file=$1
    [[ -f $old_file && -r $old_file ]] || error "cannot read old scoreboard: $old_file"
    if [[ -e $scoreboard_file && $old_file -ef $scoreboard_file ]]; then
      error 'source and destination scoreboard are the same file'
    fi
    require_flock
    ensure_scoreboard_directory
    migration_file=$(mktemp "${TMPDIR:-/tmp}/agents-scoreboard-migrate.XXXXXX") || error 'cannot create migration temporary file' 1
    trap 'rm -f -- "$migration_file"' EXIT
    migration_result=$(awk -F '\t' -v OFS='\t' -v output_file="$migration_file" '
      function trim(value) {
        sub(/^[[:space:]]+/, "", value)
        sub(/[[:space:]]+$/, "", value)
        return value
      }
      function number(value) {
        value = trim(value)
        if (value ~ /^[0-9]+([.][0-9]+)?$/) return value
        if (value ~ /^[0-9]+([.][0-9]+)?[[:space:]]*-[[:space:]]*[0-9]+([.][0-9]+)?$/) {
          sub(/^[^\t]*-[[:space:]]*/, "", value)
          return trim(value)
        }
        if (match(value, /^[0-9]+([.][0-9]+)?/)) return substr(value, RSTART, RLENGTH)
        return ""
      }
      function minutes_value(value, amount, suffix) {
        value = trim(value)
        sub(/^[~<>][[:space:]]*/, "", value)
        if (match(value, /^[0-9]+([.][0-9]+)?/)) {
          amount = substr(value, RSTART, RLENGTH)
          suffix = tolower(trim(substr(value, RLENGTH + 1)))
          if (suffix == "") return amount
          if (suffix ~ /^h(ours?)?(\+)?$/ || suffix ~ /^hrs?(\+)?$/) return amount * 60
          if (suffix ~ /^minutes?([[:space:]]+(total|each))?$/ || suffix ~ /^mins?([[:space:]]+(total|each))?$/) return amount
        }
        return ""
      }
      NR == 1 {
        for (column = 1; column <= NF; column++) header[$column] = column
        if (!header["date"] || !header["task"] || !header["step"] || !header["developer"] || !header["model"] || !header["round"] || !header["minutes"] || !header["outcome"] || !header["review_findings"] || !header["quota_used"]) {
          invalid_header = 1
          exit 2
        }
        next
      }
      {
        if (NF == 0 || $0 ~ /^[[:space:]]*$/) {
          skipped++
          next
        }
        date = task = step = developer = model = old_rounds = old_minutes = outcome = review_findings = quota = ""
        if (NF == 5) {
          task = $1
          developer = $2
          model = $3
          old_minutes = $4
          review_findings = $5
        } else if (NF == 7) {
          date = $1
          task = $2
          step = $3
          developer = $4
          old_rounds = $5
          old_minutes = $6
          outcome = $7
        } else if (NF == 8) {
          date = $1
          task = $2
          developer = $3
          model = $4
          old_rounds = $5
          old_minutes = $6
          quota = $7
          outcome = $8
        } else if (NF == 10 || NF == 11) {
          date = $1
          task = $2
          step = $3
          developer = $4
          model = $5
          old_rounds = $6
          old_minutes = $7
          outcome = $8
          review_findings = $9
          if (NF == 11) quota = $11
        } else {
          skipped++
          next
        }
        if (date !~ /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/) date = ""
        outcome = tolower(trim(outcome))
        if (task != "" && step != "") step = task ": " step
        else if (task != "") step = task
        rounds = number(old_rounds)
        minutes = minutes_value(old_minutes)
        verdict = ""
        if (outcome ~ /^approved([[:space:];(]|$)/) verdict = "approved"
        else if (outcome ~ /^(reworked|changes requested)([[:space:];(]|$)/) verdict = "reworked"
        else if (outcome ~ /^(abandoned|failed)([[:space:];(]|$)/) verdict = "abandoned"
        note = review_findings
        if (verdict == "" && outcome != "") note = outcome (review_findings == "" ? "" : ": " review_findings)
        if (date == "" && step == "" && developer == "" && model == "" && rounds == "" && minutes == "" && outcome == "" && review_findings == "" && quota == "") {
          skipped++
          next
        }
        printf "%s\t\t%s\t\t%s\t%s\t\t%s\t%s\t%s\t%s\t%s\n", date, step, developer, model, rounds, minutes, quota, verdict, note >> output_file
        written++
      }
      END {
        if (invalid_header || NR == 0) {
          print "scoreboard.sh: old file has no supported header" > "/dev/stderr"
          exit 2
        }
        if (output_file != "") close(output_file)
        printf "wrote %d rows, skipped %d rows\n", written, skipped
      }
    ' "$old_file") || error 'cannot migrate old scoreboard'
    exec 9>>"$scoreboard_file" || error "cannot open scoreboard: $scoreboard_file" 1
    flock -x 9 || error "cannot lock scoreboard: $scoreboard_file" 1
    append_header_if_needed
    cat "$migration_file" >&9 || error "cannot append migrated rows: $scoreboard_file" 1
    printf '%s\n' "$migration_result"
    ;;
  *) usage ;;
esac