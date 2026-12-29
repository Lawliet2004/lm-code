# Roles and permissions

The server checks a permission for every protected operation. The console hides
what a person cannot use, but that is only for convenience.

## Built-in roles

| Role | For | Cannot |
| --- | --- | --- |
| Organization Owner | Everything. Only an owner can add an owner, and the last one cannot be removed | |
| Administrator | People, teams, devices, providers, resources. Drafts policies | Publish policies, change audit settings, manage budgets |
| Security Administrator | Policies, sign-in, devices, audit, incidents, approvals of content | Manage people or roles, manage budgets |
| Billing Administrator | Budgets, prices, approvals of spending | Read policies or audit events |
| Team Manager | Projects and members of assigned teams, and their usage | Act outside these teams |
| Developer | AI, knowledge, resources, sharing | Administer |
| Auditor | Reads configuration, events and usage, and exports events | Change anything |
| Read-only Member | Reads projects, knowledge and shared items | Change anything |

The duties are split on purpose: apart from an owner, nobody can both loosen a
rule and remove the evidence. For a stricter setup, keep the number of owners
small and require a second person to publish policies.

## Custom roles

Choose single permissions in **Roles**. You can only grant what you hold
yourself, so nobody can raise their own access. A role can be given for the
whole organization, one team or one project. Some permissions only make sense
for the whole organization and have no effect in a team or project role.

**Roles → History** shows who gave which role to whom and when. The page of a
member shows the permissions that result from all roles.

## Permissions

`organization.read/manage`, `members.read/manage`, `teams.read/manage`,
`projects.read/manage`, `roles.read/manage/assign`, `identity.manage`,
`devices.read/manage`, `policies.read/write/publish`, `providers.read/manage`,
`audit.read/export/manage`, `incidents.read/manage`, `approvals.security`,
`usage.read`, `budgets.read/manage`, `approvals.budget`,
`integrations.manage`, `knowledge.read/manage`,
`resources.read/write/approve`, `sharing.read/create`, `gateway.use`.

## Tokens

Keys and tokens for SCIM, event streams and the gateway each open one part of
the API only. A gateway key acts for its owner, with that person's policies and
budgets, and stops working when the account is deactivated.
