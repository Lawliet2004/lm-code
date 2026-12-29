import { Building2 } from 'lucide-react';
import { useManaged } from './status';
import './enterprise.css';

/** The organization's name in the sidebar, so it is always clear who sets the rules. */
export default function ManagedBadge({ onOpen }: { onOpen: () => void }) {
  const managed = useManaged();
  if (!managed) return null;
  const blocked = managed.condition.state !== 'current';
  const state = blocked ? 'AI use is blocked' : managed.expired ? 'Offline limits apply' : 'Managed';
  return (
    <button type="button" className="ent-managed" data-state={blocked ? 'bad' : managed.expired ? 'warn' : undefined} onClick={onOpen}
      aria-label={`${managed.organization.name}: ${state}. Open organization settings`}>
      <Building2 size={14} aria-hidden /><span>{managed.organization.name}</span><small>{state}</small>
    </button>
  );
}
