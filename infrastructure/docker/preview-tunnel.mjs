import { connect } from 'node:net'

const port = Number(process.argv[2])
if (!Number.isInteger(port) || port < 1024 || port > 65535) process.exit(1)
const socket = connect({ host: '127.0.0.1', port, allowHalfOpen: true })
const timeout = setTimeout(() => socket.destroy(), 1000)
socket.once('connect', () => clearTimeout(timeout))
socket.on('error', () => process.exit(1))
socket.once('close', () => process.stdin.destroy())
process.stdin.pipe(socket).pipe(process.stdout)
