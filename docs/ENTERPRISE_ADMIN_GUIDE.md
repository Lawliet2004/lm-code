# Administration guide

Installation is described in [deployment](ENTERPRISE_DEPLOYMENT.md). Every page
of the console has the same name as in this guide.

## First hour

1. **Create the organization** on the server:
   `lmcode-enterprise-server create-organization acme "Acme" you@example.com`.
   The short name `acme` is what people enter to join.
2. **Sign in** to the console with the setup code. It works once.
3. **Members → Invite member**: add a second owner.
4. **Integrations → Single sign-on**: connect your identity provider
   ([how](ENTERPRISE_AUTHENTICATION.md)). Test it before you require it in
   **Settings**.
5. **Teams**: create departments, teams and projects, or let SCIM do it. Give
   each project its Git address as a matcher, such as `github.com/acme/shop`.
6. **Policies → Add policy**: start from a template, read what it asks you to
   check, publish it and assign it to a pilot team.
7. **Policies → Simulation**: ask for a few typical requests.
8. **Join with one device** and work with it for a day.
9. **Data Protection** and **Usage Analytics**: see what the policy did. Then
   assign it to the organization.

## Everyday tasks

| Task | Where |
| --- | --- |
| Somebody leaves | Deactivate them at the identity provider (SCIM) or in **Members**. Sessions end at once |
| A device is lost | **Devices → Revoke** |
| Somebody cannot do something | **Policies → Effective policy** for the person shows the rule and the policy |
| Held-back content or more budget | **Approvals** |
| An incident | **Security Incidents**: assign, look at the related events in **Audit Logs**, resolve with a note |
| A new model | **Models** for the gateway, and the list of allowed models in the policy |
| Which devices are behind | **Deployment** |

## Manage devices with a file

A file that only administrators can change keeps a device in the organization,
even if the user deletes the app's data. Distribute it with your device
management.

| System | Path |
| --- | --- |
| Linux | `/etc/lmcode/managed.json`, owned by root, mode 644 |
| macOS | `/Library/Application Support/LM Code/managed.json` |
| Windows | `C:\ProgramData\LM Code\managed.json`, writable for administrators only |

**With a server.** People sign in and get their own policies.

```json
{
  "schema": "lmcode.managed/1",
  "organizationId": "4b0f…",
  "organizationName": "Acme",
  "serverUrl": "https://ai.example.com",
  "trustedKeys": [{ "keyId": "…", "publicKey": "…" }]
}
```

**Without a network.** **Deployment → Download managed.json** creates a
complete file with the policies of the whole organization. It contains the
values above, so use it as the source for the first form as well. It has an end
time: replace the file before that.

A damaged file does not free the device. It stops models, agents and tools
until the file is correct. The app warns if ordinary users can change the file.

## Choose agents deliberately

Codex, Claude Code and other agents talk to their provider directly. LM Code
sees the user's message, but not what the agent reads and sends afterwards.
With content inspection in the policy, agents are therefore refused. You can:

- leave it like that and offer API models or the gateway,
- accept an agent in `agents.acceptUnenforced` and use the provider's own
  business controls for the rest,
- limit account types, so only business accounts are used. An agent that does
  not report its account type counts as unknown and is refused by such a list.

## Problems

| Symptom | Reason |
| --- | --- |
| Device shows "No usable policy" | It could not check the signature or never got a policy. **Settings → Policy synchronization** names the reason |
| Rules of another project apply | The folder does not match a project, so all projects of the user apply. Add a matcher |
| Nobody finds a document | The source shows documents that are "closed to everyone". See [knowledge](ENTERPRISE_KNOWLEDGE.md#access) |
| Cost is unknown | Add a price for the provider and model |
| A budget stops everybody | **Budgets → Edit**, or approve a request for more |
| An event destination fails | **Integrations → History**. Events wait and are sent later |
