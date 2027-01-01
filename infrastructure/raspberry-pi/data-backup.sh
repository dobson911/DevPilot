#!/usr/bin/env bash
set -euo pipefail
umask 077

usage() {
  printf '%s\n' 'Usage: data-backup.sh backup <source directory> <archive.age> <public recipient file>' \
    '       data-backup.sh verify <archive.age> <identity file>' \
    '       data-backup.sh restore <archive.age> <new directory> <identity file>' >&2
  exit 2
}

need_space() {
  local parent=$1 required=$2 available
  available=$(df -PB1 -- "$parent" | awk 'END {print $4}')
  [[ $available =~ ^[0-9]+$ && $available -ge $required ]] ||
    { printf 'FAIL: insufficient free space\n' >&2; exit 1; }
}

inspect_archive() {
  age --decrypt -i "$identity" -- "$archive" | python3 -c '
import posixpath
import sys
import tarfile

total = 0
with tarfile.open(fileobj=sys.stdin.buffer, mode="r|gz") as archive:
    for member in archive:
        path = posixpath.normpath(member.name)
        if path.startswith("/") or path == ".." or path.startswith("../"):
            raise SystemExit("FAIL: archive member escapes destination")
        if not (member.isfile() or member.isdir() or member.issym() or member.islnk()):
            raise SystemExit("FAIL: unsupported archive member")
        if member.issym() or member.islnk():
            base = posixpath.dirname(path) if member.issym() else ""
            link = posixpath.normpath(posixpath.join(base, member.linkname))
            if link.startswith("/") or link == ".." or link.startswith("../"):
                raise SystemExit("FAIL: archive link escapes destination")
        total += member.size + 4096
    sys.stdin.buffer.read()
print(total)
'
}

[[ $# -ge 1 ]] || usage
operation=$1
shift
case "$operation" in
  backup)
    temporary=
    status_file=
    if [[ "${DEVPILOT_RECORD_BACKUP_STATUS:-0}" == 1 && -d "${1:-}" ]]; then
      status_file="$(realpath -- "$1")/backup-status.json"
      [[ $status_file != /backup-status.json ]] || usage
    fi
    finish_backup() {
      local result=$1 state stage
      if [[ -n $temporary ]]; then rm -f -- "$temporary" || true; fi
      if [[ -n $status_file ]]; then
        state=failed
        if [[ $result == 0 ]]; then state=success; fi
        if stage=$(mktemp --tmpdir="$(dirname -- "$status_file")" .devpilot-backup-status.XXXXXX); then
          if ! printf '{"state":"%s","finishedAt":"%s"}\n' "$state" "$(date -u +%FT%TZ)" >"$stage" ||
             ! mv -fT -- "$stage" "$status_file"; then
            rm -f -- "$stage" || true
            printf '%s\n' 'WARN: backup status could not be recorded' >&2
          fi
        else
          printf '%s\n' 'WARN: backup status could not be recorded' >&2
        fi
      fi
      exit "$result"
    }
    trap 'finish_backup "$?"' EXIT
    [[ $# == 3 && -d $1 && -r $3 ]] || usage
    source_path=$(realpath -- "$1")
    archive=$(realpath -m -- "$2")
    recipient_file=$(realpath -- "$3")
    [[ ! -e $archive && $source_path != / && $archive != "$source_path/"* ]] ||
      { printf 'FAIL: archive must be new and outside the source\n' >&2; exit 1; }
    parent=$(dirname -- "$archive")
    bytes=$(du -sb -- "$source_path" | cut -f1)
    need_space "$parent" "$((bytes + 64 * 1024 * 1024))"
    temporary=$(mktemp --tmpdir="$parent" .devpilot-encrypted.XXXXXX)
    tar -czf - -C "$source_path" . | age --encrypt -R "$recipient_file" > "$temporary"
    ln -- "$temporary" "$archive"
    printf 'PASS: encrypted archive created\n'
    ;;
  verify|restore)
    if [[ $operation == verify ]]; then
      [[ $# == 2 ]] || usage
      identity=$2
    else
      [[ $# == 3 ]] || usage
      identity=$3
    fi
    archive=$(realpath -- "$1")
    [[ -f $archive && -r $identity ]] || usage
    size=$(inspect_archive)
    if [[ $operation == verify ]]; then
      printf 'PASS: archive authentication and structure verified\n'
      exit 0
    fi
    target=$(realpath -m -- "$2")
    [[ ! -e $target && ! -L $2 ]] || { printf 'FAIL: restore target must be new\n' >&2; exit 1; }
    parent=$(dirname -- "$target")
    need_space "$parent" "$((size + 64 * 1024 * 1024))"
    staging=$(mktemp -d --tmpdir="$parent" .devpilot-restore.XXXXXX)
    trap 'if [[ -d $staging ]]; then rm -rf -- "$staging"; fi' EXIT
    age --decrypt -i "$identity" -- "$archive" | tar -xzf - --no-same-owner --no-same-permissions -C "$staging"
    chmod 0700 "$staging"
    mv -T --no-clobber -- "$staging" "$target"
    [[ ! -e $staging ]] || { printf 'FAIL: restore target was created concurrently\n' >&2; exit 1; }
    printf 'PASS: restored into isolated target\n'
    ;;
  *) usage ;;
esac
