import { useEffect, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import type { Page } from './Sidebar';
import { matchControls, type SettingsControl } from '../settings/controls';
import { getSettingsNavItem, SETTINGS_GROUPS, SETTINGS_REGISTRY } from '../settings/registry';
import { useManaged } from '../enterprise/status';


const UNLABELED_GROUPS = new Set<string>(['General', 'System']);

export function SettingsNavigation({ page, onPage, onControl }: {
  page: Page;
  onPage: (page: Page) => void;
  /** Opens a page at one of its controls. */
  onControl?: (control: SettingsControl) => void;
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
  const terms = trimmedQuery ? trimmedQuery.split(/\s+/) : [];
  const managed = !!useManaged();
  const active = getSettingsNavItem(page);
  const current = trimmedQuery || active?.managed ? page : active?.parent ?? page;
  const filtered = SETTINGS_REGISTRY.filter((item) => {
    if (item.managed && !managed) return false;
    // Browsing shows one entry per topic; searching reaches every page.
    if (terms.length === 0) return !item.parent || !!item.managed;
    const text = `${item.label} ${item.navLabel ?? ''} ${item.keywords} ${item.group}`.toLowerCase();
    return terms.every((term) => text.includes(term));
  });

  // The list is grouped, so its first row is not always the first match.
  const visible = SETTINGS_GROUPS.flatMap((group) => filtered.filter((item) => item.group === group));
  const controls = onControl ? matchControls(trimmedQuery) : [];
  // Typing a page's name means the page. Anything else is more likely a control.
  const namesPage = visible.some((item) => {
    const name = `${item.label} ${item.navLabel ?? ''}`.toLowerCase();
    return terms.every((term) => name.includes(term));
  });
  const controlResults = controls.length > 0 && (
    <div className="settings-navigation-group" key="controls">
      <p className="settings-group-heading">Settings</p>
      {controls.map((control) => {
        const place = getSettingsNavItem(control.page)?.label ?? '';
        return (
          <button key={`${control.page}-${control.label}`} type="button" className="settings-control-result"
            aria-label={`${control.label}, in ${place}`} onClick={() => onControl?.(control)}>
            <span>{control.label}</span>
            <small>{place}</small>
          </button>
        );
      })}
    </div>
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
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Escape' && query) {
              // The first Escape clears the search. The next closes settings.
              event.preventDefault();
              event.stopPropagation();
              setQuery('');
            } else if (event.key === 'Enter' && trimmedQuery && (visible.length || controls.length)) {
              event.preventDefault();
              if (controls.length && !namesPage) onControl?.(controls[0]);
              else onPage(visible[0].page);
            } else if (event.key === 'ArrowDown') {
              event.preventDefault();
              navigation.current?.querySelector('button')?.focus();
            }
          }}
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
      <nav
        ref={navigation}
        className="settings-navigation"
        aria-label="Settings navigation"
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          const buttons = [...event.currentTarget.querySelectorAll('button')];
          const next = buttons.indexOf(event.target as HTMLButtonElement) + (event.key === 'ArrowDown' ? 1 : -1);
          event.preventDefault();
          if (next < 0) input.current?.focus();
          else buttons[next]?.focus();
        }}
      >
        {!namesPage && controlResults}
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
              {items.map(({ page: target, label: ownLabel, navLabel, icon: Icon }) => {
                const label = trimmedQuery ? ownLabel : navLabel ?? ownLabel;
                return (
                <button
                  key={target}
                  data-page={target}
                  type="button"
                  className={current === target ? 'selected' : ''}
                  aria-label={`Settings: ${label}`}
                  aria-current={current === target ? 'page' : undefined}
                  onClick={() => onPage(target)}
                >
                  <Icon size={16} />
                  <span>{label}</span>
                </button>
                );
              })}
            </div>
          );
        })}
        {namesPage && controlResults}
        {filtered.length === 0 && controls.length === 0 && (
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
