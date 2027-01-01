const hidden = '[REDACTED]'
const maxLine = 16_384
const privateKeyStart = /-----BEGIN [A-Z ]*PRIVATE KEY-----/u
const privateKeyEnd = /-----END [A-Z ]*PRIVATE KEY-----/u

export function redactRunLog(text: string) {
  return text
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/gu, '')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/gu, '')
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gu, hidden)
    .replace(/(\b(?:Bearer|Basic)[ \t]+)[\w./+=~-]+/giu, '$1' + hidden)
    .replace(/(\b(?:https?):\/\/)[^\s/@]+@/giu, '$1' + hidden + '@')
    .replace(/\b(?:github_pat_[\w]+|gh[pousr]_[\w]+|sk-[\w-]{12,})\b/gu, hidden)
    .replace(/((?:["']?(?:[\w-]*[_-])?(?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|password|secret|authorization|cookie)["']?)[ \t]*[:=][ \t]*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;}]+(?:[ \t]+(?=\[REDACTED\])\[REDACTED\])?)/giu,
      '$1' + hidden)
}

export function createRunLogStream(emit: (line: string) => void) {
  let pending = ''
  let oversized = false
  let privateKey = false

  function finishLine() {
    if (oversized) emit('[Ausgabezeile ausgelassen: Größenlimit überschritten]')
    else if (privateKey) {
      if (privateKeyEnd.test(pending)) privateKey = false
    } else if (privateKeyStart.test(pending)) {
      privateKey = !privateKeyEnd.test(pending)
      emit(hidden)
    } else if (pending) emit(pending)
    pending = ''
    oversized = false
  }

  return {
    write(chunk: string) {
      const lines = chunk.split('\n')
      for (const [index, line] of lines.entries()) {
        if (!oversized && pending.length + line.length > maxLine) {
          if (privateKeyStart.test(pending + line.slice(0, maxLine))) privateKey = true
          pending = ''
          oversized = true
        }
        if (!oversized) pending += line
        if (index < lines.length - 1) finishLine()
      }
    },
    flush: finishLine,
  }
}
