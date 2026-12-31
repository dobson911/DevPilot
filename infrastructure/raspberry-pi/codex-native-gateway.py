#!/usr/bin/env python3
"""Relay the private worker's loopback connection to the Abo gateway container."""

import argparse
import asyncio
from contextlib import suppress


GATEWAY_CONNECTION = """
const socket = require('node:net').connect(8080, '127.0.0.1')
process.stdin.pipe(socket)
socket.pipe(process.stdout)
socket.on('error', () => process.exit(1))
"""


async def copy(source, destination):
    while chunk := await source.read(65536):
        destination.write(chunk)
        await destination.drain()
    if destination.can_write_eof() and not destination.is_closing():
        with suppress(OSError):
            destination.write_eof()


async def serve(docker_socket, container):
    active = 0

    async def handle(reader, writer):
        nonlocal active
        if active >= 4:
            writer.close()
            return
        active += 1
        process = None
        upload = None
        try:
            process = await asyncio.create_subprocess_exec(
                "/usr/bin/docker", "--host", "unix://" + docker_socket,
                "exec", "-i", container, "node", "-e", GATEWAY_CONNECTION,
                stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
            )
            upload = asyncio.create_task(copy(reader, process.stdin))
            await copy(process.stdout, writer)
        except (OSError, EOFError):
            pass
        finally:
            if upload is not None:
                upload.cancel()
                await asyncio.gather(upload, return_exceptions=True)
            if process is not None:
                process.stdin.close()
                with suppress(ProcessLookupError):
                    process.terminate()
                try:
                    await asyncio.wait_for(process.wait(), timeout=3)
                except asyncio.TimeoutError:
                    with suppress(ProcessLookupError):
                        process.kill()
                    await process.wait()
            active -= 1
            writer.close()
            with suppress(OSError):
                await writer.wait_closed()

    async with await asyncio.start_server(handle, "127.0.0.1", 8080) as server:
        await server.serve_forever()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("docker_socket")
    parser.add_argument("container")
    args = parser.parse_args()
    asyncio.run(serve(args.docker_socket, args.container))
