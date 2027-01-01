import { readFileSync } from 'node:fs'
import { freemem } from 'node:os'

const mib = 1024 * 1024
const defaultMinimumMiB = 768
type MemoryBlock = { code: 'HOST_MEMORY_LOW' | 'HOST_MEMORY_UNKNOWN'; message: string }
export type HostMemoryCheck = () => MemoryBlock | undefined

function availableHostMemory() {
  if (process.platform !== 'linux') return freemem()
  const info = readFileSync('/proc/meminfo', 'utf8')
  const availableKiB = /^MemAvailable:[ \t]+(\d+)[ \t]+kB$/m.exec(info)?.[1]
  return availableKiB === undefined ? undefined : Number(availableKiB) * 1024
}

export function createHostMemoryCheck(configured?: string, readAvailable = availableHostMemory): HostMemoryCheck {
  const minimum = configured === undefined ? defaultMinimumMiB : Number(configured)
  if ((configured !== undefined && !/^[1-9]\d*$/u.test(configured)) ||
      !Number.isSafeInteger(minimum * mib) || minimum < 1) {
    throw new Error('DEVPILOT_MIN_AVAILABLE_RAM_MIB muss eine positive ganze Zahl sein.')
  }

  return () => {
    let available: number | undefined
    try { available = readAvailable() } catch { /* Missing or unreadable host metrics. */ }
    if (available === undefined || !Number.isSafeInteger(available) || available < 0) {
      return { code: 'HOST_MEMORY_UNKNOWN',
        message: 'Der verfügbare Host-RAM konnte nicht ermittelt werden. Prüfe den Host und versuche es erneut.' }
    }
    if (available < minimum * mib) {
      return { code: 'HOST_MEMORY_LOW',
        message: 'Zu wenig verfügbarer Host-RAM (' + Math.floor(available / mib) + ' MiB, benötigt: ' + minimum
          + ' MiB). Warte auf laufende Aufgaben oder gib Arbeitsspeicher auf dem Host frei.' }
    }
  }
}
