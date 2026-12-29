import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage } from '../lib/api';

interface Account { host: string; login: string; active?: boolean }
interface Accounts { accounts: Account[]; chosen: Account | null }

const same = (a: Account | null | undefined, b: Account | null | undefined) =>
  !!a && !!b && a.host === b.host && a.login === b.login;

/** Who GitHub sees for actions in this folder. */
export function useGitHubAccount(root?: string) {
  const [value, setValue] = useState<Accounts>();
  const load = useCallback(async () => {
    if (!root) return;
    const result = await api.workspaceGitAction<Partial<Accounts>>(root, { action: 'ghAccounts' });
    setValue({ accounts: result?.accounts ?? [], chosen: result?.chosen ?? null });
  }, [root]);
  useEffect(() => {
    setValue(undefined);
    // The list itself reports a missing CLI or offline mode.
    void load().catch(() => {});
  }, [load]);
  const acting = value?.chosen ?? value?.accounts.find(account => account.active);
  return { ...value, acting, load };
}

export function GitHubAccount({ root, onChanged }: { root: string; onChanged: () => void }) {
  const { accounts, chosen, acting, load } = useGitHubAccount(root);
  const [error, setError] = useState('');
  if (!accounts || (!accounts.length && !chosen)) return null;
  const key = (account: Account) => `${account.host} ${account.login}`;
  async function choose(selected: string) {
    const account = accounts?.find(item => key(item) === selected);
    try {
      await api.workspaceGitAction(root, { action: 'ghChooseAccount', account: account ? { host: account.host, login: account.login } : null });
      setError('');
      await load();
      onChanged();
    } catch (e) { setError(errorMessage(e)); }
  }
  const active = accounts.find(account => account.active);
  const missing = chosen && !accounts.some(account => same(account, chosen));
  return <>
    <select aria-label="GitHub account" title="Used for GitHub requests in this project. Git pushes use your Git credentials."
      value={chosen ? key(chosen) : ''} onChange={event => void choose(event.target.value)}>
      <option value="">{active ? `${active.login} (GitHub CLI default)` : 'GitHub CLI default'}</option>
      {missing && <option value={key(chosen)}>{chosen.login} (signed out)</option>}
      {accounts.map(account => <option key={key(account)} value={key(account)}>
        {account.login}{account.host !== 'github.com' && ` on ${account.host}`}
      </option>)}
    </select>
    {acting && <span className="sr-only">Acting as {acting.login}</span>}
    {error && <span role="alert">{error}</span>}
  </>;
}
