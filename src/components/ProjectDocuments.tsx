import { useEffect, useState } from 'react';
import { ChevronDown, Files } from 'lucide-react';
import { api, errorMessage, nativeAvailable } from '../lib/api';

export function ProjectDocuments({ root, busy }: { root?: string; busy: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [paths, setPaths] = useState('');
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<{ path: string; line: number; excerpt: string }[]>([]);
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState(false);

  useEffect(() => {
    setEnabled(false);
    setPaths('');
    setHits([]);
    setNotice('');
    if (!nativeAvailable || !root || !api.documentIndexStatus) return;
    let disposed = false;
    api
      .documentIndexStatus(root)
      .then((value) => {
        if (!disposed) {
          setEnabled(value.enabled);
          setPaths(value.paths.join('\n'));
        }
      })
      .catch((error) => {
        if (!disposed) setNotice(errorMessage(error));
      });
    return () => {
      disposed = true;
    };
  }, [root]);

  async function save(next: boolean) {
    if (!root) return;
    setPending(true);
    setNotice('');
    try {
      const value = await api.saveDocumentIndex(
        root,
        next,
        paths
          .split('\n')
          .map((path) => path.trim())
          .filter(Boolean),
      );
      setEnabled(value.enabled);
      setPaths(value.paths.join('\n'));
      setHits([]);
      setNotice(
        next
          ? 'Project documents enabled. Current file contents are read for each search and response.'
          : 'Project document selection deleted. Retrieval is off.',
      );
    } catch (error) {
      setNotice(errorMessage(error));
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="preference-section project-documents" aria-labelledby="project-documents-title">
      <div className="preference-section-heading">
        <h2 id="project-documents-title">
          <Files size={17} aria-hidden="true" />
          Project documents
        </h2>
      </div>
      <div className="preference-group">
        <button
          type="button"
          className="preference-row preference-nav"
          aria-expanded={expanded}
          aria-controls="project-document-options"
          onClick={() => setExpanded((value) => !value)}
        >
          <span className="preference-copy">
            <span className="preference-title">Local document retrieval</span>
            <span className="preference-desc">
              {root
                ? 'Search selected files for relevant passages to include in answers.'
                : 'Choose a project folder first.'}
            </span>
          </span>
          <span className="settings-state" data-active={enabled}>
            {enabled ? 'On' : 'Off'}
          </span>
          <ChevronDown size={16} aria-hidden="true" />
        </button>
        <div id="project-document-options" hidden={!expanded}>
          <div className="preference-row preference-row-block">
            <div className="preference-copy">
              <label htmlFor="project-doc-paths">Document paths, one per line</label>
              <p id="document-path-help">
                Use paths relative to the project folder. If you use an API model, matching excerpts go to
                your provider.
              </p>
              <details className="project-documents-learn">
                <summary>Supported files and limits</summary>
                <p>
                  Choose up to 16 UTF-8 Markdown, text, RST, CSV or TSV files, up to 32 KiB each. Search reads
                  the current files on demand. There’s no background scan.
                </p>
              </details>
            </div>
            <textarea
              id="project-doc-paths"
              aria-describedby="document-path-help"
              rows={3}
              value={paths}
              disabled={!root || busy || pending || !nativeAvailable}
              onChange={(event) => setPaths(event.target.value)}
              placeholder={'docs/overview.md\nREADME.md'}
            />
            <div className="field-row">
              <button
                type="button"
                className="primary"
                disabled={!root || !paths.trim() || busy || pending || !nativeAvailable}
                onClick={() => void save(true)}
              >
                {pending ? 'Saving…' : enabled ? 'Update document selection' : 'Enable project documents'}
              </button>
              {enabled && (
                <button
                  type="button"
                  className="secondary document-remove"
                  disabled={busy || pending}
                  onClick={() => void save(false)}
                >
                  Disable and delete selection
                </button>
              )}
            </div>
          </div>
          {enabled && (
            <div className="preference-row preference-row-block">
              <form
                className="field-row"
                onSubmit={async (event) => {
                  event.preventDefault();
                  if (!root) return;
                  setPending(true);
                  try {
                    const results = await api.searchDocumentIndex(root, query);
                    setHits(results);
                    setNotice(
                      results.length
                        ? `${results.length} matching excerpts`
                        : 'No matching current documents. Deleted or inaccessible files are excluded.',
                    );
                  } catch (error) {
                    setNotice(errorMessage(error));
                  } finally {
                    setPending(false);
                  }
                }}
              >
                <input
                  aria-label="Test document retrieval"
                  placeholder="Test keyword query…"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  maxLength={4096}
                />
                <button type="submit" className="secondary" disabled={pending || !query.trim()}>
                  Search documents
                </button>
              </form>
              {hits.map((hit) => (
                <details key={`${hit.path}:${hit.line}`}>
                  <summary>
                    {hit.path}:{hit.line}
                  </summary>
                  <pre>{hit.excerpt}</pre>
                </details>
              ))}
            </div>
          )}
        </div>
      </div>
      {notice && (
        <p className="settings-status" role="status">
          {notice}
        </p>
      )}
    </section>
  );
}
