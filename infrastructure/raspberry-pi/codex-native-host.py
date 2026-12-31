#!/usr/bin/env python3
"""Relay one validated DevPilot workspace request to an isolated Codex worker."""

import argparse
import asyncio
import os
from pathlib import Path
import re
import signal
import socket
import stat
import struct
import uuid


WORKSPACE_ID = re.compile(rb"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\n")


def workspace_path(projects, workspace_id, uid, gid):
    slot = projects / ".worktrees" / workspace_id
    candidates = (projects / workspace_id, slot / workspace_id)
    matches = []
    for path in candidates:
        if not path.exists():
            continue
        metadata = path.lstat()
        if path.resolve(strict=True) != path or not stat.S_ISDIR(metadata.st_mode):
            raise ValueError("Invalid workspace path")
        if (metadata.st_uid, metadata.st_gid) != (uid, gid):
            raise ValueError("Invalid workspace owner")
        matches.append(path)
    if len(matches) != 1:
        raise ValueError("Workspace missing or ambiguous")
    return matches[0]


async def relay(source, target):
    while chunk := await source.read(65536):
        target.write(chunk)
        await target.drain()


async def serve(settings):
    busy = False

    async def handle(reader, writer):
        nonlocal busy
        task = None
        streams = ()
        unit = f"devpilot-native-{uuid.uuid4().hex}.service"
        accepted = False
        try:
            peer = writer.get_extra_info("socket")
            _, uid, _ = struct.unpack("3i", peer.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
            if uid != settings.peer_uid or busy:
                return
            line = await asyncio.wait_for(reader.readuntil(b"\n"), timeout=3)
            if not WORKSPACE_ID.fullmatch(line):
                return
            if busy:
                return
            busy = accepted = True
            workspace_id = line[:-1].decode("ascii")
            workspace = workspace_path(settings.projects, workspace_id, settings.uid, settings.gid)
            state = settings.state / workspace_id
            mounted = "/run/devpilot-native-worker"
            provision = await asyncio.create_subprocess_exec(
                "sudo", "-n", "/usr/bin/install", "-d", "-m", "0700",
                "-o", str(settings.uid), "-g", str(settings.gid), "--", str(state),
            )
            if await provision.wait():
                raise RuntimeError("Could not provision workspace state")
            properties = [
                "NoNewPrivileges=yes", "CapabilityBoundingSet=CAP_SETUID CAP_SETGID CAP_SETPCAP",
                "ProtectHome=tmpfs", "ProtectSystem=strict", "PrivateNetwork=yes",
                "TemporaryFileSystem=/tmp:rw,nosuid,nodev,mode=1777",
                "MemoryMax=512M", "CPUQuota=100%", "TasksMax=96", "RuntimeMaxSec=900", "TimeoutStopSec=5",
                f"BindPaths={workspace}:{workspace} {state}:{mounted}/state",
                f"ReadWritePaths={workspace} {mounted}/state",
                f"BindReadOnlyPaths={settings.binary}:{mounted}/codex {settings.config}:{mounted}/state/config.toml",
            ]
            if settings.code_mode_host:
                properties.append(f"BindReadOnlyPaths={settings.code_mode_host}:{mounted}/codex-code-mode-host")
            if settings.network_namespace:
                properties.append(f"NetworkNamespacePath={settings.network_namespace}")
            task = await asyncio.create_subprocess_exec(
                "sudo", "-n", "/usr/bin/systemd-run", "--quiet", "--wait", "--pipe", "--collect",
                f"--unit={unit}", *(f"--property={item}" for item in properties),
                f"--setenv=HOME={mounted}/state", f"--setenv=CODEX_HOME={mounted}/state",
                "--setenv=DEVPILOT_GATEWAY_MARKER=devpilot-local",
                "/usr/bin/setpriv", f"--reuid={settings.uid}", f"--regid={settings.gid}",
                "--clear-groups", "--inh-caps=-all", "--ambient-caps=-all",
                "--bounding-set=-all", "--no-new-privs",
                "/bin/sh", "-ec", 'cd "$1"; shift; exec "$@"', "devpilot-worker",
                str(workspace), f"{mounted}/codex", "app-server", "--listen", "stdio://",
                stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
            )
            streams = (
                asyncio.create_task(relay(reader, task.stdin)),
                asyncio.create_task(relay(task.stdout, writer)),
            )
            done, _ = await asyncio.wait(streams, return_when=asyncio.FIRST_COMPLETED)
            for stream in done:
                stream.result()
        except (OSError, EOFError, ValueError, RuntimeError, asyncio.TimeoutError, asyncio.LimitOverrunError) as error:
            print(f"Native worker request ended: {type(error).__name__}", flush=True)
        finally:
            for stream in streams:
                stream.cancel()
            await asyncio.gather(*streams, return_exceptions=True)
            if task is not None:
                task.stdin.close()
                if task.returncode is None:
                    try:
                        await asyncio.wait_for(task.wait(), timeout=1)
                    except asyncio.TimeoutError:
                        stop = await asyncio.create_subprocess_exec(
                            "sudo", "-n", "/usr/bin/systemctl", "stop", unit,
                            stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL,
                        )
                        await stop.wait()
                        await task.wait()
            if accepted:
                busy = False
            writer.close()
            try:
                await writer.wait_closed()
            except OSError:
                pass

    handlers = set()
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for signum in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(signum, stop.set)

    def accept(reader, writer):
        handler = asyncio.create_task(handle(reader, writer))
        handlers.add(handler)
        handler.add_done_callback(handlers.discard)

    os.umask(0o077)
    server = await asyncio.start_unix_server(accept, path=settings.socket, limit=64)
    try:
        if os.geteuid() == 0:
            os.chown(settings.socket, settings.peer_uid, -1)
        await stop.wait()
    finally:
        server.close()
        for handler in handlers:
            handler.cancel()
        await asyncio.gather(*handlers, return_exceptions=True)
        await server.wait_closed()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("socket", "projects", "state", "binary", "config", "network-namespace"):
        parser.add_argument(f"--{name}", type=Path, required=name != "network-namespace")
    parser.add_argument("--code-mode-host", type=Path)
    for name in ("uid", "gid", "peer-uid"):
        parser.add_argument(f"--{name}", type=int, required=True)
    settings = parser.parse_args()
    paths = ["projects", "state", "binary", "config"]
    if settings.code_mode_host:
        paths.append("code_mode_host")
    for item in paths:
        path = getattr(settings, item)
        if path.resolve(strict=True) != path or re.search(r"[\s:%\\]", str(path)):
            parser.error(f"--{item} must be a canonical path without systemd path separators")
    if min(settings.uid, settings.gid, settings.peer_uid) < 1:
        parser.error("Root identities are not allowed")
    asyncio.run(serve(settings))


if __name__ == "__main__":
    main()
