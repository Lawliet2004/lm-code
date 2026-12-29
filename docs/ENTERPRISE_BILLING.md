# Usage and budgets

## Where numbers come from

| Basis | Meaning |
| --- | --- |
| Reported | The provider returned token counts |
| Estimated | The provider returned none. LM Code counted the text it sent and received |
| Unknown | Nothing is known, for example for an agent on a subscription |

The console shows the three separately. An unknown value is shown as "Unknown"
and never as zero. LM Code does not estimate tokens or cost for agents that
use a subscription, because their requests are not visible.

## Prices

LM Code has no built-in prices, because contracts differ. Add them in
**Budgets → Prices**, in US dollars per million tokens, for a provider and a
model. `*` matches any text and the most specific price wins. A new price
applies from now on. Without a price the cost is unknown.

Provider names are the ones in [policies](ENTERPRISE_POLICIES.md#rules), such
as `api:openai` or `gateway:<provider name>`.

## Budgets

| Setting | |
| --- | --- |
| Applies to | Organization, department, team, project, person, provider or model |
| Period | Daily, monthly, or a number of days. In UTC |
| Limit | Soft: notifies. Hard: stops requests before they are sent |
| Unknown cost | Can be stopped as well, for models without a price and unmeasured agents |
| Notifications | At the percentages you choose, once per period |

A request can count against several budgets. All of them must have room.

**No overspending through parallel requests.** Before a request is sent, the
server reserves its highest possible cost in the database. After the answer it
replaces the reservation with the real cost. If the answer never arrives, the
reservation is charged after a while, because the provider may have done the
work. Every usage record has an ID, so repeating it does not charge twice.

The real cost can be higher than the reservation if a provider bills more
output than the request allowed. The next request is then stopped.

**Offline.** Without the server there is no reservation. The policy setting
`spending.withoutBudgetCheck` decides whether paid requests are allowed then.

**More money.** People who reach a limit can ask for more, with a reason. A
billing administrator decides, not the person who asked. The extra amount
applies to the current period.

## Reports

**Usage Analytics** groups by model, provider, person, team, project, cost
label, feature, day or month, and exports CSV and JSON. **Unusual spending**
lists days that cost at least twice the median of the four weeks before.
The forecast extends the current rate to the end of the period.

This is a control and a report, not an invoice. Compare it with the invoice of
your provider.
