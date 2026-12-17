import { useEffect, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import type { Page } from './Sidebar';
import { SETTINGS_GROUPS, SETTINGS_REGISTRY } from '../settings/registry';

export const settingsItems = SETTINGS_REGISTRY;

const UNLABELED_GROUPS = new Set<string>(['General', 'System']);

export function SettingsNavigation({ page, onPage }: { page: Page; onPage: (page: Page) => void }) {
  const [query, setQuery] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const navigation = useRef<HTMLElement>(null);

  useEffect(() => {
    const revealSelected = () =>
      navigation.current
        ?.querySelector('[aria-current="page"]')
        ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    revealSelected();
    window.addEventListener('resize', revealSelected);
    return () => window.removeEventListener('resize', revealSelected);
  }, [page, query]);

  useEffect(() => {
    const focusOnSlash = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      input.current?.focus();
    };
    window.addEventListener('keydown', focusOnSlash);
    return () => window.removeEventListener('keydown', focusOnSlash);
  }, []);

  const trimmedQuery = query.trim().toLowerCase();
  const terms = trimmedQuery ? trimmedQuery.split(/\s+/) : [];
  const filtered = SETTINGS_REGISTRY.filter((item) => {
    if (terms.length === 0) return true;
    const text = `${item.label} ${item.keywords} ${item.group}`.toLowerCase();
    return terms.every((term) => text.includes(term));
  });

  return (
    <aside className="settings-sidebar" aria-label="Settings">
      <div className="settings-search">
        <Search size={15} aria-hidden="true" />
        <input
          ref={input}
          type="search"
          aria-label="Search settings"
          placeholder="Search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        {query ? (
          <button
            type="button"
            aria-label="Clear settings search"
            onClick={() => {
              setQuery('');
              input.current?.focus();
            }}
          >
            <X size={14} />
          </button>
        ) : (
          <kbd className="settings-search-kbd" aria-hidden="true">
            /
          </kbd>
        )}
      </div>
      <nav ref={navigation} className="settings-navigation" aria-label="Settings navigation">
        {SETTINGS_GROUPS.map((group) => {
          const items = filtered.filter((item) => item.group === group);
          if (items.length === 0) return null;
          const showHeading = !UNLABELED_GROUPS.has(group) || !!trimmedQuery;
          return (
            <div
              className={`settings-navigation-group${group === 'System' ? ' settings-navigation-group-system' : ''}`}
              data-group={group}
              key={group}
            >
              {showHeading && <p className="settings-group-heading">{group}</p>}
              {items.map(({ page: target, label, icon: Icon }) => (
                <button
                  key={target}
                  data-page={target}
                  type="button"
                  className={page === target ? 'selected' : ''}
                  aria-label={`Settings: ${label}`}
                  aria-current={page === target ? 'page' : undefined}
                  onClick={() => onPage(target)}
                >
                  <Icon size={16} />
                  <span>{label}</span>
                </button>
              ))}
            </div>
          );
        })}
        {filtered.length === 0 && (
          <div className="settings-no-results" role="status">
            No settings found for &ldquo;{query.trim()}&rdquo;.
            <button
              type="button"
              onClick={() => {
                setQuery('');
                input.current?.focus();
              }}
            >
              Clear search
            </button>
          </div>
        )}
      </nav>
    </aside>
  );
}
