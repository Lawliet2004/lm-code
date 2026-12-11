import { useEffect, useRef, useState } from 'react';
import { Monitor, Search, X } from 'lucide-react';
import type { Page } from './Sidebar';
import { SETTINGS_GROUPS, SETTINGS_REGISTRY } from '../settings/registry';
import { nativeAvailable } from '../lib/api';

export const settingsItems = SETTINGS_REGISTRY;

export function SettingsNavigation({
  page,
  onPage,
}: {
  page: Page;
  onPage: (page: Page) => void;
}) {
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
  const filtered = SETTINGS_REGISTRY.filter(item =>
    `${item.label} ${item.keywords}`.toLowerCase().includes(trimmedQuery),
  );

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
          onChange={event => setQuery(event.target.value)}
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
        {SETTINGS_GROUPS.map(group => {
          const items = filtered.filter(item => item.group === group);
          if (items.length === 0) return null;
          const showGroupLabel = group !== 'General' || trimmedQuery.length > 0;
          return (
            <div className="settings-navigation-group" key={group}>
              {showGroupLabel && <p>{group}</p>}
              {items.map(({ page: target, label, icon: Icon, sub }) => (
                <button
                  key={target}
                  type="button"
                  className={`${page === target ? 'selected' : ''} ${sub ? 'settings-child' : ''}`}
                  aria-label={`Settings: ${target === 'tools' ? 'Tools' : label}`}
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
      <div className="settings-sidebar-footer">
        <Monitor size={13} aria-hidden="true" />
        <span>{nativeAvailable ? 'Desktop application' : 'Browser preview'}</span>
        <span className="settings-sidebar-footer-version">v0.1.0</span>
      </div>
    </aside>
  );
}
