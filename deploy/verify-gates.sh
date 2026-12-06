#!/usr/bin/env bash
# Drive the self-host release gates 2, 4, 5 and 6 (IMPLEMENTATION_PLAN.md section 12)
# against fresh servers over SSH and print one PASS/FAIL/SKIP line per check with
# evidence. Gate 3 (Coolify) is the manual checklist in SELF_HOST.md.
# Remote scripts are single-quoted on purpose: they expand on the server.
# shellcheck disable=SC2016,SC2329
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
INSTANCE_RUNNER_ID=a87a1912-286c-4eaf-9736-a447530da880
target=
restore_target=
domain=
email=
bundle=
upgrade_bundle=
version=
upgrade_version=
ssh_config=
tls=acme
connect=
gates=2,4,5,6
teardown_only=0
teardown_after=0
run=

die() { printf 'verify-gates: %s\n' "$*" >&2; exit 2; }
usage() {
  cat <<'USAGE'
Usage: deploy/verify-gates.sh SSH_TARGET [--domain DOMAIN] --email EMAIL
         [--bundle A.tar [--upgrade-bundle B.tar]] | [--version vX [--upgrade-version vY]]
         [--restore-target SSH_TARGET] [--ssh-config FILE] [--tls acme|internal]
         [--connect HOST:PORT] [--gates 2,4,5,6] [--teardown] [--teardown-only]

Without --domain, the installer's no-domain mode is tested: it picks
IP.sslip.io, and the gates use that name. Installs Veltic from scratch on SSH_TARGET (root, or a user with passwordless sudo),
completes first run, backs up, upgrades to the second bundle/version and rolls back,
then restores the backup onto a clean install on --restore-target (or, without one,
onto a clean reinstall of SSH_TARGET). Without an upgrade bundle/version, gate 6 is
skipped. Reruns first remove what an earlier run created on these hosts, and only
that (marked in /var/lib/veltic-gates); a host with any other Veltic install is refused.

--tls internal and --connect 127.0.0.1:18443 are for rehearsals on private VMs:
Caddy's own CA instead of Let's Encrypt, and HTTPS checks sent to a forwarded port.
--teardown removes everything this script created when it finishes; --teardown-only
does just that. Docker itself is left installed.

Optional model key for model-dependent steps (otherwise they are reported SKIP):
  VELTIC_GATES_MODEL_PROVIDER=fireworks|anthropic|openai|openrouter|google
  VELTIC_GATES_MODEL_KEY=...
Evidence is written to $VELTIC_GATES_DIR (default ~/.cache/veltic-gates/RUN).
USAGE
}

(($#)) || { usage; exit 2; }
case $1 in -h|--help) usage; exit 0 ;; -*) die 'The first argument is the SSH target.' ;; esac
target=$1
shift
while (($#)); do
  case $1 in
    --teardown) teardown_after=1; shift; continue ;;
    --teardown-only) teardown_only=1; shift; continue ;;
    -h|--help) usage; exit 0 ;;
  esac
  (($# >= 2)) || die "Missing value after $1"
  case $1 in
    --domain) domain=$2 ;; --email) email=$2 ;; --bundle) bundle=$(readlink -f -- "$2") ;;
    --upgrade-bundle) upgrade_bundle=$(readlink -f -- "$2") ;; --version) version=$2 ;;
    --upgrade-version) upgrade_version=$2 ;; --restore-target) restore_target=$2 ;;
    --ssh-config) ssh_config=$(readlink -f -- "$2") ;; --tls) tls=$2 ;; --connect) connect=$2 ;;
    --gates) gates=$2 ;;
    *) die "Unknown argument: $1" ;;
  esac
  shift 2
