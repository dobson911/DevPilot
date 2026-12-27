const lineLimit = 64 * 1024

export function jsonLines(accept: (value: object) => void) {
  let partial = ''
  let discard = false

  function flush() {
    if (!discard && partial) {
      let value: unknown
      try { value = JSON.parse(partial) } catch { value = null }
      if (typeof value === 'object' && value !== null) accept(value)
    }
    discard = false
    partial = ''
  }

  return {
    push(chunk: string) {
      const lines = chunk.split('\n')
      for (const [index, line] of lines.entries()) {
        if (partial.length + line.length > lineLimit) discard = true
        if (!discard) partial += line
        if (index < lines.length - 1) flush()
      }
    },
    finish: flush,
  }
}
