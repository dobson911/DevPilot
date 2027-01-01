import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { link, lstat, open, opendir, realpath, rename, unlink } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'

const previewLimit = 256 * 1024
const directoryLimit = 1000

export class ProjectFileError extends Error {
  constructor(public readonly statusCode: number, message: string) {
    super(message)
  }
}

function denied(): never {
  throw new ProjectFileError(403, 'Dieser Pfad ist im Projekt nicht zugänglich.')
}

function isInside(root: string, target: string) {
  const path = relative(root, target)
  return !isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`)
}

function isSensitiveName(name: string) {
  return /^(?:\.git|\.ssh|\.aws|\.gnupg|\.npmrc|\.netrc|\.pypirc|\.env(?:\..*)?|id_(?:rsa|dsa|ecdsa|ed25519)(?:\..*)?)$/iu.test(name)
    || /\.(?:pem|key|p12|pfx)$/iu.test(name)
    || name.toLowerCase().startsWith('.devpilot-save-')
}

function pathSegments(path: string) {
  const segments = path === '' ? [] : path.split('/')
  for (const segment of segments) {
    const invalidWindowsName = process.platform === 'win32' && (
      /[<>:"|?*]|[. ]$/u.test(segment)
      || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(segment)
    )
    if (!segment || segment === '.' || segment === '..' || isSensitiveName(segment) || /[\\\u0000-\u001f\u007f]/u.test(segment) || invalidWindowsName) {
      denied()
    }
  }
  return segments
}

async function resolveProjectPath(projectsDirectory: string, projectId: string, path: string) {
  const segments = pathSegments(path)
  const base = await realpath(projectsDirectory)
  const root = join(base, projectId)
  let target = root

  for (const segment of ['', ...segments]) {
    target = join(target, segment)
      if ((await lstat(target)).isSymbolicLink()) denied()
    }

    const canonical = await realpath(target)
    if (!isInside(base, root) || !isInside(root, canonical)) denied()
    return canonical
  }

  // Linux pins each ancestor before opening the next component. A replaced
  // ancestor cannot redirect the operation through a symlink.
  async function withProjectPath<T>(
    base: string, id: string, path: string, operation: (target: string) => Promise<T>,
  ) {
    const segments = pathSegments(path)
    if (process.platform !== 'linux') {
      const name = segments.pop()
      const parent = await resolveProjectPath(base, id, segments.join('/'))
      return operation(name ? join(parent, name) : parent)
    }

    if (pathSegments(id).length !== 1) denied()
    const name = segments.pop()
    const flags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW
    let directory = await open(await realpath(base), flags)
    try {
      for (const component of [id, ...segments]) {
        const candidate = '/proc/self/fd/' + directory.fd + '/' + component
        if ((await lstat(candidate)).isSymbolicLink()) denied()
        const next = await open(candidate, flags)
        const previous = directory
        directory = next
        await previous.close()
      }
      const root = '/proc/self/fd/' + directory.fd
      return await operation(name ? root + '/' + name : root + '/.')
    } finally {
      await directory.close()
    }
  }

  export async function listProjectFiles(projectsDirectory: string, projectId: string, path: string) {
    return withProjectPath(projectsDirectory, projectId, path, async target => {
    if ((await lstat(target)).isSymbolicLink()) denied()
    const directoryHandle = process.platform === 'linux'
      ? await open(target, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW) : undefined
    try {
    const entries: { name: string; kind: 'directory' | 'file' }[] = []
    const directory = await opendir(directoryHandle ? '/proc/self/fd/' + directoryHandle.fd : target)
    let truncated = false

    for await (const entry of directory) {
      if ((!entry.isDirectory() && !entry.isFile()) || isSensitiveName(entry.name)) continue
      if (entries.length === directoryLimit) {
        truncated = true
        break
      }
      entries.push({ name: entry.name, kind: entry.isDirectory() ? 'directory' : 'file' })
    }

    entries.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name, 'de'))
    return { entries, truncated }
    } finally {
      await directoryHandle?.close()
    }
  })
}

export async function readProjectBytes(projectsDirectory: string, projectId: string, path: string, byteLimit: number) {
  return withProjectPath(projectsDirectory, projectId, path, target => readBytes(target, byteLimit))
}

async function readBytes(target: string, byteLimit: number) {
  const before = await lstat(target)
  if (before.isSymbolicLink()) denied()
  if (!before.isFile()) throw new ProjectFileError(400, 'Wähle eine reguläre Datei aus.')
  if (before.nlink !== 1) denied()

  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  const file = await open(target, flags)
  try {
    const metadata = await file.stat()
    if (!metadata.isFile() || metadata.nlink !== 1 || metadata.dev !== before.dev || metadata.ino !== before.ino) denied()
    if (metadata.size > byteLimit) throw new ProjectFileError(413, 'Die Datei überschreitet das Größenlimit.')

    const buffer = Buffer.alloc(Math.min(byteLimit, metadata.size) + 1)
    let length = 0
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, length)
      if (bytesRead === 0) break
      length += bytesRead
    }
    if (length > byteLimit) throw new ProjectFileError(413, 'Die Datei überschreitet das Größenlimit.')
    if (length > metadata.size) throw new ProjectFileError(409, 'Die Datei wurde während des Lesens geändert.')
    return buffer.subarray(0, length)
  } finally {
    await file.close()
  }
}

export async function readProjectText(projectsDirectory: string, projectId: string, path: string) {
  return withProjectPath(projectsDirectory, projectId, path, readText)
}

async function readText(target: string) {
  const buffer = await readBytes(target, previewLimit)
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer)
  } catch {
    throw new ProjectFileError(415, 'Die Datei enthält keinen gültigen UTF-8-Text.')
  }
  if (/[\u0000-\u0008\u000e-\u001f]/u.test(text)) {
    throw new ProjectFileError(415, 'Für diese Binärdatei gibt es keine Textvorschau.')
  }
  return { text, version: versionOf(buffer) }
}

function versionOf(bytes: Buffer) {
  return createHash('sha256').update(bytes).digest('hex')
}

export async function writeProjectText(
  projectsDirectory: string, projectId: string, path: string, text: string, expectedVersion: string,
) {
  return withProjectPath(projectsDirectory, projectId, path, async target => {
    const current = await readText(target)
    const conflict = () => new ProjectFileError(409, 'Die Datei wurde geändert. Lade sie neu, bevor du speicherst.')
    if (current.version !== expectedVersion) throw conflict()
    const original = await lstat(target)
    const bytes = Buffer.from(text, 'utf8')
    if (bytes.length > previewLimit) throw new ProjectFileError(413, 'Die Datei ist größer als 256 KiB.')
    if (/[\u0000-\u0008\u000e-\u001f]/u.test(text)) throw new ProjectFileError(415, 'Speichere gültigen Text.')

    const temporary = join(dirname(target), `.devpilot-save-${randomUUID()}`)
    let created = false
    let replaced = false
    try {
      const file = await open(temporary, 'wx', original.mode & 0o777)
      created = true
      try {
        if (process.platform !== 'win32') {
          // Apply the original mode while the temporary file still belongs to this process.
          await file.chmod(original.mode & 0o777)
          await file.chown(original.uid, original.gid)
        }
        await file.writeFile(bytes)
        await file.sync()
      } finally {
        await file.close()
      }

      const latest = await readText(target)
      const metadata = await lstat(target)
      if (latest.version !== expectedVersion || metadata.ino !== original.ino || metadata.dev !== original.dev) throw conflict()
      await rename(temporary, target)
      replaced = true
      return { text, version: versionOf(bytes) }
    } finally {
      if (created && !replaced) await unlink(temporary)
    }
  })
}

export async function changeProjectFile(
  base: string, id: string, path: string, operation: 'create' | 'rename' | 'delete',
  version?: string, destination?: string,
) {
  if (!path) denied()
  return withProjectPath(base, id, path, async source => {
    if (operation === 'create') {
      const owner = await lstat(dirname(source) + '/.')
      const file = await open(source, 'wx', 0o644)
      try {
        if (process.platform !== 'win32') {
          const created = await file.stat()
          if (created.uid !== owner.uid || created.gid !== owner.gid) await file.chown(owner.uid, owner.gid)
        }
      } catch (error) {
        await file.close()
        await unlink(source)
        throw error
      }
      await file.close()
      return { path }
    }

    const before = await lstat(source)
    const current = await readText(source)
    if (current.version !== version) throw new ProjectFileError(409, 'Dateiversion hat sich geändert.')
    const after = await lstat(source)
    if (after.dev !== before.dev || after.ino !== before.ino || after.ctimeMs !== before.ctimeMs) {
      throw new ProjectFileError(409, 'Dateiversion hat sich geändert.')
    }
    if (operation === 'rename') {
      if (!destination) denied()
      return withProjectPath(base, id, destination, async target => {
        await link(source, target)
        try {
          await unlink(source)
        } catch (error) {
          await unlink(target)
          throw error
        }
        return { path: destination }
      })
    }
    await unlink(source)
    return { path }
  })
}
