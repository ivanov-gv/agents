#!/usr/bin/env bash
set -euo pipefail

probe_prompt='Reply with the single word OK'
probe_timeout=${DEV_AVAILABILITY_TIMEOUT-45}
models='junie/junie-lite agy/gemini-4-carbon-medium'
available_count=0

error() {
  printf 'dev-availability.sh: %s\n' "$1" >&2
  exit "${2:-2}"
}

[[ $probe_timeout =~ ^0*[1-9][0-9]*$ ]] || error 'DEV_AVAILABILITY_TIMEOUT must be a positive integer'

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
  if [[ $lower_output =~ (add[[:space:]]+credits|no[[:space:]]+credits|insufficient[[:space:]]+credits|requires[[:space:]]+more[[:space:]]+credits|payment[[:space:]]+required) ]]; then
    printf credits
  elif [[ $lower_output =~ (free[[:space:]]+usage[[:space:]]+limit|quota[[:space:]]+(exceeded|limit)|usage[[:space:]]+limit|rate[[:space:]]+limit) ]]; then
    printf limit
  elif [[ $lower_output =~ (request[[:space:]]+(is[[:space:]]+)?too[[:space:]]+large|prompt[[:space:]]+too[[:space:]]+long|context[[:space:]]+length[[:space:]]+exceeded) ]]; then
    printf too-large
  elif [[ $lower_output =~ (login[[:space:]]+expired|log[[:space:]]*in|not[[:space:]]+logged[[:space:]]+in|unauthorized|authentication[[:space:]]+(failed|required)|auth(entication)?[[:space:]]+error|invalid[[:space:]]+(api[[:space:]_-]*)?key) ]]; then
    printf auth
  elif [[ $lower_output =~ (model[[:space:]]+(unavailable|not[[:space:]]+found|not[[:space:]]+offered)|unavailable[[:space:]]+model|model[[:space:]]+does[[:space:]]+not[[:space:]]+exist) ]]; then
    printf unavailable
  elif ((status == 0)) && [[ $output =~ (^|$'\n')[[:blank:]]*OK[[:blank:]]*($|$'\n') ]]; then
    printf available
  else
    local line last_nonempty_line=
    while IFS= read -r line; do
      line=${line//$'\r'/ }
      line=${line#"${line%%[![:space:]]*}"}
      line=${line%"${line##*[![:space:]]}"}
      [[ -n $line ]] && last_nonempty_line=$line
    done <<< "$output"
    last_nonempty_line=$(redact "$last_nonempty_line")
    [[ -n $last_nonempty_line ]] || last_nonempty_line="probe exited $status without a response"
    printf 'error %s' "$last_nonempty_line"
  fi
}

probe() {
  local tool=$1
  local model=$2
  local output_file=$3
  local output status result
  local -a probe_command
  if ! command -v "$tool" >/dev/null 2>&1; then
    printf '%s/%s unavailable\n' "$tool" "$model"
    return 1
  fi
  case "$tool" in
    junie)
      probe_command=("$tool" --skip-update-check --model "$model" --task "$probe_prompt")
      ;;
    agy)
      probe_command=("$tool" --print "$probe_prompt" --model "$model" --mode auto --sandbox)
      ;;
    opencode)
      probe_command=("$tool" run --model "$model" "$probe_prompt")
      ;;
    claude)
      probe_command=("$tool" -p --model "$model" "$probe_prompt")
      ;;
    codex)
      probe_command=("$tool" exec --model "$model" "$probe_prompt")
      ;;
    *)
      probe_command=("$tool" --model "$model" --prompt "$probe_prompt")
      ;;
  esac
  if timeout -k 2 "${probe_timeout}s" "${probe_command[@]}" </dev/null >"$output_file" 2>&1; then status=0; else status=$?; fi
  output=$(LC_ALL=C sed -E \
    -e $'s#\x1B\\[[0-?]*[ -/]*[@-~]##g' \
    -e $'s#\x1B][^\x07]*(\x07|\x1B\\\\)##g' \
    "$output_file")
  result=$(classify "$output" "$status")
  printf '%s/%s %s\n' "$tool" "$model" "$result"
  [[ $result == available ]]
}

while (($#)); do
  case "$1" in
    --models)
      (($# >= 2)) && [[ $2 != --* ]] || error 'missing value for --models'
      models=$2
      shift 2
      ;;
    *) error "unknown option: $1" ;;
  esac
done

model_specs=()
read -r -a model_specs <<< "$models"
((${#model_specs[@]} > 0)) || error '--models must include at least one tool/model'
declare -A seen_model_specs=()
probe_tools=()
probe_models=()
for model_spec in "${model_specs[@]}"; do
  [[ $model_spec == */* ]] || error "model must be tool/model: $model_spec"
  tool=${model_spec%%/*}
  model=${model_spec#*/}
  [[ $tool =~ ^[[:alnum:]_.-]+$ && -n $model ]] || error "invalid tool/model: $model_spec"
  if [[ -n ${seen_model_specs[$model_spec]+x} ]]; then continue; fi
  seen_model_specs[$model_spec]=1
  probe_tools+=("$tool")
  probe_models+=("$model")
done

temporary_directory=$(mktemp -d "${TMPDIR:-/tmp}/dev-availability.XXXXXX") || error 'cannot create temporary directory' 1
temporary_directory=$(cd "$temporary_directory" && pwd) || error 'cannot resolve temporary directory' 1
trap 'rm -rf -- "$temporary_directory"' EXIT
if command -v agy >/dev/null 2>&1; then
  usage_output_file=$temporary_directory/agy-usage.out
  if timeout -k 2 5s agy usage </dev/null >"$usage_output_file" 2>&1; then :; fi
  while IFS= read -r usage_line || [[ -n $usage_line ]]; do
    safe_usage_line=$(redact "$usage_line")
    printf 'agy usage: %s\n' "$safe_usage_line"
  done < "$usage_output_file"
fi

available_count=0
probe_pids=()
probe_result_files=()
for probe_index in "${!probe_tools[@]}"; do
  result_file=$temporary_directory/result-$probe_index
  output_file=$temporary_directory/output-$probe_index
  probe_directory=$temporary_directory/probe-$probe_index
  mkdir "$probe_directory" || error 'cannot create probe directory' 1
  probe_result_files+=("$result_file")
  (trap - EXIT; cd "$probe_directory" || error 'cannot enter probe directory' 1; probe "${probe_tools[$probe_index]}" "${probe_models[$probe_index]}" "$output_file") >"$result_file" &
  probe_pids+=("$!")
  if ((${#probe_pids[@]} == 4)); then
    for probe_pid in "${probe_pids[@]}"; do
      if wait "$probe_pid"; then ((available_count += 1)); fi
    done
    probe_pids=()
  fi
done
for probe_pid in "${probe_pids[@]}"; do
  if wait "$probe_pid"; then ((available_count += 1)); fi
done
for result_file in "${probe_result_files[@]}"; do
  cat "$result_file"
done

((available_count > 0))