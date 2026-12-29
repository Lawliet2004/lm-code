import { count, money, useLoad, useSession } from '../../../../src/enterprise/api';
import { DayChart, Meter, Ranking } from '../../../../src/enterprise/charts';
import { Health } from '../../../../src/enterprise/Providers';
import { Badge, Load, PageHead, Panel, Stat } from '../../../../src/enterprise/ui';

export interface Budget {
  id: string; name: string; scope: string; scopeValue: string | null; scopeLabel: string | null; period: string; periodDays: number | null; limitMicros: number; hard: boolean;
  blockUnmeasured: boolean; thresholds: number[]; enabled: boolean;
  current: { startsAt: string; endsAt: string; spentMicros: number; reservedMicros: number; extraMicros: number; forecastMicros: number | null };
}
interface Answer {
  members?: { total: number; active30Days: number };
  devices?: { total: number; upToDate: number; failed: number };
  spend?: { pricedMicros: number | null; estimatedMicros: number | null; requestsWithoutCost: number; requests: number; failed: number };
  models?: { provider: string; model: string; requests: number }[];
  trend?: { date: string; requests: number; costMicros: number | null }[];
  budgets?: Budget[];
  incidents?: { open: number; serious: number };
  violations30Days?: number;
  pendingApprovals?: number;
  providers?: { name: string; health: string; checkedAt: string | null; error: string | null }[];
  failingWebhooks?: number;
}

export default function Overview() {
  const { go, me } = useSession();
  const answer = useLoad<Answer>('/v1/overview');
  return (
    <>
      <PageHead title="Overview" note={me?.organization.name} />
      <Load from={answer}>{data => (
        <>
          <div className="ent-stats">
            {data.members && <Stat label="Active users" value={count(data.members.active30Days)} note={`of ${count(data.members.total)} members, last 30 days`} onOpen={() => go!('/members')} />}
            {data.devices && <Stat label="Managed devices" value={count(data.devices.total)} note={data.devices.failed ? `${data.devices.failed} failed to apply the policy` : `${data.devices.upToDate} up to date`} tone={data.devices.failed ? 'bad' : 'plain'} onOpen={() => go!('/devices')} />}
            {data.spend && <Stat label="AI spending this month" value={money((data.spend.pricedMicros ?? 0) + (data.spend.estimatedMicros ?? 0))} onOpen={() => go!('/usage')}
              note={data.spend.requestsWithoutCost ? `${count(data.spend.requestsWithoutCost)} of ${count(data.spend.requests)} requests have no known cost` : `${count(data.spend.requests)} requests`} tone={data.spend.requestsWithoutCost ? 'warn' : 'plain'} />}
            {data.violations30Days !== undefined && <Stat label="Policy violations" value={count(data.violations30Days)} note="Last 30 days" onOpen={() => go!('/data-protection')} />}
            {data.incidents && <Stat label="Open incidents" value={count(data.incidents.open)} note={data.incidents.serious ? `${data.incidents.serious} high or critical` : 'None are serious'} tone={data.incidents.serious ? 'bad' : 'plain'} onOpen={() => go!('/security-incidents')} />}
            {data.pendingApprovals !== undefined && <Stat label="Waiting for approval" value={count(data.pendingApprovals)} onOpen={() => go!('/approvals')} />}
          </div>
          {data.trend && (
            <div className="console-columns">
              <Panel><DayChart title="Requests per day" dates={data.trend.map(day => day.date)} series={[{ name: 'Requests', value: index => data.trend![index].requests }]} format={count} empty="No requests in the last 30 days." /></Panel>
              <Panel><DayChart title="Cost per day" dates={data.trend.map(day => day.date)} series={[{ name: 'Cost', value: index => data.trend![index].costMicros ?? 0 }]} format={money} empty="No cost recorded in the last 30 days." /></Panel>
            </div>
          )}
          <div className="console-columns">
            {data.models && <Panel title="Most used models" note="Requests this month"><Ranking label="Most used models" rows={data.models.map(item => ({ name: `${item.model || 'Not reported'} · ${item.provider}`, value: item.requests }))} format={count} empty="No model was used yet." /></Panel>}
            {data.budgets && <Panel title="Budgets" action={<button type="button" className="secondary" onClick={() => go!('/budgets')}>All budgets</button>}>
              {data.budgets.length === 0 && <p className="ent-empty">No budget yet.</p>}
              {data.budgets.slice(0, 6).map(budget => <BudgetLine key={budget.id} budget={budget} />)}
            </Panel>}
            {data.providers && <Panel title="Service health">
              <ul className="ent-list">
                {data.providers.map(item => <li key={item.name}><span>{item.name}{item.error && <small>{item.error}</small>}</span><Health value={item.health} /></li>)}
                {data.providers.length === 0 && <li>The gateway has no provider.</li>}
                {data.failingWebhooks !== undefined && <li><span>Event delivery</span>{data.failingWebhooks ? <Badge tone="bad">{data.failingWebhooks} failing</Badge> : <Badge tone="good">Working</Badge>}</li>}
              </ul>
            </Panel>}
          </div>
        </>
      )}</Load>
    </>
  );
}

export function BudgetLine({ budget }: { budget: Budget }) {
  const { current } = budget;
  const limit = budget.limitMicros + current.extraMicros;
  return (
    <div>
      <div className="ent-pairs"><span>{budget.name}</span><span>{money(current.spentMicros)} of {money(limit)}</span></div>
      <Meter label={budget.name} value={current.spentMicros} held={current.reservedMicros} limit={limit} />
    </div>
  );
}
