import { ChartNoAxesColumn, CircleDot, GitPullRequest, Settings } from 'lucide-react';
import type { Page } from './Sidebar';

const shortcuts = [
  { target: 'general', label: 'Open settings', icon: Settings },
  { target: 'pull-requests', label: 'Pull requests', icon: GitPullRequest },
  { target: 'issues', label: 'Issues', icon: CircleDot },
  { target: 'usage', label: 'Usage limits', icon: ChartNoAxesColumn },
] as const;

export function TabDock({ page, onPage }: { page: Page; onPage: (page: Page) => void }) {
  const active = page !== 'chat' && !shortcuts.some(item => item.target === page) ? 'general' : page;
  return (
    <nav className="app-dock" aria-label="Main navigation">
      {shortcuts.map(({ target, label, icon: Icon }) => (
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
