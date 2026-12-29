import { lazy, Suspense, useCallback, useEffect, useMemo, useState, type ComponentType, type FormEvent, type MouseEvent } from 'react';
import {
  Activity, Bell, Boxes, Building2, ChartNoAxesCombined, CircleCheckBig, Cpu, FolderKanban, KeyRound, Laptop, Library, LogOut, Menu, Moon, Plug, Rocket, ScrollText, Settings, ShieldAlert,
  ShieldCheck, Siren, Sun, Users, Wallet, type LucideProps,
} from 'lucide-react';
import { SessionContext, message, useLoad, useSession, when, type Me } from '../../../src/enterprise/api';
import { Load, PageHead, Panel, Problem } from '../../../src/enterprise/ui';
import { request, SIGNED_OUT } from './request';
import { applyTheme, savedTheme } from './theme';

const people = () => import('../../../src/enterprise/People');
const upstream = () => import('../../../src/enterprise/Providers');
const security = () => import('./pages/Security');
const spending = () => import('./pages/Spending');
const organization = () => import('./pages/Organization');
const shared = () => import('./pages/Shared');

interface Route { path: string; label: string; icon: ComponentType<LucideProps>; needs: string[]; page: ComponentType }
/** `needs`: one of these permissions shows the page. The server checks each
 * request again, so this only keeps the menu short. */
export const ROUTES: Route[] = [
  { path: '/', label: 'Overview', icon: Activity, needs: [], page: lazy(() => import('./pages/Overview')) },
  { path: '/organization', label: 'Organization', icon: Building2, needs: ['organization.read'], page: lazy(() => organization().then(m => ({ default: m.Organization }))) },
  { path: '/members', label: 'Members', icon: Users, needs: ['members.read'], page: lazy(() => people().then(m => ({ default: m.Members }))) },
  { path: '/teams', label: 'Teams', icon: FolderKanban, needs: ['teams.read', 'projects.read'], page: lazy(() => people().then(m => ({ default: m.Teams }))) },
  { path: '/roles', label: 'Roles', icon: KeyRound, needs: ['roles.read'], page: lazy(() => people().then(m => ({ default: m.Roles }))) },
  { path: '/devices', label: 'Devices', icon: Laptop, needs: [], page: lazy(() => people().then(m => ({ default: m.Devices }))) },
  { path: '/ai-providers', label: 'AI Providers', icon: Cpu, needs: ['providers.read'], page: lazy(() => upstream().then(m => ({ default: m.Providers }))) },
  { path: '/models', label: 'Models', icon: Boxes, needs: ['providers.read'], page: lazy(() => upstream().then(m => ({ default: m.Models }))) },
  { path: '/policies', label: 'Policies', icon: ShieldCheck, needs: ['policies.read'], page: lazy(() => import('../../../src/enterprise/Policies').then(m => ({ default: m.Policies }))) },
  { path: '/data-protection', label: 'Data Protection', icon: ShieldAlert, needs: ['audit.read'], page: lazy(() => security().then(m => ({ default: m.DataProtection }))) },
  { path: '/security-incidents', label: 'Security Incidents', icon: Siren, needs: ['incidents.read'], page: lazy(() => security().then(m => ({ default: m.Incidents }))) },
  { path: '/audit-logs', label: 'Audit Logs', icon: ScrollText, needs: ['audit.read'], page: lazy(() => security().then(m => ({ default: m.AuditLogs }))) },
  { path: '/usage', label: 'Usage Analytics', icon: ChartNoAxesCombined, needs: [], page: lazy(() => spending().then(m => ({ default: m.Usage }))) },
  { path: '/budgets', label: 'Budgets', icon: Wallet, needs: ['budgets.read'], page: lazy(() => spending().then(m => ({ default: m.Budgets }))) },
  { path: '/approvals', label: 'Approvals', icon: CircleCheckBig, needs: [], page: lazy(() => spending().then(m => ({ default: m.Approvals }))) },
  { path: '/shared-resources', label: 'Shared Resources', icon: Library, needs: [], page: lazy(() => shared().then(m => ({ default: m.SharedResources }))) },
  { path: '/integrations', label: 'Integrations', icon: Plug, needs: ['integrations.manage', 'identity.manage', 'gateway.use'], page: lazy(() => organization().then(m => ({ default: m.Integrations }))) },
  { path: '/deployment', label: 'Deployment', icon: Rocket, needs: ['policies.read'], page: lazy(() => organization().then(m => ({ default: m.DeploymentPage }))) },
  { path: '/settings', label: 'Settings', icon: Settings, needs: ['organization.read'], page: lazy(() => organization().then(m => ({ default: m.OrganizationSettings }))) },
];
const SharedItem = lazy(() => shared().then(m => ({ default: m.SharedItem })));