done
[[ -n "$email" || "$tls" == internal ]] || die '--email is required: Let'"'"'s Encrypt needs a contact address.'
email=${email:-admin@veltic-gates.test}
[[ "$tls" == acme || "$tls" == internal ]] || die '--tls must be acme or internal.'
[[ -z "$bundle" || -f "$bundle" ]] || die "Bundle not found: $bundle"
[[ -z "$upgrade_bundle" || -f "$upgrade_bundle" ]] || die "Upgrade bundle not found: $upgrade_bundle"
[[ -z "$bundle" || -z "$version" ]] || die 'Use --bundle or --version, not both.'
[[ -z "$upgrade_bundle" || -n "$bundle" ]] || die '--upgrade-bundle needs --bundle.'
[[ -z "$upgrade_version" || -z "$bundle" ]] || die '--upgrade-version needs --version.'
for tool in ssh curl node tar sha256sum; do command -v "$tool" >/dev/null || die "$tool is required on this machine."; done
want() { [[ ",$gates," == *",$1,"* ]]; }

run=${VELTIC_GATES_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/veltic-gates/$(date -u +%Y%m%dT%H%M%SZ)}
mkdir -p "$run"
chmod 0700 "$run"
summary="$run/summary"
: >"$summary"
log() { printf '%s\n' "$*" | tee -a "$run/log" >&2; }
result() {
  local line
  line=$(printf '%-4s gate %s %s' "$1" "$2" "$3")
  printf '%s\n' "$line" | tee -a "$summary" "$run/log"
  shift 3
  for line in "$@"; do printf '       %s\n' "$line" | tee -a "$summary" "$run/log"; done
}

