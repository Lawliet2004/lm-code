import { ChartNoAxesColumn, CircleDot, GitPullRequest, Settings } from 'lucide-react';
import { useAppSettings, type AppSettings } from '../lib/appSettings';
import type { Page } from './Sidebar';

const shortcuts: { target: Page; label: string; icon: typeof Settings; shown?: keyof AppSettings }[] = [
  { target: 'general', label: 'Open settings', icon: Settings },
  { target: 'pull-requests', label: 'Pull requests', icon: GitPullRequest, shown: 'dockPulls' },
  { target: 'issues', label: 'Issues', icon: CircleDot, shown: 'dockIssues' },
  { target: 'usage', label: 'Usage limits', icon: ChartNoAxesColumn, shown: 'dockUsage' },
];

export function TabDock({ page, onPage }: { page: Page; onPage: (page: Page) => void }) {
  const settings = useAppSettings();
  const active = page !== 'chat' && !shortcuts.some(item => item.target === page) ? 'general' : page;
  return (
    <nav className="app-dock" aria-label="Main navigation">
      {shortcuts.filter(item => !item.shown || settings[item.shown]).map(({ target, label, icon: Icon }) => (
        <button
          key={target}
          aria-label={label}
          aria-current={active === target ? 'page' : undefined}
          onClick={() => onPage(target)}
          title={label}
        >
          <Icon size={18} aria-hidden="true" />
        </button>
      ))}
    </nav>
  );
}
