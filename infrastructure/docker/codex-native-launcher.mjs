#!/usr/bin/env node
import { createConnection } from 'node:net'
import process from 'node:process'

const [workspaceId, ...extra] = process.argv.slice(2)
if (extra.length || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(workspaceId ?? '')) {
  process.stderr.write('Expected one DevPilot workspace UUID.\n')
  process.exitCode = 2
} else {
  const socket = createConnection('/run/devpilot-native/worker.sock')
  const connectDeadline = setTimeout(() => socket.destroy(new Error('Connection timed out.')), 5000)

  function fail() {
    process.exitCode = 1
    process.stdin.destroy()
    socket.destroy()
  }

  socket.once('connect', () => {
    clearTimeout(connectDeadline)
    socket.write(workspaceId + '\n')
    socket.pipe(process.stdout, { end: false })
    process.stdin.pipe(socket)
  })
  socket.once('error', () => {
    process.stderr.write('Native Codex worker connection failed.\n')
    fail()
  })
  socket.once('close', () => {
    clearTimeout(connectDeadline)
    process.stdin.destroy()
  })
  process.stdin.once('error', fail)
  process.stdout.once('error', fail)
}
