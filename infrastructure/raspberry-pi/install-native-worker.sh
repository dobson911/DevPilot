#!/usr/bin/env bash
set -euo pipefail

usage() {
  printf 'Usage: %s --check|--install INSTANCE COMPOSE_PROJECT PROJECTS_DIR HOST_WORKER_UID HOST_WORKER_GID\n' "$0"
}

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

if [[ "${1:-}" == --help ]]; then usage; exit 0; fi
if [[ $# != 6 || ( "$1" != --check && "$1" != --install ) ]]; then usage >&2; exit 2; fi

mode=$1
instance=$2
compose_project=$3
projects=$4
worker_uid=$5
worker_gid=$6
peer_uid=$(id -u)
peer_user=$(id -un)
docker_socket="/run/user/$peer_uid/docker.sock"
root="/var/lib/devpilot-native/$instance"
net_unit="devpilot-native-$instance-net.service"
gateway_unit="devpilot-native-$instance-gateway.service"
host_unit="devpilot-native-$instance-host.service"
namespace="devpilot-native-$instance"

[[ "$(uname -m)" == aarch64 ]] || fail 'This installer requires ARM64.'
[[ "$instance" =~ ^[a-z0-9][a-z0-9-]{0,23}$ ]] || fail 'Use an instance name of 1–24 lowercase letters, digits or hyphens.'
[[ "$compose_project" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || fail 'Invalid Compose project.'
[[ "$projects" =~ ^(/[a-zA-Z0-9_.-]+)+$ && -d "$projects" && "$(realpath "$projects")" == "$projects" ]] ||
  fail 'Use the canonical absolute path to the comparison database projects directory.'
[[ $peer_uid != 0 && "$peer_user" =~ ^[a-z_][a-z0-9_-]*$ ]] || fail 'Run as the account that owns rootless Docker.'
[[ "$worker_uid" =~ ^[1-9][0-9]{0,9}$ && "$worker_gid" =~ ^[1-9][0-9]{0,9}$ && "$worker_uid" != "$peer_uid" ]] ||
  fail 'Supply the mapped non-root workspace UID and GID, with a different UID from the gateway account.'
[[ -S "$docker_socket" ]] || fail 'Rootless Docker socket is missing.'
[[ -r /sys/fs/cgroup/cgroup.controllers ]] &&
  grep -qw memory /sys/fs/cgroup/cgroup.controllers || fail 'The memory controller must be available.'

docker_cli=(docker --host "unix://$docker_socket")
"${docker_cli[@]}" info --format '{{range .SecurityOptions}}{{println .}}{{end}}' |
  grep -qx 'name=rootless' || fail 'The Docker daemon must be rootless.'

find_service() {
  local result
  result=$("${docker_cli[@]}" ps --filter "label=com.docker.compose.project=$compose_project" \
    --filter "label=com.docker.compose.service=$1" --format '{{.Names}}')
  [[ "$result" =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]+$ ]] || fail "Expected one running $1 container in $compose_project."
  printf '%s\n' "$result"
}

backend=$(find_service backend)
gateway=$(find_service model-gateway)
[[ "$("${docker_cli[@]}" inspect --format '{{.Config.User}}' "$backend")" == 0:0 ]] ||
  fail 'The backend must use the existing rootless Compose Codex profile.'
[[ "$("${docker_cli[@]}" exec "$backend" printenv DEVPILOT_CHATGPT_PLAN)" == 1 ]] ||
  fail 'The comparison backend is not configured for the ChatGPT subscription.'
[[ "$("${docker_cli[@]}" exec "$backend" printenv DEVPILOT_DATA_DIR)/projects" == "$projects" ]] ||
  fail 'The projects directory does not match the backend data mount.'
model=$("${docker_cli[@]}" exec "$gateway" printenv DEVPILOT_CHATGPT_PLAN_MODEL)
[[ "$model" =~ ^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$ ]] || fail 'The gateway does not declare a valid subscription model.'

pid=$("${docker_cli[@]}" inspect --format '{{.State.Pid}}' "$backend")
map_identity() {
  awk -v id="$1" '$1 <= id && id - $1 < $3 { print $2 + id - $1; found = 1; exit } END { if (!found) exit 1 }' "$2"
}
container_uid=$("${docker_cli[@]}" exec "$backend" printenv DEVPILOT_PROJECT_UID)
container_gid=$("${docker_cli[@]}" exec "$backend" printenv DEVPILOT_PROJECT_GID)
[[ "$container_uid" =~ ^[1-9][0-9]*$ && "$container_gid" =~ ^[1-9][0-9]*$ ]] ||
  fail 'The project UID and GID in the backend must be non-root.'
[[ "$(map_identity "$container_uid" "/proc/$pid/uid_map")" == "$worker_uid" &&
   "$(map_identity "$container_gid" "/proc/$pid/gid_map")" == "$worker_gid" ]] ||
  fail 'The requested worker IDs do not match the rootless backend mapping.'

source_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
stage=$(mktemp -d)
image_container=
cleanup() {
  if [[ -n "$image_container" ]]; then "${docker_cli[@]}" rm "$image_container" >/dev/null 2>&1 || true; fi
  rm -f -- "$stage"/{"$net_unit","$gateway_unit","$host_unit",config.toml,codex,codex-code-mode-host}
  rmdir -- "$stage"
}
trap cleanup EXIT

image=$("${docker_cli[@]}" image inspect --format '{{.Id}}' devpilot-codex:local)
[[ "$("${docker_cli[@]}" run --rm --network none --entrypoint codex "$image" --version)" == 'codex-cli 0.180.0' ]] ||
  fail 'Build the pinned ARM64 Codex 0.180.0 runtime image first.'
image_container=$("${docker_cli[@]}" create --network none "$image" true)
vendor=/usr/local/lib/node_modules/@openai/codex/node_modules/@openai/codex-linux-arm64/vendor/aarch64-unknown-linux-musl/bin
for tool in codex codex-code-mode-host; do
  "${docker_cli[@]}" cp "$image_container:$vendor/$tool" "$stage/$tool"
  [[ -s "$stage/$tool" ]] || fail "Missing $tool in the Codex image."
done

cat > "$stage/config.toml" <<EOF
model = "$model"
model_provider = "devpilot_plan"

[analytics]
enabled = false

[model_providers.devpilot_plan]
name = "DevPilot ChatGPT subscription gateway"
base_url = "http://127.0.0.1:8080/v1"
env_key = "DEVPILOT_GATEWAY_MARKER"
wire_api = "responses"
supports_websockets = false
request_max_retries = 0
stream_max_retries = 0
EOF

cat > "$stage/$net_unit" <<EOF
[Unit]
Description=Private network for DevPilot native worker ($instance)

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/bin/ip netns add $namespace
ExecStart=/usr/bin/ip -n $namespace link set lo up
ExecStop=/usr/bin/ip netns del $namespace
EOF

cat > "$stage/$gateway_unit" <<EOF
[Unit]
Description=Private DevPilot subscription gateway relay ($instance)
Requires=$net_unit
After=$net_unit user@$peer_uid.service
Wants=user@$peer_uid.service

[Service]
User=$peer_user
NoNewPrivileges=yes
NetworkNamespacePath=/run/netns/$namespace
ExecStart=/usr/bin/python3 $root/codex-native-gateway.py $docker_socket $gateway
ExecStartPost=/usr/bin/curl --noproxy * --silent --fail --retry 30 --retry-all-errors --retry-delay 1 --max-time 2 --output /dev/null http://127.0.0.1:8080/v1/models
TimeoutStartSec=115
EOF

cat > "$stage/$host_unit" <<EOF
[Unit]
Description=DevPilot native Codex host ($instance)
Requires=$gateway_unit
After=$gateway_unit
RequiresMountsFor=$projects

[Service]
ExecStart=/usr/bin/python3 $root/codex-native-host.py --socket $root/socket/worker.sock --projects $projects --state $root/state --binary $root/codex --code-mode-host $root/codex-code-mode-host --config $root/config.toml --uid $worker_uid --gid $worker_gid --peer-uid $peer_uid --network-namespace /run/netns/$namespace

[Install]
WantedBy=multi-user.target
EOF

systemd-analyze verify "$stage/$net_unit" "$stage/$gateway_unit" "$stage/$host_unit"
printf 'PASS: Compose instance, UID/GID mapping, pinned ARM64 binaries and systemd units verified.\n'
if [[ "$mode" == --check ]]; then exit 0; fi

sudo -v
sudo test ! -L /var/lib/devpilot-native || fail 'Unexpected symlink for installation base.'
[[ ! -e "$root" && ! -L "$root" ]] || fail 'The instance directory already exists. Choose a new instance name.'
for unit in "$net_unit" "$gateway_unit" "$host_unit"; do
  [[ ! -e "/etc/systemd/system/$unit" && ! -L "/etc/systemd/system/$unit" ]] ||
    fail "Unit already exists: $unit"
done
sudo install -d -o root -g root -m 0755 /var/lib/devpilot-native
sudo mkdir -m 0755 -- "$root"
sudo install -d -o root -g root -m 0711 "$root/socket"
sudo install -d -o root -g root -m 0700 "$root/state"
sudo install -m 0644 "$source_dir"/{codex-native-host.py,codex-native-gateway.py} "$stage/config.toml" "$root/"
sudo install -m 0755 "$stage"/{codex,codex-code-mode-host} "$source_dir/../docker/codex-native-launcher.mjs" "$root/"
sudo install -m 0644 "$stage/$net_unit" "$stage/$gateway_unit" "$stage/$host_unit" /etc/systemd/system/
sudo systemctl daemon-reload
if ! sudo systemctl enable --now "$host_unit"; then
  sudo systemctl disable --now "$host_unit" || true
  sudo systemctl stop "$gateway_unit" "$net_unit" || true
  fail "Startup failed. Inspect the journal for $host_unit and $gateway_unit."
fi
for unit in "$host_unit" "$gateway_unit" "$net_unit"; do systemctl is-active --quiet "$unit"; done
for attempt in {1..20}; do
  [[ ! -S "$root/socket/worker.sock" ]] || break
  sleep 0.25
done
[[ -S "$root/socket/worker.sock" ]] || fail 'The native worker socket did not appear.'

printf 'export DEVPILOT_NATIVE_SOCKET_DIR=%q\n' "$root/socket"
printf 'export DEVPILOT_NATIVE_LAUNCHER=%q\n' "$root/codex-native-launcher.mjs"
printf 'PASS: DevPilot native worker installed and enabled for %s.\n' "$instance"