export function Console() {
  const [me, setMe] = useState<Me | null>(null);
  const [state, setState] = useState<'loading' | 'out' | 'in' | 'failed'>('loading');
  const [error, setError] = useState('');
  const [path, setPath] = useState(location.pathname);
  const load = useCallback(() => {
    setState('loading');
    request<Me>('GET', '/v1/me').then(
      user => { setMe(user); setState('in'); },
      e => { setError(message(e)); setState(['unauthorized', 'access_revoked'].includes((e as { code?: string }).code ?? '') ? 'out' : 'failed'); },
    );
  }, []);
  useEffect(() => {
    load();
    const back = () => setPath(location.pathname);
    const out = () => { setMe(null); setState('out'); };
    window.addEventListener('popstate', back);
    window.addEventListener(SIGNED_OUT, out);
    return () => { window.removeEventListener('popstate', back); window.removeEventListener(SIGNED_OUT, out); };
  }, [load]);
  const go = useCallback((to: string) => { history.pushState(null, '', to); setPath(new URL(to, location.origin).pathname); window.scrollTo?.(0, 0); }, []);
  const session = useMemo(() => ({ request, me, go }), [me, go]);
  if (state === 'loading') return <p className="console-sign-in" role="status">Loading…</p>;
  if (state === 'failed') return <div className="console-sign-in ent"><Problem text={error} retry={load} /></div>;
  if (state === 'out' || !me) return <SignIn onDone={() => { if (path === '/sign-in') go('/'); load(); }} />;
  return <SessionContext.Provider value={session}><Shell path={path === '/sign-in' ? '/' : path} me={me} onSignedOut={() => setState('out')} /></SessionContext.Provider>;
}

const REASONS: Record<string, string> = {
  emailNotVerified: 'Your identity provider has not verified your email address.',
  domainNotAllowed: 'This email domain is not allowed for this organization.',
  notWorkspaceAccount: 'Use your work account.',
  mfaRequired: 'Your organization requires a second factor. Set it up with your identity provider.',
  deactivated: 'Your account is deactivated.',
  addressReassigned: 'This email address belongs to another identity. Ask your administrator.',
  noAccount: 'You do not have an account here yet. Ask your administrator.',
  noEmail: 'Your identity provider did not send an email address.',
};

export function SignIn({ onDone }: { onDone: () => void }) {
  const [slug, setSlug] = useState(() => { try { return localStorage.getItem('lmcode-console-organization') ?? ''; } catch { return ''; } });
  const [options, setOptions] = useState<{ organization: { name: string }; connections: { id: string; name: string }[]; codes: boolean } | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const reason = new URLSearchParams(location.search).get('error');
  const [error, setError] = useState(reason ? REASONS[reason] ?? 'The sign-in did not work. Try again.' : '');
  const run = async (event: FormEvent, action: () => Promise<void>) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try { await action(); } catch (e) { setError(message(e)); }
    setBusy(false);
  };
  return (
    <main className="console-sign-in ent"><div>
      <h1>LM Code Enterprise</h1>
      <Panel title="Sign in">
        <form onSubmit={event => run(event, async () => {
          setOptions(await request('GET', `/v1/auth/options?organization=${encodeURIComponent(slug.trim())}`));
          try { localStorage.setItem('lmcode-console-organization', slug.trim()); } catch { /* private window */ }
        })}>
          <div className="ent-field"><label htmlFor="organization">Organization</label><input id="organization" required autoFocus autoComplete="organization" value={slug} onChange={event => { setSlug(event.target.value); setOptions(null); }} /></div>
          {!options && <div className="ent-modal-actions"><button type="submit" className="primary" disabled={busy}>Continue</button></div>}
        </form>
        {options && (
          <>
            <div className="console-stack">{options.connections.map(item => (
              <a key={item.id} className="primary" href={`/v1/auth/oidc/start?organization=${encodeURIComponent(slug.trim())}&connection=${item.id}`}>Sign in with {item.name}</a>
            ))}</div>
            <form onSubmit={event => run(event, async () => { await request('POST', '/v1/auth/code', { organization: slug.trim(), code: code.trim() }); onDone(); })}>
              <div className="ent-field"><label htmlFor="code">{options.codes ? 'One-time code' : 'Recovery code'}</label><input id="code" required autoComplete="one-time-code" value={code} onChange={event => setCode(event.target.value)} />
                {!options.codes && <p>This organization requires single sign-on. Only recovery codes from the server’s operator work here.</p>}</div>
              <div className="ent-modal-actions"><button type="submit" className="secondary" disabled={busy}>Use code</button></div>
            </form>
          </>
        )}
        {error && <Problem text={error} />}
      </Panel>
    </div></main>
  );
}

