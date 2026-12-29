import { useEffect, useRef } from 'react'
import { Compartment, EditorState } from '@codemirror/state'
import { EditorView, keymap, lineNumbers } from '@codemirror/view'
import { history, historyKeymap, defaultKeymap } from '@codemirror/commands'
import { openSearchPanel, search, searchKeymap } from '@codemirror/search'

export default function CodeEditor({ initial, disabled, onChange }: {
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
          lineNumbers(), history(), search({ top: true }),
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
  }, [])

  useEffect(() => {
    editor.current?.dispatch({ effects: editable.current.reconfigure([
      EditorView.editable.of(!disabled), EditorState.readOnly.of(disabled),
    ]) })
  }, [disabled])

  return <>
    <button className="action" type="button" onClick={() => {
      if (editor.current) openSearchPanel(editor.current)
    }}>Im Dokument suchen</button>
    <div className="file-draft" ref={parent} />
  </>
}
