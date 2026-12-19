#!/usr/bin/env bash
set -euo pipefail

probe_prompt='Reply with the single word OK'
probe_timeout=15
models='junie/junie-lite agy/gemini-4-carbon-medium'
available_count=0

error() {
  printf 'dev-availability.sh: %s\n' "$1" >&2
  exit "${2:-2}"
}

redact() {
  printf '%s' "$1" | sed -E \
    -e 's/((api[_ -]?key|token|secret|password)[=:][[:space:]]*)[^[:space:]]+/\1[REDACTED]/Ig' \
    -e 's/(Bearer[[:space:]]+)[A-Za-z0-9._~+\/-]+=*/\1[REDACTED]/Ig' \
    -e 's/(sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{8,}|xox[baprs]-[A-Za-z0-9-]{8,})/[REDACTED]/Ig'
}

classify() {
  local output=$1
  local status=$2
  local lower_output=${output,,}
  if [[ $lower_output =~ (add[[:space:]]+credits|no[[:space:]]+credits|insufficient[[:space:]]+credits) ]]; then
    printf credits
  elif [[ $lower_output =~ (free[[:space:]]+usage[[:space:]]+limit|quota[[:space:]]+(exceeded|limit)|usage[[:space:]]+limit|rate[[:space:]]+limit) ]]; then
    printf limit
  elif [[ $lower_output =~ (request[[:space:]]+(is[[:space:]]+)?too[[:space:]]+large|prompt[[:space:]]+too[[:space:]]+long|context[[:space:]]+length[[:space:]]+exceeded) ]]; then
    printf too-large
  elif [[ $lower_output =~ (login[[:space:]]+expired|not[[:space:]]+logged[[:space:]]+in|unauthorized|authentication[[:space:]]+(failed|required)|auth(entication)?[[:space:]]+error|invalid[[:space:]]+(api[[:space:]_-]*)?key) ]]; then
    printf auth
  elif [[ $lower_output =~ (model[[:space:]]+(unavailable|not[[:space:]]+found|not[[:space:]]+offered)|unavailable[[:space:]]+model|model[[:space:]]+does[[:space:]]+not[[:space:]]+exist) ]]; then
    printf unavailable
  elif ((status == 0)) && [[ $output =~ (^|$'\n')OK($|$'\n') ]]; then
    printf available
  else
    local first_line=${output%%$'\n'*}
    first_line=${first_line//$'\r'/ }
    first_line=$(redact "$first_line")
    [[ -n $first_line ]] || first_line="probe exited $status without a response"
    printf 'error %s' "$first_line"
  fi
}

probe() {
  local tool=$1
  local model=$2
  local output status result
  if ! command -v "$tool" >/dev/null 2>&1; then
    printf '%s/%s error CLI not installed\n' "$tool" "$model"
    return
  fi
  case "$tool" in
    junie)
      if output=$(timeout "${probe_timeout}s" "$tool" --skip-update-check --model "$model" --task "$probe_prompt" 2>&1); then status=0; else status=$?; fi
      ;;
    agy)
      if output=$(timeout "${probe_timeout}s" "$tool" --print "$probe_prompt" --model "$model" --mode auto --sandbox 2>&1); then status=0; else status=$?; fi
      ;;
    opencode)
      if output=$(timeout "${probe_timeout}s" "$tool" run --model "$model" "$probe_prompt" 2>&1); then status=0; else status=$?; fi
      ;;
    claude)
      if output=$(timeout "${probe_timeout}s" "$tool" -p --model "$model" "$probe_prompt" 2>&1); then status=0; else status=$?; fi
      ;;
    codex)
      if output=$(timeout "${probe_timeout}s" "$tool" exec --model "$model" "$probe_prompt" 2>&1); then status=0; else status=$?; fi
      ;;
    *)
      if output=$(timeout "${probe_timeout}s" "$tool" --model "$model" --prompt "$probe_prompt" 2>&1); then status=0; else status=$?; fi
      ;;
  esac
  result=$(classify "$output" "$status")
  [[ $result == available ]] && ((available_count += 1))
  printf '%s/%s %s\n' "$tool" "$model" "$result"
}

while (($#)); do
  case "$1" in
    --models)
      (($# >= 2)) || error 'missing value for --models'
      models+=" $2"
      shift 2
      ;;
    *) error "unknown option: $1" ;;
  esac
done

read -r -a model_specs <<< "$models"
for model_spec in "${model_specs[@]}"; do
  [[ $model_spec == */* ]] || error "model must be tool/model: $model_spec"
  tool=${model_spec%%/*}
  model=${model_spec#*/}
  [[ $tool =~ ^[[:alnum:]_.-]+$ && -n $model ]] || error "invalid tool/model: $model_spec"
done

if command -v agy >/dev/null 2>&1; then
  usage_output=$(timeout 5s agy usage 2>/dev/null || true)
  while IFS= read -r usage_line; do
    if [[ ${usage_line,,} == *pool* || ${usage_line,,} == *gemini* ]]; then
      safe_usage_line=$(redact "$usage_line")
      printf 'agy usage: %s\n' "$safe_usage_line"
    fi
  done <<< "$usage_output"
fi

for model_spec in "${model_specs[@]}"; do
  tool=${model_spec%%/*}
  model=${model_spec#*/}
  probe "$tool" "$model"
done

((available_count > 0))