function Shell({ path, me, onSignedOut }: { path: string; me: Me; onSignedOut: () => void }) {
  const { go } = useSession();
  const [menu, setMenu] = useState(false);
  const [inbox, setInbox] = useState(false);
  const [unread, setUnread] = useState(me.unreadNotifications);
  const [theme, setTheme] = useState(savedTheme());
  const has = (needs: string[]) => !needs.length || needs.some(need => me.permissions.includes(need) || me.scoped.some(grant => grant.permissions.includes(need)));
  const routes = ROUTES.filter(route => has(route.needs));
  const route = ROUTES.find(item => item.path === path);
  const share = /^\/shared\/([\w-]+)$/.exec(path)?.[1];
  const title = share ? 'Shared item' : route?.label ?? 'Not found';
  useEffect(() => { document.title = `${title} · LM Code Enterprise`; setInbox(false); }, [title, path]);
  const open = (event: MouseEvent, to: string) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button) return;
    event.preventDefault();
    setMenu(false);
    go!(to);
  };
  const dark = theme === 'dark' || (theme === 'system' && document.documentElement.dataset.theme === 'dark');
  return (
    <div className="console ent" data-menu={menu}>
      <a className="console-skip" href="#content">Skip to content</a>
      <nav className="console-nav" aria-label="Administration" onKeyDown={event => { if (event.key === 'Escape') setMenu(false); }}>
        <span className="console-brand">{me.organization.name}<small>LM Code Enterprise</small></span>
        {routes.map(({ path: to, label, icon: Icon }) => <a key={to} href={to} aria-current={to === path ? 'page' : undefined} onClick={event => open(event, to)}><Icon size={16} aria-hidden />{label}</a>)}
      </nav>
      <div onClick={() => menu && setMenu(false)}>
        <header className="console-top">
          <button type="button" className="icon-button" aria-label="Menu" aria-expanded={menu} onClick={event => { event.stopPropagation(); setMenu(!menu); }}><Menu size={18} /></button>
          <span className="console-account">{me.user.email}</span>
          <button type="button" className="icon-button" aria-label={`Notifications, ${unread} new`} aria-expanded={inbox} onClick={() => setInbox(!inbox)}><Bell size={16} />{unread > 0 && <span className="console-count">{unread}</span>}</button>
          <button type="button" className="icon-button" aria-label={dark ? 'Use light theme' : 'Use dark theme'} onClick={() => { const next = dark ? 'light' : 'dark'; applyTheme(next); setTheme(next); }}>{dark ? <Sun size={16} /> : <Moon size={16} />}</button>
          <button type="button" className="icon-button" aria-label="Sign out" onClick={() => void request('POST', '/v1/auth/sign-out').then(onSignedOut, onSignedOut)}><LogOut size={16} /></button>
        </header>
        <main id="content" className="console-main" tabIndex={-1}>
          {inbox && <Notifications onRead={() => setUnread(0)} />}
          <Suspense fallback={<p role="status" className="ent-empty">Loading…</p>}>
            {share ? <SharedItem key={share} /> : route ? has(route.needs) ? <route.page key={path} /> : <PageHead title={route.label} note="Your role does not include this page." /> : <PageHead title="Not found" note="This page does not exist." />}
          </Suspense>
        </main>
      </div>
    </div>
  );
}

interface Notice { id: number; title: string; link: string | null; createdAt: string; readAt: string | null }

function Notifications({ onRead }: { onRead: () => void }) {
  const { go } = useSession();
  const list = useLoad<Notice[]>('/v1/notifications');
  const last = list.data?.[0];
  return (
    <Panel title="Notifications" action={last && list.data?.some(item => !item.readAt) && <button type="button" className="secondary" onClick={() => void request('POST', '/v1/notifications/read', { through: last.id }).then(() => { onRead(); list.reload(); })}>Mark all as read</button>}>
      <Load from={list}>{items => (
        <ul className="ent-list">
          {items.slice(0, 20).map(item => <li key={item.id}><span>{item.link ? <button type="button" className="ent-link" onClick={() => go!(item.link!)}>{item.title}</button> : item.title}{!item.readAt && <span className="sr-only"> (new)</span>}</span><small>{when(item.createdAt)}</small></li>)}
          {items.length === 0 && <li>Nothing new</li>}
        </ul>
      )}</Load>
    </Panel>
  );
}
