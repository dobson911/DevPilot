import { defaultHighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { javascript } from '@codemirror/lang-javascript'
import { json } from '@codemirror/lang-json'
import { html } from '@codemirror/lang-html'
import { css } from '@codemirror/lang-css'
import { python } from '@codemirror/lang-python'
import { markdown } from '@codemirror/lang-markdown'
import { yaml } from '@codemirror/lang-yaml'
import { useEffect, useRef } from 'react'
import { Compartment, EditorState } from '@codemirror/state'
import { EditorView, keymap, lineNumbers } from '@codemirror/view'
import { history, historyKeymap, defaultKeymap } from '@codemirror/commands'
import { openSearchPanel, search, searchKeymap } from '@codemirror/search'

function language(path: string) {
  switch (path.split('.').at(-1)?.toLowerCase()) {
    case 'js': case 'mjs': case 'cjs': return javascript()
    case 'jsx': return javascript({ jsx: true })
    case 'ts': return javascript({ typescript: true })
    case 'tsx': return javascript({ typescript: true, jsx: true })
    case 'json': return json()
    case 'html': case 'htm': return html()
    case 'css': return css()
    case 'py': return python()
    case 'md': return markdown()
    case 'yaml': case 'yml': return yaml()
    default: return []
  }
}

export default function CodeEditor({ initial, disabled, onChange, path, onContext }: {
  path: string
  onContext(text: string): void
  initial: string
  disabled: boolean
  onChange(text: string): void
}) {
  const parent = useRef<HTMLDivElement>(null)
  const editor = useRef<EditorView | null>(null)
  const editable = useRef(new Compartment())
  const callback = useRef(onChange)
  const initialText = useRef(initial)

  useEffect(() => { callback.current = onChange }, [onChange])

  useEffect(() => {
    const view = new EditorView({
      parent: parent.current!,
      state: EditorState.create({
        doc: initialText.current,
        extensions: [
          language(path), syntaxHighlighting(defaultHighlightStyle), EditorView.lineWrapping, lineNumbers(), history(), search({ top: true }),
          keymap.of([...searchKeymap, ...historyKeymap, ...defaultKeymap]),
          editable.current.of([EditorView.editable.of(false), EditorState.readOnly.of(true)]),
          EditorView.contentAttributes.of({ 'aria-label': 'Dateiinhalt', spellcheck: 'false' }),
          EditorView.theme({ '&': { minHeight: '16rem' }, '.cm-scroller': { overflow: 'auto', maxHeight: '60vh' } }, { dark: true }),
          EditorView.updateListener.of(update => {
            if (update.docChanged) callback.current(update.state.doc.toString())
          }),
        ],
      }),
    })
    editor.current = view
    return () => { view.destroy(); editor.current = null }
  }, [path])

  useEffect(() => {
    editor.current?.dispatch({ effects: editable.current.reconfigure([
      EditorView.editable.of(!disabled), EditorState.readOnly.of(disabled),
    ]) })
  }, [disabled])

  return <>
    <button className="action" type="button" onClick={() => {
      if (editor.current) openSearchPanel(editor.current)
    }}>Im Dokument suchen</button>
    <button className="action" type="button" onClick={() => {
      const state = editor.current?.state
      if (!state || state.selection.main.empty) return
      const { from, to } = state.selection.main
      onContext(path + ':' + state.doc.lineAt(from).number + '-' + state.doc.lineAt(to - 1).number +
        '\n' + state.sliceDoc(from, to))
    }}>Markierung als Kontext ansehen</button>
    <div className="file-draft" ref={parent} />
  </>
}
