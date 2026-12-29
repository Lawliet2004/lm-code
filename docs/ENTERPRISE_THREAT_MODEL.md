# Threat model

## What is protected

Source code and documents, credentials, the rules of the organization, the
evidence of what happened, and money.

## Who could attack

| | Can | Is trusted with |
| --- | --- | --- |
| Outsider | Reach the server's address | Nothing |
| Member | Use the app and API with their role | Their own work |
| Member with administrator rights on the device | Change the app, its files and its memory | Not with rules on that device |
| Administrator | What the role allows | Not alone with rules and evidence |
| Member of another organization on the same server | Use their own organization | Nothing here |
| Author of a document, web page, connector or model answer | Place text that a model reads | Nothing |
| Operator of the server | Everything on the server | The master key and the database |

## Boundaries

```mermaid
flowchart LR
  W[Window, web page] -->|1| B[App backend]
  M[Model, tools, documents] -->|2| B
  B -->|3| S[Server]
  S -->|4| D[(Database)]
  S -->|5| X[Providers, sources, webhooks]
  O[Other organizations] -->|3| S
```

## Threats

| Threat | Answer | What remains |
| --- | --- | --- |
| **Unauthorized access** | SSO, hashed random tokens, short sessions, limits for attempts | A stolen session works until it ends or is revoked |
| **Access across organizations** | Filter in each query, row-level security, keys bound to the organization | A flaw in PostgreSQL or an operator with a privileged role |
| **Gaining rights** | Permission check for each request. Nobody can grant what they do not hold. Only owners make owners | An owner can do everything |
| **Bypassing a policy** | Checks in the backend, a second check directly before a tool runs, all layers count, unknown means strict | See *compromised device* |
| **Return to personal mode** | Missing or broken data locks the app. A marker in a second place remembers the organization | A user with full control can delete both. The managed file prevents that |
| **Old or forged policy** | Ed25519 signature, addressee, revision, end time, clock that never runs backwards | Trust in the first sign-in, unless the managed file pins the key |
| **Stolen credentials** | Vault, encrypted columns, never returned, removed from logs and events | Master key and database together open them |
| **Sensitive data leaves** | Content inspection, protected files, classification, before anything is sent | Patterns miss things. Agents that you accepted are not inspected |
| **Harmful model output** | Output is data. Tool calls need permission | A user can approve something harmful |
| **Harmful connector** | Allow list, argument inspection, results are untrusted | An approved connector sees what it is sent |
| **Prompt injection** | Injected text gets no rights. High classification follows the content | It can still mislead the model within what is allowed |
| **Unauthorized tools** | 22 tool types, single tools, commands, hosts, paths | A permitted shell can do much. It is not isolated |
| **Compromised device** | Revoke device or person, short sessions, gaps in events become incidents | Until then it can act as the user. Its events can be invented |
| **Changed evidence** | Hash chain, triggers, signed checkpoints, delivery to another system | Without external delivery, an operator could rebuild everything |
| **Offline misuse** | Maximum age, strict behaviour afterwards | Revocation reaches an offline device only at the next contact or at the end |
| **Removed people and devices** | Sessions end at once, content is locked at the next contact | As above |
| **Background work** | Same checks. Without a person, *ask* means no | |
| **Shared resources** | Second person, signature, permissions visible, no silent increase | A careless reviewer |
| **Overspending** | Reservation before each request, unique records | A provider that bills more than was requested |
| **Server used to reach internal systems** | Only listed private hosts, address checked at connection, no redirects | Hosts that the operator listed |
| **Overload** | Limits for requests, sizes and time | The limits count for each process. Use a proxy with its own limits |
| **Supply chain** | Lock files, audits in CI, few dependencies | Not independently reviewed |

## Tests for these answers

`tenancy.rs` (organizations, row security, origin of requests), `access.rs`
(rights), `identity.rs` (tokens, sign-in, revocation), `policy.rs` (layers,
signatures, versions), `gateway.rs` (nothing leaves after a refusal),
`spending.rs` (parallel requests), `audit.rs` (changes to the trail),
`knowledge.rs` (readers), and the tests in `src-tauri/src/enterprise`. See the
[test report](ENTERPRISE_TEST_REPORT.md).
