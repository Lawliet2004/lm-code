import { useEffect, useRef } from 'react';
import { basicSetup } from 'codemirror';
import { EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { indentWithTab } from '@codemirror/commands';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { python } from '@codemirror/lang-python';
import { rust } from '@codemirror/lang-rust';
import { html } from '@codemirror/lang-html';
import { css } from '@codemirror/lang-css';
import { markdown } from '@codemirror/lang-markdown';
import { cpp } from '@codemirror/lang-cpp';

function language(path: string) {
  const ext = path.split('.').pop()?.toLowerCase();
  if (['js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'mts', 'cts'].includes(ext ?? '')) {
    return javascript({
      typescript: ext === 'ts' || ext === 'tsx' || ext === 'mts' || ext === 'cts',
      jsx: ext === 'jsx' || ext === 'tsx',
    });
  }
  if (['json', 'jsonc', 'json5'].includes(ext ?? '')) return json();
  if (['py', 'pyi', 'pyw'].includes(ext ?? '')) return python();
  if (ext === 'rs') return rust();
  if (['html', 'htm', 'xhtml', 'svg'].includes(ext ?? '')) return html();
  if (['css', 'scss', 'sass', 'less'].includes(ext ?? '')) return css();
  if (['md', 'mdx', 'markdown', 'mkd', 'mkdn', 'mdown', 'mdwn', 'rmd'].includes(ext ?? '')) return markdown();
  if (['c', 'h', 'cpp', 'hpp', 'cc', 'cxx', 'hh'].includes(ext ?? '')) return cpp();
  return [];
}

const highlighting = HighlightStyle.define([
  { tag: [tags.keyword, tags.operator], color: 'var(--syn-keyword)', fontWeight: 'var(--keyword-weight, inherit)' },
  { tag: [tags.string, tags.regexp], color: 'var(--syn-string)' },
  { tag: [tags.number, tags.bool, tags.null], color: 'var(--syn-number)' },
  { tag: tags.comment, color: 'var(--syn-comment)', fontStyle: 'var(--comment-style, italic)' },
  { tag: tags.function(tags.variableName), color: 'var(--syn-function)' },
  { tag: tags.typeName, color: 'var(--syn-type)' },
  { tag: [tags.attributeName, tags.propertyName], color: 'var(--syn-attr)' },
  { tag: [tags.tagName, tags.meta], color: 'var(--syn-meta)' },
  { tag: [tags.link, tags.url], color: 'var(--syn-link)' },
]);

export function CodeEditor({ initialContent, path, focusLine, onChange, onSave, onCursor }: {
  initialContent: string; path: string; focusLine?: { line: number; seq: number } | null; onChange: (content: string) => void;
  onSave: () => void; onCursor: (line: number, column: number) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const initialFocusLine = useRef(focusLine?.line ?? null);
  const callbacks = useRef({ onChange, onSave, onCursor });
  callbacks.current = { onChange, onSave, onCursor };
  useEffect(() => {
    if (!host.current) return;
    const view = new EditorView({
      parent: host.current,
      state: EditorState.create({ doc: initialContent, extensions: [
        basicSetup, language(path), syntaxHighlighting(highlighting),
        EditorView.contentAttributes.of({ 'aria-label': `Edit ${path}`, spellcheck: 'false' }),
        keymap.of([{ key: 'Mod-s', run: () => { callbacks.current.onSave(); return true; } }, indentWithTab]),
        EditorView.updateListener.of(update => {
          if (update.docChanged) callbacks.current.onChange(update.state.doc.toString());
          if (update.selectionSet || update.docChanged) {
            const pos = update.state.selection.main.head;
            const line = update.state.doc.lineAt(pos);
            callbacks.current.onCursor(line.number, pos - line.from + 1);
          }
        }),
        EditorView.theme({
          '&': { height: '100%', color: 'var(--code-fg)', backgroundColor: 'var(--code-bg)', fontSize: 'var(--code-font-size, 13px)' },
          '.cm-scroller': { overflow: 'auto', fontFamily: 'var(--font-mono, Consolas, monospace)' },
          '.cm-content': { caretColor: 'var(--code-fg)', padding: '12px 0' },
          '.cm-line': { padding: '0 16px' },
          '.cm-gutters': { backgroundColor: 'var(--code-header-bg)', color: 'var(--code-gutter)', borderColor: 'var(--code-border)' },
          '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'var(--hover)' },
          '.cm-cursor': { borderLeftColor: 'var(--code-fg)' },
          '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': { backgroundColor: 'var(--editor-selection)' },
          '.cm-panels, .cm-tooltip': { backgroundColor: 'var(--elevated)', color: 'var(--text)', borderColor: 'var(--border)' },
          '.cm-searchMatch': { backgroundColor: 'var(--editor-search-match)' },
        }),
      ] }),
    });
    viewRef.current = view;
    if (initialFocusLine.current && initialFocusLine.current > 0) {
      const clamped = Math.max(1, Math.min(initialFocusLine.current, view.state.doc.lines));
      const target = view.state.doc.line(clamped);
      view.dispatch({
        selection: { anchor: target.from },
        effects: EditorView.scrollIntoView(target.from, { y: 'center' }),
      });
    }
    return () => {
      viewRef.current = null;
      view.destroy();
    };
    // The caller remounts only on explicit reload. Edits never recreate a view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !focusLine || focusLine.line <= 0) return;
    const clamped = Math.max(1, Math.min(focusLine.line, view.state.doc.lines));
    const target = view.state.doc.line(clamped);
    view.dispatch({
      selection: { anchor: target.from },
      effects: EditorView.scrollIntoView(target.from, { y: 'center' }),
    });
  }, [focusLine?.line, focusLine?.seq]);

  return <div className="code-editor" ref={host} />;
}
