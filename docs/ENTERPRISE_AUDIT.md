# Audit

## What is recorded

Sign-in, membership, devices, model use, tool calls, permission decisions,
policy changes and violations, sensitive content, file access, connectors,
administration, exports, scheduled tasks, budgets, knowledge, shared resources,
collaboration and gateway requests.

Each event has an ID, two times (when it happened, when it arrived), user,
device, project, category, action, target, outcome, whether it ran, policy and
version, and a correlation ID that connects the events of one operation.

Events never contain prompts, answers, code, file contents or credentials.
Metadata fields that look like one are removed before an event is stored.

## Why changes are visible

- Each event contains the SHA-256 hash of the one before it.
- Database triggers refuse to change or delete events. Only the retention job
  can remove the oldest ones, and it keeps the last hash.
- Every hour the server signs the current end of the chain and records the
  signature as the event `audit.checkpoint`.
- **Check integrity** in the console, or `verify-audit <organization>` on the
  server, computes everything again.

Someone with full control over the server and its keys could still rebuild the
chain. To exclude that, send events to another system: a webhook that includes
the category *administration* also delivers the signed checkpoints.

## Devices

A device keeps its own chain and sends events every 30 seconds. While it is
offline it keeps up to 100,000. Beyond that the oldest are dropped, and the
number is reported. The server ignores repeated events and opens an incident
when some are missing. With `audit.required`, work stops when events cannot be
stored.

## Send events elsewhere

| Way | How |
| --- | --- |
| Webhook | JSON batches with an HMAC-SHA-256 signature over the time and the body |
| Splunk | HTTP Event Collector |
| Pull | `GET /v1/audit/stream` with an event stream token and a cursor |
| Files | CSV or JSON from the console, with the current filters |

Delivery moves forward only when the receiver has accepted a batch. Failures
are repeated after 30 seconds up to one hour, without giving up, and the
console shows them. A batch can arrive twice, so use the event ID.

Check a webhook signature like this:

```python
sent, timestamp = headers["x-lmcode-signature"], headers["x-lmcode-timestamp"]
expected = "v1=" + hmac.new(secret, f"{timestamp}.{body}".encode(), hashlib.sha256).hexdigest()
valid = hmac.compare_digest(sent, expected) and abs(time.time() - int(timestamp)) < 300
```

## Incidents

Blocked or removed sensitive content, protected files, unapproved providers and
models, other refusals, missing events, failed policies and reused session
tokens open incidents. Similar events of one person and device join the open
incident. Work on it: assign, acknowledge, resolve with a note.

## Retention, deletion and evidence

- Set the retention for events and usage in **Settings**.
- A deletion request erases a person's data after a waiting period. Their
  events stay until their own retention ends and then only contain a random ID.
- **Download evidence** gives an archive with configuration, roles, policies,
  devices and verification results. It can support SOC 2, ISO 27001 or GDPR
  work. LM Code is not certified for any of them.
