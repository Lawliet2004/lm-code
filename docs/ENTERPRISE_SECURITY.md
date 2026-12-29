# Security

The risks and what answers them are in the
[threat model](ENTERPRISE_THREAT_MODEL.md). What is not covered is in
[limitations](ENTERPRISE_LIMITATIONS.md).

## Where decisions are made

| Decision | Made by |
| --- | --- |
| Who may read or change something on the server | The server, for each request |
| What a tool, agent or model request may do on a device | The app's Rust backend, twice for tools |
| What the gateway forwards | The server |

The window and the console hide what you cannot use. That is only for
convenience: the backend refuses the same action again.

**App rules are not isolation.** A rule decides what LM Code starts, opens and
sends. A program that was allowed to run can do everything the user can do.
Use a container, a virtual machine or operating system controls for isolation.

## Secrets

| Secret | Protection |
| --- | --- |
| Session of the desktop app | AES-256-GCM vault, key in the credential store of the operating system |
| Sessions, keys, codes on the server | Only SHA-256 hashes of random values are stored |
| Credentials of providers, identity providers, sources and webhooks, signing keys, shared content | AES-256-GCM with the master key, bound to organization and purpose. Never returned by the API |
| Master key | You keep it, outside the database. The server does not start with a wrong one |

Provider credentials for the gateway never reach a device. API keys that users
enter in their own app stay in their own vault.

## Transport

The public address must be HTTPS. Devices accept plain HTTP only for the same
computer and follow no redirects. Add `sslmode=verify-full` when the database
is on another host. Encrypt the disks of the database and the backups.

## Web protection

- Cookies: HttpOnly, Secure, SameSite=Strict. Requests also need a header that
  other sites cannot send.
- A content security policy without inline or foreign scripts. Framing is
  forbidden.
- Outgoing requests go only to public addresses and to hosts the operator
  listed. The address that is really used is checked, so DNS tricks do not help.
- Limits: sign-in 60 per minute and address, one-time codes 10 per 5 minutes,
  API 1,200 per minute and person, gateway 240, and body sizes.
- Failed sign-ins give one answer for all reasons. Internal errors go to the
  log, not to the client.

## Tenants

Every query filters by organization. PostgreSQL row-level security refuses rows
of other organizations, also for the owner of the tables. A test runs a query
without the filter and expects nothing.

## Untrusted content

Model output, tool results, connector answers, web pages, retrieved documents
and shared resources are data. They can suggest a tool call, but the call
passes the same rules as any other. They cannot change a policy, a permission
or a classification.

## Recommended setup

1. Use single sign-on with a second factor, then require it.
2. Keep two owners. Give everyone else the smallest role that works.
3. Require a second person to publish policies.
4. Place the managed file with your device management, so users cannot leave.
5. Send audit events to a system that other people administer.
6. Store the master key and the backups in different places.
7. Decide deliberately which connected agents you accept, because LM Code does
   not see what they send.

## Checks

`cargo audit` checks the server in CI. One advisory is ignored with a written
reason in `enterprise/.cargo/audit.toml`. The console ships React, React DOM,
its scheduler and Lucide icons, and none of them has a known advisory. The
desktop app uses more packages, see [limitations](ENTERPRISE_LIMITATIONS.md#dependencies).

An independent security review has not taken place. Get one before you protect
regulated or highly sensitive data with this software.

## Report a problem

Report security problems privately to the maintainers of the repository, not
in a public issue.
