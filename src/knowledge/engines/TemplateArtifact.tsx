// Interactive, editable Smart Template renderer supporting:
// document, scorecard (with live HR candidate score totals), checklist,
// kanban board, comparison matrix, roadmap, Cornell notes, and SWOT 2x2 grid.

import { useCallback, useEffect, useState } from 'react';
import { Download, Plus, Trash2 } from 'lucide-react';
import type { TemplateArtifact } from '../artifacts/schema';
import { artifactToJson, saveExportText, templateToMarkdown } from '../artifacts/export';

const TEMPLATE_KIND_LABELS: Record<TemplateArtifact['templateKind'], string> = {
  document: 'Document',
  scorecard: 'Scorecard',
  checklist: 'Checklist',
  kanban: 'Kanban',
  matrix: 'Matrix',
  roadmap: 'Roadmap',
  cornell: 'Cornell notes',
  swot: 'SWOT',
};

export interface TemplateArtifactViewProps {
  artifact: TemplateArtifact;
  onUpdateArtifact?: (next: TemplateArtifact) => void;
}

export function TemplateArtifactView({ artifact, onUpdateArtifact }: TemplateArtifactViewProps) {
  const [draft, setDraft] = useState<TemplateArtifact>(artifact);
  const [newItemText, setNewItemText] = useState('');
  const [status, setStatus] = useState('');

  useEffect(() => {
    setDraft(artifact);
  }, [artifact]);

  const commit = useCallback(
    (next: TemplateArtifact) => {
      setDraft(next);
      onUpdateArtifact?.(next);
    },
    [onUpdateArtifact],
  );

  const updateField = (secId: string, fieldIdx: number, value: string) => {
    commit({
      ...draft,
      sections: draft.sections.map((s) =>
        s.id === secId
          ? { ...s, fields: s.fields.map((f, i) => (i === fieldIdx ? { ...f, value } : f)) }
          : s,
      ),
    });
  };

  const updateItem = (itemId: string, patch: Partial<TemplateArtifact['items'][number]>) => {
    commit({
      ...draft,
      items: draft.items.map((it) => (it.id === itemId ? { ...it, ...patch } : it)),
    });
  };

  const updateCell = (rowIdx: number, colIdx: number, value: string) => {
    const rows = draft.rows ?? [];
    commit({
      ...draft,
      rows: rows.map((row, r) => (r === rowIdx ? row.map((cell, c) => (c === colIdx ? value : cell)) : row)),
    });
  };

  const removeItem = (itemId: string) => {
    commit({
      ...draft,
      items: draft.items.filter((it) => it.id !== itemId),
    });
  };

  const addItem = () => {
    const trimmed = newItemText.trim();
    if (!trimmed) return;
    commit({
      ...draft,
      items: [
        ...draft.items,
        {
          id: `i-${Date.now().toString(36)}`,
          text: trimmed,
          status: 'todo',
          ...(draft.templateKind === 'scorecard' ? { score: 3, maxScore: 5 } : {}),
        },
      ],
    });
    setNewItemText('');
  };

  const exportMd = async () => {
    try {
      const saved = await saveExportText(`${draft.id}.md`, templateToMarkdown(draft), 'text/markdown', 'md');
      if (saved) setStatus('Markdown exported.');
    } catch {
      setStatus('Markdown export failed.');
    }
  };

  const exportJson = async () => {
    try {
      const saved = await saveExportText(`${draft.id}.json`, artifactToJson(draft), 'application/json', 'json');
      if (saved) setStatus('JSON exported.');
    } catch {
      setStatus('JSON export failed.');
    }
  };

  // Compute live scorecard summary if any scored criteria exist.
  const scoredItems = draft.items.filter((i) => typeof i.maxScore === 'number');
  const totalScore = scoredItems.reduce((sum, i) => sum + (i.score ?? 0), 0);
  const maxScore = scoredItems.reduce((sum, i) => sum + (i.maxScore ?? 0), 0);
  const doneCount = draft.items.filter((i) => i.status === 'done').length;

  return (
    <div className="kw-template" aria-label={`Editable template: ${draft.title}`}>
      <div className="kw-subtoolbar">
        <div className="kw-subtoolbar-group">
          <span className="kw-badge">{draft.category}</span>
          <span className="kw-badge">{TEMPLATE_KIND_LABELS[draft.templateKind] ?? draft.templateKind}</span>
          {scoredItems.length > 0 && (
            <span className="kw-badge is-grounded" role="status">
              Score: {totalScore} / {maxScore} ({maxScore ? Math.round((totalScore / maxScore) * 100) : 0}%)
            </span>
          )}
          {draft.items.length > 0 && scoredItems.length === 0 && (
            <span className="kw-badge">
              {doneCount} / {draft.items.length} done
            </span>
          )}
        </div>
        <div className="kw-subtoolbar-group">
          <button type="button" className="kw-mini-btn" onClick={() => void exportMd()}>
            <Download size={12} />
            <span>Markdown</span>
          </button>
          <button type="button" className="kw-mini-btn" onClick={() => void exportJson()}>
            <Download size={12} />
            <span>JSON</span>
          </button>
        </div>
      </div>

      {draft.summary && <p className="kw-template-summary">{draft.summary}</p>}

      {draft.sections.length > 0 && (
        <div className={`kw-template-sections ${draft.templateKind === 'swot' ? 'is-swot' : draft.templateKind === 'cornell' ? 'is-cornell' : ''}`}>
          {draft.sections.map((section) => (
            <section key={section.id} className="kw-template-section">
              <h4>{section.heading}</h4>
              {section.description && <p className="kw-status-note">{section.description}</p>}
              <div className="kw-template-fields">
                {section.fields.map((field, idx) => {
                  const estCharsPerLine = draft.templateKind === 'cornell' ? 22 : 48;
                  const lines = field.value
                    ? field.value
                        .split('\n')
                        .reduce((sum, l) => sum + Math.max(1, Math.ceil(l.length / estCharsPerLine)), 0)
                    : 1;
                  const rows = Math.max(1, Math.min(6, lines));
                  const isSingle = rows === 1 && !field.value.includes('\n');
                  return (
                    <label key={`${section.id}-${idx}`} className="kw-template-field">
                      <span>{field.label}</span>
                      <textarea
                        rows={rows}
                        className={`kw-template-textarea ${isSingle ? 'is-single' : ''}`}
                        value={field.value}
                        placeholder={field.placeholder ?? `Enter ${field.label.toLowerCase()}…`}
                        onChange={(e) => updateField(section.id, idx, e.target.value)}
                      />
                    </label>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}

      {draft.columns && draft.columns.length > 0 && (
        <div className="kw-data-table-wrap">
          <table className="kw-data-table">
            <thead>
              <tr>
                {draft.columns.map((col, idx) => (
                  <th key={idx}>{col}</th>
                ))}
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {draft.rows?.map((row, rIdx) => (
                <tr key={rIdx}>
                  {row.map((cell, cIdx) => (
                    <td key={cIdx}>
                      <textarea
                        rows={cell.length > 26 || cell.includes('\n') ? 2 : 1}
                        className="kw-table-cell-input kw-table-cell-area"
                        aria-label={`${draft.columns?.[cIdx] ?? `Column ${cIdx + 1}`} row ${rIdx + 1}`}
                        value={cell}
                        onChange={(e) => updateCell(rIdx, cIdx, e.target.value)}
                      />
                    </td>
                  ))}
                  <td>
                    <button type="button" className="kw-mini-btn" aria-label={`Remove row ${rIdx + 1}`}
                      onClick={() => commit({ ...draft, rows: draft.rows?.filter((_, i) => i !== rIdx) })}>
                      <Trash2 size={13} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <button type="button" className="kw-mini-btn" disabled={(draft.rows?.length ?? 0) >= 60}
            onClick={() => commit({ ...draft, rows: [...(draft.rows ?? []), draft.columns!.map(() => '')] })}>
            <Plus size={13} /> Add row
          </button>
        </div>
      )}

      {draft.templateKind === 'kanban' ? (
        <div className="kw-kanban-grid">
          {(['todo', 'doing', 'done', ...(draft.items.some((it) => it.status === 'blocked') ? (['blocked'] as const) : [])] as const).map((col) => (
            <div key={col} className="kw-kanban-col">
              <h5>{col === 'todo' ? 'To Do' : col === 'doing' ? 'In Progress' : col === 'done' ? 'Done' : 'Blocked'}</h5>
              <ul>
                {draft.items
                  .filter((it) => it.status === col)
                  .map((it) => (
                    <li key={it.id} className="kw-kanban-card">
                      <span>{it.text}</span>
                      {(it.owner || it.due || it.tag) && (
                        <small className="kw-kanban-meta">
                          {[it.owner, it.due, it.tag].filter(Boolean).join(' · ')}
                        </small>
                      )}
                      <div className="kw-kanban-actions">
                        <select
                          aria-label={`Status for ${it.text}`}
                          value={it.status}
                          onChange={(e) =>
                            updateItem(it.id, { status: e.target.value as 'todo' | 'doing' | 'done' | 'blocked' })
                          }
                        >
                          <option value="todo">To Do</option>
                          <option value="doing">In Progress</option>
                          <option value="done">Done</option>
                          <option value="blocked">Blocked</option>
                        </select>
                        <button type="button" className="kw-mini-btn" aria-label={`Remove ${it.text}`} onClick={() => removeItem(it.id)}>
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </li>
                  ))}
              </ul>
            </div>
          ))}
        </div>
      ) : (
        draft.items.length > 0 && (
          <ul className="kw-checklist">
            {draft.items.map((item) => (
              <li key={item.id} className={`kw-checklist-row ${item.status === 'done' ? 'is-done' : ''}`}>
                <input
                  type="checkbox"
                  checked={item.status === 'done'}
                  aria-label={`Mark "${item.text}" complete`}
                  onChange={(e) => updateItem(item.id, { status: e.target.checked ? 'done' : 'todo' })}
                />
                <div className="kw-checklist-main">
                  <span className="kw-checklist-text">{item.text}</span>
                  {(item.owner || item.due || item.tag || item.notes) && (
                    <small className="kw-status-note">
                      {[item.owner, item.due, item.tag, item.notes].filter(Boolean).join(' · ')}
                    </small>
                  )}
                </div>
                {typeof item.maxScore === 'number' && (
                  <label className="kw-score-input">
                    <span className="sr-only">Score for {item.text}</span>
                    <input
                      type="number"
                      min={0}
                      max={item.maxScore}
                      step={0.5}
                      value={item.score ?? ''}
                      onChange={(e) => {
                        if (e.target.value === '') {
                          updateItem(item.id, { score: undefined });
                          return;
                        }
                        const num = e.target.valueAsNumber;
                        if (!Number.isFinite(num)) return;
                        updateItem(item.id, {
                          score: Math.max(0, Math.min(item.maxScore!, num)),
                        });
                      }}
                    />
                    <span>/ {item.maxScore}</span>
                  </label>
                )}
                <button
                  type="button"
                  className="kw-mini-btn"
                  aria-label={`Remove ${item.text}`}
                  onClick={() => removeItem(item.id)}
                >
                  <Trash2 size={12} />
                </button>
              </li>
            ))}
          </ul>
        )
      )}

      {(draft.items.length > 0 || !['document', 'matrix', 'cornell', 'swot'].includes(draft.templateKind)) && (
        <div className="kw-add-item-row">
          <input
            type="text"
            aria-label="Add template item"
            placeholder={
              draft.templateKind === 'scorecard'
                ? 'Add evaluation criterion…'
                : 'Add item or task…'
            }
            value={newItemText}
            onChange={(e) => setNewItemText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                addItem();
              }
            }}
          />
          <button type="button" className="secondary" onClick={addItem}>
            <Plus size={13} />
            <span>Add</span>
          </button>
        </div>
      )}

      {status && (
        <p className="kw-status-note" role="status">
          {status}
        </p>
      )}
    </div>
  );
}

export default TemplateArtifactView;