ssh_base=(ssh -o BatchMode=yes -o ConnectTimeout=15)
[[ -z "$ssh_config" ]] || ssh_base+=(-F "$ssh_config")
declare -A elevate=()
connect_target() {
  local host=$1 uid
  uid=$("${ssh_base[@]}" "$host" 'id -u') || die "Cannot reach $host over SSH."
  if [[ "$uid" == 0 ]]; then elevate[$host]=''
  else
    "${ssh_base[@]}" "$host" 'sudo -n true' 2>/dev/null || die "$host needs root or passwordless sudo."
    elevate[$host]='sudo -n'
  fi
}
# Server-side helpers shared by every remote script.
read -r -d '' server_lib <<'LIB' || true
set -euo pipefail
dir=/opt/veltic
work=/var/lib/veltic-gates
compose() { docker compose --project-name veltic --env-file "$dir/.env" -f "$dir/docker-compose.yml" "$@"; }
env_value() { awk -F= -v key="$1" '$1 == key {sub(/^[^=]*=/, ""); print; exit}' "$dir/.env"; }
app_ready() { compose exec -T veltic node -e 'fetch("http://127.0.0.1:8787/health/ready").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))' >/dev/null 2>&1; }
wait_ready() { for ((i=0; i<120; i++)); do app_ready && return 0; sleep 2; done; return 1; }
memory() { free -m | awk '/^Mem:/ {printf "host %s MiB used of %s MiB, %s MiB available", $3, $2, $7}'; }
containers_memory() { docker stats --no-stream --format '{{.Name}}={{.MemUsage}}' | sed 's| / .*||' | sort | tr '\n' ' '; }
LIB
remote() {
  local host=$1 script=$2
  shift 2
  local arguments=''
  (($#)) && arguments=$(printf ' %q' "$@")
  # Run from a file: docker compose exec would otherwise read the rest of a piped script.
  printf '%s\n%s\n' "$server_lib" "$script" | "${ssh_base[@]}" "$host" \
    "${elevate[$host]} bash -c 'script=\$(mktemp); trap \"rm -f \$script\" EXIT; cat >\"\$script\"; bash \"\$script\" \"\$@\" </dev/null' veltic-gates$arguments"
}
upload() {
  local host=$1 source=$2 destination=$3 local_sum remote_sum
  local_sum=$(sha256sum "$source" | cut -d' ' -f1)
  remote_sum=$("${ssh_base[@]}" "$host" "${elevate[$host]} sh -c 'sha256sum $destination 2>/dev/null | cut -d\" \" -f1'" || true)
  [[ "$local_sum" == "$remote_sum" ]] && return 0
  "${ssh_base[@]}" "$host" "${elevate[$host]} sh -c 'umask 077; mkdir -p \$(dirname $destination); cat > $destination'" <"$source"
}

# Remove only what a previous run of this script created, recognised by its marker.
teardown() {
  remote "$1" '
    if [[ ! -f "$work/created" ]]; then
      if [[ -e "$dir" ]]; then printf "foreign\n"; exit 0; fi
      if command -v docker >/dev/null && [[ -n "$(docker ps -aq --filter label=com.docker.compose.project=veltic)" ]]; then printf "foreign\n"; exit 0; fi
      printf "clean\n"; exit 0
    fi
    if [[ -f "$dir/docker-compose.yml" && -f "$dir/.env" ]]; then compose down --volumes --remove-orphans >/dev/null 2>&1 || true; fi
    for id in $(docker ps -aq --filter "label=veltic.runner-instance='"$INSTANCE_RUNNER_ID"'"); do
      for volume in $(docker inspect -f "{{range .Mounts}}{{if eq .Type \"volume\"}}{{.Name}} {{end}}{{end}}" "$id"); do
        if [[ "$volume" == veltic-ws-* ]]; then printf "%s\n" "$volume" >>"$work/volumes"; fi
      done
      docker rm -f "$id" >/dev/null
    done
    [[ ! -f "$work/volumes" ]] || sort -u "$work/volumes" | xargs -r docker volume rm -f >/dev/null
    docker network ls -q --filter "label=veltic.runner-instance='"$INSTANCE_RUNNER_ID"'" | xargs -r docker network rm >/dev/null
    [[ ! -f "$work/images" ]] || sort -u "$work/images" | xargs -r docker image rm >/dev/null 2>&1 || true
    if [[ -L /usr/local/bin/veltic && "$(readlink /usr/local/bin/veltic)" == "$dir/veltic" ]]; then rm -f /usr/local/bin/veltic; fi
    rm -rf -- "$dir" "$work"
    printf "removed\n"
  '
}
prepare_host() {
  local host=$1 state
  connect_target "$host"
  if ! want 2; then
    remote "$host" '[[ -f "$work/created" && -f "$work/password" ]]' || die "$host has no installation from an earlier run; include gate 2."
    remote "$host" 'cat "$work/password"' >"$run/password"
    [[ -n "$domain" ]] || domain=$(remote "$host" 'env_value VELTIC_DOMAIN')
    [[ "$host" != "$target" ]] || fetch_ca "$host"
    log "Host $host: continuing with the installation from an earlier run"
    return 0
  fi
  state=$(teardown "$host")
  [[ "$state" != foreign ]] || die "$host already has a Veltic installation this script did not create. Use a fresh server."
  log "Host $host: $state"
}

https_check() {
  local url=$1 output=$2
  local -a options=(-sS --max-time 30 -o "$output" -w '%{http_code}')
  [[ -z "$connect" ]] || options+=(--connect-to "::$connect")
  [[ ! -f "$run/ca.crt" ]] || options+=(--cacert "$run/ca.crt")
  curl "${options[@]}" "$url"
}
fetch_ca() {
  [[ "$tls" == internal ]] || return 0
  remote "$1" 'for ((i=0; i<30; i++)); do compose exec -T caddy cat /data/caddy/pki/authorities/local/root.crt 2>/dev/null && exit 0; sleep 2; done; exit 1' >"$run/ca.crt"
}

# Runs deploy/gates/flow.mjs in the installed app image, against https://DOMAIN via Caddy on this host.
flow() {
  local host=$1 action=$2 setup_code=${3:-}
  upload "$host" "$root/deploy/gates/flow.mjs" /var/lib/veltic-gates/flow.mjs
  {
    printf 'GATE_ORIGIN=https://%s\nGATE_EMAIL=%s\nGATE_PASSWORD=%s\nGATE_SETUP_CODE=%s\n' "$domain" "$email" "$(<"$run/password")" "$setup_code"
    printf 'GATE_MODEL_PROVIDER=%s\nGATE_MODEL_KEY=%s\n' "${VELTIC_GATES_MODEL_PROVIDER:-}" "${VELTIC_GATES_MODEL_KEY:-}"
  } | "${ssh_base[@]}" "$host" "${elevate[$host]} sh -c 'umask 077; cat > /var/lib/veltic-gates/flow.env'"
  # flow.env holds the owner password and model key: never leave it on the server.
  remote "$host" '
    trap '\''rm -f "$work/flow.env"'\'' EXIT
    image=$(compose config --images | grep "/veltic:" | head -1)
    ca=()
    if [[ "$(env_value CADDY_GLOBAL_OPTIONS)" == local_certs ]]; then
      compose exec -T caddy cat /data/caddy/pki/authorities/local/root.crt >"$work/ca.crt"
      chmod 0644 "$work/ca.crt"
      ca=(-v "$work/ca.crt:/gate/ca.crt:ro" -e NODE_EXTRA_CA_CERTS=/gate/ca.crt)
    fi
    chmod 0644 "$work/flow.mjs"
    docker run --rm --network host --add-host "$(env_value VELTIC_DOMAIN):127.0.0.1" --env-file "$work/flow.env" \
      -v "$work/flow.mjs:/gate/flow.mjs:ro" "${ca[@]}" --entrypoint node "$image" /gate/flow.mjs "$1"
  ' "$action"
}
json() { node -e 'const v=JSON.parse(require("fs").readFileSync(0,"utf8")); const r=new Function("v","return ("+process.argv[1]+")")(v); process.stdout.write(typeof r==="string"?r:JSON.stringify(r))' "$2" <"$1"; }

# Facts a restore or upgrade must keep: account data via the API, Git refs, instance secrets.
snapshot() {
  local host=$1 name=$2
  flow "$host" snapshot >"$run/$name.json"
  remote "$host" '
    printf "refs="
    compose exec -T veltic sh -c '\''cd /data/git && for repository in $(find . -name "*.git" -type d -prune | sort); do git --git-dir="$repository" for-each-ref --format="%(objectname) %(refname)" | sed "s|^|$repository |"; done'\'' | tee "$work/refs" | sha256sum | cut -c1-16
    printf "refcount=%s\n" "$(wc -l <"$work/refs")"
    printf "secrets=%s\n" "$(compose exec -T veltic sha256sum /data/instance/secrets.json | cut -c1-16)"
    printf "version=%s\n" "$(env_value VELTIC_VERSION)"
  ' >"$run/$name.facts"
}
same_data() {
  local before=$1 after=$2 field
  for field in 'v.signedIn' 'v.organization' 'v.project && v.project.id' 'v.repositories'; do
    [[ "$(json "$run/$before.json" "$field")" == "$(json "$run/$after.json" "$field")" ]] || { printf 'differs: %s\n' "$field"; return 1; }
  done
  for field in refs refcount secrets; do
    [[ "$(grep "^$field=" "$run/$before.facts")" == "$(grep "^$field=" "$run/$after.facts")" ]] || { printf 'differs: %s\n' "$field"; return 1; }
  done
}
data_line() {
  printf 'owner %s, project "%s" (%s), %s repositories, %s Git refs (digest %s), secrets fingerprint %s' \
    "$(json "$run/$1.json" v.signedIn)" "$(json "$run/$1.json" 'v.project ? v.project.name : "none"')" \
    "$(json "$run/$1.json" 'v.project ? v.project.id : "none"')" "$(json "$run/$1.json" v.repositories.length)" \
    "$(grep ^refcount= "$run/$1.facts" | cut -d= -f2)" "$(grep ^refs= "$run/$1.facts" | cut -d= -f2)" \
    "$(grep ^secrets= "$run/$1.facts" | cut -d= -f2)"
}

# Installs one version from a bundle or the published release. Prints the elapsed seconds.
install_version() {
  local host=$1 source=$2 label=$3 install_tls=${4:-$tls} started status
  local -a arguments=(--email "$email" --yes)
  [[ -z "$domain" ]] || arguments+=(--domain "$domain")
  [[ "$install_tls" == acme ]] || arguments+=(--tls "$install_tls")
  remote "$host" 'mkdir -p "$work"; chmod 0700 "$work"; [[ -f "$work/created" ]] || { date -u +%FT%TZ >"$work/created"; command -v docker >/dev/null && echo yes >"$work/docker-preexisting" || echo no >"$work/docker-preexisting"; }'
  "${ssh_base[@]}" "$host" "${elevate[$host]} sh -c 'umask 077; cat > /var/lib/veltic-gates/password'" <"$run/password"
  if [[ -f "$source" ]]; then
    tar -xOf "$source" install.sh >"$run/install-$label.sh"
    tar -xOf "$source" manifest | awk -F= '$1 == "version" || $1 == "owner" {print $2}' | paste -sd' ' >"$run/manifest-$label"
    log "Uploading $(basename "$source") ($(du -h "$source" | cut -f1)) to $host..."
    upload "$host" "$source" "/var/lib/veltic-gates/$label.tar"
    read -r bundle_version bundle_owner <"$run/manifest-$label"
    remote "$host" 'for image in veltic veltic-runner veltic-sandbox; do printf "ghcr.io/%s/%s:%s\n" "$2" "$image" "$1" >>"$work/images"; done' "$bundle_version" "$bundle_owner"
    arguments+=(--bundle "/var/lib/veltic-gates/$label.tar")
  else
    curl -fsSL "https://raw.githubusercontent.com/veltic-dev/veltic/$source/install.sh" -o "$run/install-$label.sh"
    arguments+=(--version "$source")
  fi
  upload "$host" "$run/install-$label.sh" "/var/lib/veltic-gates/install-$label.sh"
  started=$(date +%s)
  set +e
  remote "$host" 'bash "$work/$1" "${@:2}"' "install-$label.sh" "${arguments[@]}" >"$run/install-$label-$host.log" 2>&1
  status=$?
  set -e
  printf '%s %s\n' "$status" "$(($(date +%s) - started))"
}

gate_install() {
  local host=$1 source=$2 status seconds
  read -r status seconds < <(install_version "$host" "$source" a)
  local preexisting
  preexisting=$(remote "$host" 'cat "$work/docker-preexisting"')
  if [[ "$status" == 0 ]] && grep -q 'Veltic is ready' "$run/install-a-$host.log"; then
    remote "$host" 'env_value VELTIC_DOMAIN' >"$run/domain"
    domain=$(<"$run/domain")
    fetch_ca "$host"
    result PASS 2 "install from scratch on $host in ${seconds}s" \
      "$(grep -m1 -E '^Bundle verified' "$run/install-a-$host.log" || echo 'published release')" \
      "$(grep -E '^(No domain given|DNS verified|TLS uses)' "$run/install-a-$host.log" | paste -sd' ' || true)" \
      "$(grep -m1 -E '^HTTPS verified' "$run/install-a-$host.log" || echo 'HTTPS check: see the install log')" \
      "Docker installed by the installer: $([[ "$preexisting" == no ]] && echo yes || echo 'no, already present')" \
      "$(remote "$host" 'compose ps --format "{{.Service}}={{.Status}}" | sort | paste -sd" "')" \
      "$(remote "$host" 'memory') at idle before setup" \
      "a coding agent following SELF_HOST.md unaided is not measured by this script"
    return 0
  fi
  result FAIL 2 "install on $host exited $status after ${seconds}s" "$(tail -5 "$run/install-a-$host.log" | tr '\n' ' ')"
  return 1
}

gate_first_run() {
  local host=$1 code health status workspace preview unknown
  status=$(https_check "https://$domain/health/ready" "$run/health.json" || true)
  health=$(<"$run/health.json")
  code=$(remote "$host" 'compose logs veltic 2>&1 | grep -o "enter this code: [A-Z0-9-]*" | tail -1 | awk "{print \$NF}"')
  if ! flow "$host" first-run "$code" >"$run/first-run.json" 2>"$run/first-run.err"; then
    result FAIL 4 'first-run flow failed' "$(tail -3 "$run/first-run.err" | tr '\n' ' ')"
    return 1
  fi
  local runner_status setup_after project
  runner_status=$(json "$run/first-run.json" 'v.runner.status + " (isolation " + v.runner.isolation + ", sandbox image " + String(v.runner.sandboxImageDigest).slice(0, 19) + ")"')
  setup_after=$(json "$run/first-run.json" v.setupPageAfter)
  project=$(json "$run/first-run.json" 'v.project.name + " " + v.project.id')
  workspace=$(json "$run/first-run.json" 'v.workspaceId || ""')
  local -a lines=(
    "public https://$domain/health/ready -> $status $health"
    "setup code read from the logs (not printed); claim, owner sign-in and setup completion succeeded; /setup afterwards -> $setup_after"
    "runner: $runner_status"
    "project created: $project, first workspace $workspace"
  )
  local ok=1
  [[ "$status" == 200 && "$health" == *'"ok":true'* ]] || ok=0
  [[ "$setup_after" == 404 ]] || ok=0
  [[ "$(json "$run/first-run.json" v.runner.status)" == connected ]] || ok=0
  if [[ -n "$workspace" ]]; then
    local containers
    containers=$(remote "$host" 'for ((i=0; i<90; i++)); do running=$(docker ps --filter "label=veltic.workspace=$1" --format "{{.Names}}" | sort | paste -sd" "); [[ " $running " == *" veltic-ws-${1: -12} "* ]] && break; sleep 4; done; printf "%s" "$running"' "$workspace")
    lines+=("workspace containers running on the runner: ${containers:-none}")
    [[ " $containers " == *" veltic-ws-${workspace: -12} "* ]] || ok=0
    sleep 20
    lines+=("memory with one workspace: $(remote "$host" 'memory'), $(remote "$host" 'containers_memory')")
    preview=$(https_check "https://$workspace.preview.$domain/" /dev/null 2>"$run/preview.err" || true)
    unknown=$(https_check "https://unknown-$RANDOM.preview.$domain/" /dev/null 2>"$run/unknown.err" || true)
    lines+=("preview https://WORKSPACE.preview.$domain/ -> HTTP $preview without a preview grant (000 means the TLS handshake failed); unknown preview host -> ${unknown:-000} ($(tr -d '\n' <"$run/unknown.err" | cut -c1-80))")
    [[ "$preview" =~ ^[1-5][0-9][0-9]$ ]] || ok=0
    [[ "$unknown" == 000 ]] || ok=0
  else
    lines+=('the project existed before this run, so workspace and preview checks were not repeated')
  fi
  if ((ok)); then result PASS 4 'first run' "${lines[@]}"; else result FAIL 4 'first run' "${lines[@]}"; fi
  if [[ "$(json "$run/first-run.json" 'v.modelKey ? v.modelKey.check : ""')" == ok ]]; then
    result INFO 4 "model key checked ($(json "$run/first-run.json" v.modelKey.provider)); the first agent runs on it" \
      'agent output and app preview content are not asserted by this script; open the workspace to watch it'
  elif [[ -n "${VELTIC_GATES_MODEL_KEY:-}" ]]; then
    result FAIL 4 "model key check: $(json "$run/first-run.json" 'v.modelKey ? v.modelKey.check + " " + v.modelKey.message : "not attempted"')"
  else
    result SKIP 4 'model-dependent steps: no VELTIC_GATES_MODEL_KEY; the first agent is Claude Code waiting for sign-in in its sandbox, so no agent output or app preview content'
  fi
  result MANUAL 4 'phone sign-in with a code, HTTPS preview of a running app, a second account cannot read the first one'"'"'s workspace'
  ((ok))
}

gate_backup() {
  local host=$1 path
  snapshot "$host" before
  path=$(remote "$host" 'veltic=$dir/veltic; "$veltic" backup 2>&1 | tee "$work/backup.log" | grep "^Backup complete:" | cut -d" " -f3')
  [[ -n "$path" ]] || { result FAIL 5 'backup failed' "$(remote "$host" 'tail -3 "$work/backup.log"')"; return 1; }
  "${ssh_base[@]}" "$host" "${elevate[$host]} tar -C $(printf %q "$path") -cf - ." >"$run/backup.tar"
  printf '%s\n' "$path" >"$run/backup-path"
  remote "$host" 'wait_ready'
  result PASS 5 "backup taken: $path ($(du -h "$run/backup.tar" | cut -f1), copied off the server)" "$(data_line before)"
}

gate_upgrade() {
  local host=$1 source=$2 status seconds expected_new expected_old ok=1
  expected_old=$(grep ^version= "$run/before.facts" | cut -d= -f2)
  read -r status seconds < <(install_version "$host" "$source" b)
  if [[ "$status" != 0 ]]; then
    result FAIL 6 "upgrade install exited $status after ${seconds}s" "$(tail -5 "$run/install-b-$host.log" | tr '\n' ' ')"
    return 1
  fi
  snapshot "$host" upgraded
  expected_new=$(grep ^version= "$run/upgraded.facts" | cut -d= -f2)
  local api_version
  api_version=$(json "$run/upgraded.json" v.version)
  local diff=''
  diff=$(same_data before upgraded) || ok=0
  [[ "$api_version" == "$expected_new" && "$expected_new" != "$expected_old" ]] || ok=0
  [[ "$(json "$run/upgraded.json" v.migrations)" == current ]] || ok=0
  local upgrade_status=PASS
  ((ok)) || upgrade_status=FAIL
  result "$upgrade_status" 6 "upgrade $expected_old -> $expected_new in ${seconds}s" \
    "API reports version $api_version, migrations $(json "$run/upgraded.json" v.migrations), runner $(json "$run/upgraded.json" v.runner.status)" \
    "$(data_line upgraded)${diff:+ ($diff)}" \
    "$(grep -m1 '^Backup complete' "$run/install-b-$host.log" || echo 'no pre-update backup line')"
  ((ok)) || return 1
  remote "$host" '"$dir/veltic" rollback --yes' >"$run/rollback-$host.log" 2>&1 || {
    result FAIL 6 'rollback failed' "$(tail -5 "$run/rollback-$host.log" | tr '\n' ' ')"
    return 1
  }
  remote "$host" 'wait_ready' || { result FAIL 6 'not ready after rollback'; return 1; }
  remote "$host" 'for ((i=0; i<60; i++)); do docker logs "$(compose ps -q runner)" 2>&1 | grep -q . && break; sleep 2; done' || true
  snapshot "$host" rolledback
  diff=$(same_data before rolledback) || ok=0
  api_version=$(json "$run/rolledback.json" v.version)
  [[ "$api_version" == "$expected_old" ]] || ok=0
  if ((ok)); then
    result PASS 6 "rollback $expected_new -> $expected_old" "API reports version $api_version, runner $(json "$run/rolledback.json" v.runner.status)" \
      "$(data_line rolledback)" "$(grep -m1 '^Backup complete' "$run/rollback-$host.log" || true)"
  else
    result FAIL 6 "rollback $expected_new -> $expected_old" "API reports version $api_version" "$(data_line rolledback)${diff:+ ($diff)}"
    return 1
  fi
}

gate_restore() {
  local host=$1 source=$2 status seconds ok=1 diff='' restore_tls=$tls
  # The domain points at the primary server, so a second server cannot pass the DNS check
  # or get a public certificate for it; it uses Caddy's own CA. Restore checks data, not TLS.
  [[ "$host" == "$target" ]] || restore_tls=internal
  read -r status seconds < <(install_version "$host" "$source" a "$restore_tls")
  [[ "$status" == 0 ]] || { result FAIL 5 "clean install for restore exited $status" "$(tail -5 "$run/install-a-$host.log" | tr '\n' ' ')"; return 1; }
  fetch_ca "$host"
  upload "$host" "$run/backup.tar" /var/lib/veltic-gates/backup.tar
  remote "$host" '
    target="$dir/backups/restored-$(date -u +%Y%m%dT%H%M%SZ)"
    mkdir -p "$target" && tar -C "$target" -xf "$work/backup.tar"
    "$dir/veltic" restore "$target" --yes
    compose up -d
    wait_ready
  ' >"$run/restore-$host.log" 2>&1 || { result FAIL 5 "restore on $host failed" "$(tail -5 "$run/restore-$host.log" | tr '\n' ' ')"; return 1; }
  remote "$host" 'for ((i=0; i<60; i++)); do compose logs runner 2>&1 | grep -qi connect && break; sleep 2; done' || true
  snapshot "$host" restored
  diff=$(same_data before restored) || ok=0
  [[ "$(json "$run/restored.json" v.setupPage)" == 404 ]] || ok=0
  local lines=(
    "clean install on $host in ${seconds}s (TLS $restore_tls), then veltic restore"
    "owner signs in with the original password; /setup -> $(json "$run/restored.json" v.setupPage); runner $(json "$run/restored.json" v.runner.status)"
    "$(data_line restored)${diff:+ ($diff)}"
    'workspace volumes are not in the instance archive; restoring a workspace from its own backup is not checked here'
  )
  if ((ok)); then result PASS 5 "restore onto a clean install" "${lines[@]}"; else result FAIL 5 'restore onto a clean install' "${lines[@]}"; fi
  ((ok))
}

run_gate() { set +e; (set -e; "$@"); local status=$?; set -e; return "$status"; }

hosts=("$target")
[[ -z "$restore_target" || "$restore_target" == "$target" ]] || hosts+=("$restore_target")
if ((teardown_only)); then
  for host in "${hosts[@]}"; do connect_target "$host"; log "Host $host: $(teardown "$host")"; done
  exit 0
fi
if want 2 || want 5; then [[ -n "$bundle" || -n "$version" ]] || die 'Give --bundle FILE or --version TAG.'; fi
source_a=${bundle:-$version}
source_b=${upgrade_bundle:-$upgrade_version}
od -An -N18 -tx1 /dev/urandom | tr -d ' \n' >"$run/password"
chmod 0600 "$run/password"
log "Evidence: $run"
for host in "${hosts[@]}"; do prepare_host "$host"; done

failed=0
if want 2; then run_gate gate_install "$target" "$source_a" || { failed=1; result 'STOP' - 'install failed; later gates not run'; }; fi
[[ ! -s "$run/domain" ]] || domain=$(<"$run/domain")
if ((failed == 0)) && want 4; then run_gate gate_first_run "$target" || failed=1; fi
if ((failed == 0)) && want 5; then run_gate gate_backup "$target" || failed=1; fi
if ((failed == 0)) && want 6; then
  if [[ -n "$source_b" ]]; then run_gate gate_upgrade "$target" "$source_b" || failed=1
  else result SKIP 6 'upgrade and rollback: no --upgrade-bundle or --upgrade-version given'
  fi
fi
if ((failed == 0)) && want 5; then
  restore_host=${restore_target:-$target}
  if [[ "$restore_host" == "$target" ]]; then
    log "No --restore-target: removing this run's installation from $target for a clean reinstall."
    teardown "$target" >/dev/null
  fi
  run_gate gate_restore "$restore_host" "$source_a" || failed=1
fi
result MANUAL 3 'Coolify template: follow the Coolify checklist in SELF_HOST.md on a Coolify host'
if ((teardown_after)); then for host in "${hosts[@]}"; do log "Host $host: $(teardown "$host")"; done; fi
printf '\nSummary (%s):\n' "$run"
grep -E '^(PASS|FAIL|SKIP|INFO|MANUAL|STOP)' "$summary"
exit "$failed"
