#!/usr/bin/env bash
set -euo pipefail
umask 077

usage() {
  printf '%s\n' 'Usage: release-artifact.sh create <new directory> <git SHA> <image tag> ...' \
    '       release-artifact.sh verify <directory> <git SHA> <manifest SHA256>' \
    '       release-artifact.sh installed <directory> <git SHA> <manifest SHA256>' >&2
  exit 2
}

fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }
image_tag='^[a-z0-9][a-z0-9./_-]*:[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$'
image_id='^sha256:[a-f0-9]{64}$'
[[ $# -ge 4 && $3 =~ ^[a-f0-9]{40}$ ]] || usage
operation=$1
directory=$(realpath -m -- "$2")
commit=$3
shift 3

case "$operation" in
  create)
    [[ $(uname -m) == aarch64 ]] || fail 'ARM64 builder required'
    [[ -n "$directory" && "$directory" != / && ! -e "$directory" ]] || fail 'Artifact directory must be new'
    repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)
    [[ $(git -C "$repo" rev-parse HEAD) == "$commit" ]] || fail 'Checkout does not match the requested commit'
    [[ -z $(git -C "$repo" status --porcelain --untracked-files=no) ]] || fail 'Checkout has tracked changes'
    parent=$(dirname -- "$directory")
    staging=$(mktemp -d --tmpdir="$parent" .devpilot-release.XXXXXX)
    trap 'rm -f -- "$staging/images.txt" "$staging/images.tar.gz" "$staging/manifest.txt"; rmdir -- "$staging"' EXIT

    bytes=0
    for ref in "$@"; do
      [[ $ref =~ $image_tag ]] || fail "An explicit image tag is required: $ref"
      metadata=$(docker image inspect --format '{{.Os}} {{.Architecture}} {{.Id}} {{.Size}}' -- "$ref")
      read -r os architecture id size <<< "$metadata"
      [[ $os == linux && $architecture == arm64 && $id =~ $image_id && $size =~ ^[0-9]+$ ]] ||
        fail "Image is not Linux ARM64: $ref"
      printf '%s %s\n' "$ref" "$id" >> "$staging/images.txt"
      bytes=$((bytes + size))
    done
    available=$(df -PB1 -- "$parent" | awk 'END {print $4}')
    [[ $available =~ ^[0-9]+$ && $available -ge $((bytes + 67108864)) ]] || fail 'Insufficient space for artifact'
    docker image save "$@" | gzip -1 > "$staging/images.tar.gz"

    while read -r ref id; do
      [[ $(docker image inspect --format '{{.Id}}' -- "$ref") == "$id" ]] || fail "Tag changed during export: $ref"
    done < "$staging/images.txt"
    (
      cd -- "$staging"
      printf 'commit %s\nplatform linux/arm64\n' "$commit"
      sha256sum -- images.txt images.tar.gz
    ) > "$staging/manifest.txt"
    mv -T --no-clobber -- "$staging" "$directory"
    [[ ! -e "$staging" ]] || fail 'Artifact directory appeared during export'
    trap - EXIT
    printf 'Manifest SHA256: %s\n' "$(sha256sum -- "$directory/manifest.txt" | cut -d' ' -f1)"
    ;;
  verify|installed)
    [[ $# == 1 && $1 =~ ^[a-f0-9]{64}$ ]] || usage
    cd -- "$directory"
    [[ $(sha256sum -- manifest.txt | cut -d' ' -f1) == "$1" ]] || fail 'Manifest checksum does not match the release record'
    mapfile -t manifest < manifest.txt
    [[ ${#manifest[@]} == 4 && "${manifest[0]}" == "commit $commit" && "${manifest[1]}" == 'platform linux/arm64' ]] ||
      fail 'Manifest commit or architecture mismatch'
    [[ "${manifest[2]}" =~ ^[a-f0-9]{64}[[:space:]][[:space:]]images\.txt$ &&
       "${manifest[3]}" =~ ^[a-f0-9]{64}[[:space:]][[:space:]]images\.tar\.gz$ ]] || fail 'Invalid manifest'
    printf '%s\n' "${manifest[@]:2}" | sha256sum --check --strict
    if [[ $operation == installed ]]; then
      while read -r ref id extra; do
        [[ $ref =~ $image_tag && $id =~ $image_id && -z $extra ]] || fail 'Invalid image index'
        [[ $(docker image inspect --format '{{.Os}} {{.Architecture}} {{.Id}}' -- "$ref") == "linux arm64 $id" ]] ||
          fail "Installed image differs from the release record: $ref"
      done < images.txt
    fi
    printf 'PASS: release artifact matches the supplied SHA256 and commit %s\n' "$commit"
    ;;
  *) usage ;;
esac
