#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 3 || $# -gt 4 ]]; then
  printf 'Usage: %s <commit> <data path> <private HTTPS origin> [update|uninstall]\n' "$0" >&2
  exit 2
fi
expected=$1
data=$2
origin=$3
operation=${4:-update}
[[ $expected =~ ^[0-9a-f]{40}$ && $data == /* && $data != / ]]
[[ $origin =~ ^https://[a-zA-Z0-9.-]+\.ts\.net(:[1-9][0-9]{0,4})?$ ]]
[[ $operation == update || $operation == uninstall ]]

repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)
[[ $(git -C "$repo" rev-parse HEAD) == "$expected" ]] ||
  { printf 'FAIL: checkout SHA differs from expected\n' >&2; exit 1; }
[[ -z $(git -C "$repo" status --porcelain --untracked-files=no) ]] ||
  { printf 'FAIL: tracked checkout files differ from the pinned commit\n' >&2; exit 1; }
[[ $(uname -m) == aarch64 ]] || { printf 'FAIL: ARM64 required\n' >&2; exit 1; }
[[ $(docker context show) == rootless ]] || { printf 'FAIL: rootless Docker context required\n' >&2; exit 1; }
docker info --format '{{json .SecurityOptions}}' | grep -q rootless
docker compose version
tailscale status --peers=false >/dev/null
[[ -d $data && ! -L $data ]] || { printf 'FAIL: data path must be an existing directory\n' >&2; exit 1; }

free_kib=$(df -Pk -- "$data" | awk 'END {print $4}')
free_inodes=$(df -Pi -- "$data" | awk 'END {print $4}')
[[ $free_kib =~ ^[0-9]+$ && $free_kib -ge 3145728 && $free_inodes =~ ^[0-9]+$ && $free_inodes -ge 10000 ]] ||
  { printf 'FAIL: reserve at least 3 GiB and 10000 inodes\n' >&2; exit 1; }

printf 'PASS: ARM64, rootless Docker, Tailscale, pinned checkout and storage\n'
printf 'Commit: %s\nStorage: %s KiB, %s free inodes\n' "$expected" "$free_kib" "$free_inodes"
if [[ $operation == update ]]; then
  printf '%s\n' 'Dry-run: build pinned checkout, wait for active jobs, stop stack, verify backup, start update, verify local and private HTTPS health.'
else
  printf '%s\n' 'Dry-run: drain and stop the named Compose project and remove its Tailscale Serve route. Preserve data, backups, keys and images.'
fi
