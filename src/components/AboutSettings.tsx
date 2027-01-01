import { openUrl } from '@tauri-apps/plugin-opener';
import { ArrowUpRight, Copy, Download, FolderOpen, Loader } from 'lucide-react';
import { lazy, Suspense, useEffect, useState } from 'react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { formatRelativeTime } from '../lib/relativeTime';
import { shortPath } from '../lib/shortPath';
import type { AboutApp, UpdatesView } from '../lib/types';
import { SettingsPage, SettingsRow, SettingsSection } from '../settings/ui';
import { ChatMark } from './ChatMark';
import { Switch } from './ui/Fields';
import './AboutSettings.css';

const MarkdownView = lazy(() => import('./MarkdownView').then(m => ({ default: m.MarkdownView })));
const Licenses = lazy(() => import('./Licenses').then(m => ({ default: m.Licenses })));
const REPOSITORY = 'https://github.com/Lawliet2004/lm-code';

export function AboutSettings() {
  const [about, setAbout] = useState<AboutApp>();
  const [updates, setUpdates] = useState<UpdatesView>();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [licenses, setLicenses] = useState(false);
  useEffect(() => {
    if (!nativeAvailable) return;
    let current = true;
    void api.aboutApp().then(value => { if (current) setAbout(value); }, e => { if (current) setError(errorMessage(e)); });
    void api.updates().then(value => { if (current) setUpdates(value); }, () => {});
    return () => { current = false; };
  }, []);
  async function check() {
    setChecking(true); setError('');
    try { setUpdates(await api.checkForUpdates()); } catch (e) { setError(errorMessage(e)); }
    finally { setChecking(false); }
  }
  const visit = (url: string) => void openUrl(url).catch(e => setError(errorMessage(e)));
  const change = (patch: Parameters<typeof api.updates>[0]) => void api.updates(patch).then(setUpdates, e => setError(errorMessage(e)));
  const details = about && `LM Code ${about.version} (${about.commit})\n${about.system}\nWeb view ${about.webView}`;
  const update = updates?.update;
  return <SettingsPage title="About">
    <section className="about-hero" aria-label="LM Code">
      <span className="about-mark"><ChatMark size={34} /></span>
      <div><strong>LM Code</strong>
        <p>{about ? <>Version {about.version}{about.debug ? ' · development build' : ''} · <code>{about.commit}</code></> : nativeAvailable ? ' ' : 'Preview in a browser'}</p></div>
      {nativeAvailable && <button type="button" className="secondary" disabled={checking} onClick={() => void check()}>{checking && <Loader size={14} className="spinning" aria-hidden="true" />}{checking ? 'Checking…' : 'Check for updates'}</button>}
    </section>
    {error && <p className="error-banner" role="alert">{error}</p>}
    {update ? <section className="about-update" aria-label="Update">
      <div className="about-update-head"><div><strong>Version {update.version} is out</strong><span>{formatRelativeTime(Date.parse(update.published))}{!update.fits && ' · no installer for this system yet'}</span></div>
        {updates.skipped ? <span className="preference-note">Skipped</span> : <button type="button" className="secondary" onClick={() => change({ skip: update.version })}>Skip</button>}
        <button type="button" className="primary" onClick={() => visit(update.page)}><Download size={14} aria-hidden="true" /> Download page</button></div>
      {update.notes && <div className="about-notes"><Suspense fallback={null}><MarkdownView content={update.notes} allowImages={false} onOpenLink={visit} /></Suspense></div>}
    </section> : updates && updates.checkedAt > 0 && !error && <p className="about-current" role="status">This is the newest version. Checked {formatRelativeTime(updates.checkedAt)}.</p>}

    {updates && <SettingsSection title="Updates">
      <SettingsRow title="Check once a day" description="Asks GitHub for the newest version number and tells you about it. Nothing is downloaded, and nothing about you is sent."
        control={id => <Switch id={id} label="Check once a day" checked={updates.automatic} onChange={automatic => change({ automatic })} />} />
    </SettingsSection>}
    {about && <SettingsSection title="This computer" action={<button type="button" className="secondary icon-only" aria-label="Copy version details" title="Copy"
      onClick={() => void navigator.clipboard?.writeText(details!).then(() => setNote('Copied.'), () => setNote('Could not copy.'))}><Copy size={14} /></button>}>
      <SettingsRow title="System" note={note || undefined} control={<span className="about-value">{about.system}</span>} />
      <SettingsRow title="Web view" control={<span className="about-value">{about.webView}</span>} />
      <SettingsRow title="Your data" description={<span className="settings-path" title={about.dataFolder}>{shortPath(about.dataFolder)}</span>}
        control={<button type="button" className="secondary" onClick={() => void api.openAppFolder('data').catch(e => setError(errorMessage(e)))}><FolderOpen size={14} aria-hidden="true" /> Show folder</button>} />
    </SettingsSection>}
    <SettingsSection title="Privacy" plain><p className="about-text">Threads, settings and indexes stay on this computer. A message goes only to the agent or provider you chose for its thread, and to tools you allowed. LM Code sends no usage data to its makers.</p></SettingsSection>
    <SettingsSection title="More">
      {[['Source code', 'Read it, or follow what changes.', REPOSITORY], ['Report a problem', 'A report from Diagnostics helps to find the cause.', `${REPOSITORY}/issues/new`]].map(([title, text, url]) =>
        <button key={title} type="button" className="preference-row preference-nav" onClick={() => visit(url)}>
          <span className="preference-copy"><span className="preference-title">{title}</span><span className="preference-desc">{text}</span></span><ArrowUpRight size={16} className="preference-nav-chevron" aria-hidden="true" /></button>)}
      <SettingsRow title="Open source licenses" description="LM Code is built with the work of many people."
        control={<button type="button" className="secondary" aria-expanded={licenses} onClick={() => setLicenses(!licenses)}>{licenses ? 'Hide' : 'Show'}</button>} />
      {licenses && <Suspense fallback={<p className="about-loading" role="status">Reading…</p>}><Licenses /></Suspense>}
    </SettingsSection>
  </SettingsPage>;
}
