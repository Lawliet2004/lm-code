import { useEffect, useRef, useState } from 'react';
import { ChevronRight, Search, X } from 'lucide-react';
import type { Page } from './Sidebar';
import { getSettingsNavItem, SETTINGS_GROUPS, SETTINGS_REGISTRY } from '../settings/registry';

export const settingsItems = SETTINGS_REGISTRY;

export function SettingsNavigation({ page, onPage }: { page: Page; onPage: (page: Page) => void }) {
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({ 'Models & providers': true });
  const activeGroup = getSettingsNavItem(page)?.group;
  useEffect(() => {
    if (activeGroup) setExpanded((prev) => ({ ...prev, [activeGroup]: true }));
  }, [activeGroup]);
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
  const terms = trimmedQuery.split(/\s+/);
  const filtered = SETTINGS_REGISTRY.filter((item) => {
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
          placeholder="Search settings"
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
          const pinned = group === 'General';
          const open = pinned || !!trimmedQuery || (expanded[group] ?? group === activeGroup);
          return (
            <div className="settings-navigation-group" data-group={group} key={group}>
              {trimmedQuery ? (
                <p>{group}</p>
              ) : (
                !pinned && (
                  <button
                    type="button"
                    className="settings-group-toggle"
                    aria-expanded={open}
                    onClick={() => setExpanded((prev) => ({ ...prev, [group]: !open }))}
                  >
                    <ChevronRight size={14} aria-hidden="true" />
                    {group}
                  </button>
                )
              )}
              {open &&
                items.map(({ page: target, label, icon: Icon }) => (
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
        {!filtered.length && (
          <p className="settings-no-results" role="status">
            No settings found for “{query}”.
            <button type="button" onClick={() => setQuery('')}>
              Clear search
            </button>
          </p>
        )}
      </nav>
    </aside>
  );
}
