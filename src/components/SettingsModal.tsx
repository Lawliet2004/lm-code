// Settings open as a large floating modal over the chat surface. A native
// <dialog> supplies the backdrop, Escape handling and focus containment;
// below 760px it becomes a full-screen sheet with a horizontal nav strip.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronRight, RotateCcw, X } from 'lucide-react';
import type { Page } from './Sidebar';
import { SettingsNavigation } from './SettingsNavigation';
import { revealControl, type SettingsControl } from '../settings/controls';
import { getSettingsNavItem, getSettingsTabs } from '../settings/registry';
import '../settings/settings.css';

export function SettingsModal({
  page,
  onPage,
  onClose,
  onRestoreDefaults,
  canRestoreDefaults = false,
  restoreDefaultsLabel = 'Restore defaults',
  children,
}: {
  page: Page;
  onPage: (page: Page) => void;
  onClose: () => void;
  onRestoreDefaults?: () => void;
  canRestoreDefaults?: boolean;
  restoreDefaultsLabel?: string;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  // Capture the trigger before the dialog takes focus so close restores it.
  const opener = useRef<HTMLElement | null>(null);

  // The control a search result named. Each choice is a new object, so the same
  // control can be shown again.
  const [wanted, setWanted] = useState<SettingsControl>();
  const stopReveal = useRef<() => void>(undefined);

  useEffect(() => {
    stopReveal.current?.();
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [page]);
  useEffect(() => {
    if (!wanted || !scrollRef.current) return;
    stopReveal.current = revealControl(scrollRef.current, wanted);
    return stopReveal.current;
  }, [wanted]);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!element.open) {
      if (typeof element.showModal === 'function') element.showModal();
      else element.setAttribute('open', '');
    }
    const target = element.querySelector<HTMLElement>('[data-initial-focus]')
      ?? element.querySelector<HTMLElement>('.settings-search input, input, button');
    target?.focus();
    return () => {
      if (element.open && typeof element.close === 'function') element.close();
      if (opener.current?.isConnected) opener.current.focus();
    };
  }, []);

  const currentItem = getSettingsNavItem(page);
  // The organization's pages have their own navigation entries.
  const tabs = currentItem?.group === 'Organization' ? [] : getSettingsTabs(page);
  const root = tabs[0] ?? currentItem;
  const currentLabel = root?.navLabel ?? root?.label ?? 'General';

  return (
    <dialog
      ref={dialog}
      className="settings-modal"
      data-group={currentItem?.group}
      data-page={page}
      aria-label="Settings"
      onCancel={event => {
        event.preventDefault();
        onClose();
      }}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.preventDefault();
          onClose();
        }
      }}
      onClick={event => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="settings-modal-body">
        <SettingsNavigation page={page} onPage={onPage} onControl={control => { onPage(control.page); setWanted({ ...control }); }} />
        <div className="settings-modal-content">
          <header className="settings-topbar">
            <nav className="settings-breadcrumb" aria-label="Settings location">
              <button
                type="button"
                className="settings-breadcrumb-root"
                onClick={() => onPage('general')}
              >
                Settings
              </button>
              <ChevronRight className="settings-breadcrumb-sep" size={14} aria-hidden="true" />
              <span className="settings-breadcrumb-current">{currentLabel}</span>
            </nav>
            <div className="settings-topbar-actions">
              {onRestoreDefaults && (
                <button
                  type="button"
                  className="settings-topbar-restore"
                  disabled={!canRestoreDefaults}
                  onClick={onRestoreDefaults}
                >
                  <RotateCcw size={13} aria-hidden="true" />
                  <span>{restoreDefaultsLabel}</span>
                </button>
              )}
              <button
                type="button"
                className="icon-button settings-topbar-close"
                aria-label="Close settings"
                title="Back to thread"
                onClick={onClose}
              >
                <X size={17} />
              </button>
            </div>
          </header>
          {tabs.length > 0 && (
            <nav className="settings-tabs" aria-label={`${currentLabel} pages`}>
              {tabs.map(tab => (
                <button key={tab.page} type="button" aria-current={tab.page === page ? 'page' : undefined} onClick={() => onPage(tab.page)}>
                  {tab.label}
                </button>
              ))}
            </nav>
          )}
          <div className="settings-scroll" ref={scrollRef}>{children}</div>
        </div>
      </div>
    </dialog>
  );
}
