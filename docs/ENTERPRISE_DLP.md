# Data protection

LM Code inspects text on the device, or on your gateway, before it is sent. It
never sends content to another service to find out whether it is sensitive.

## What is found

| Group | Detectors |
| --- | --- |
| Credentials | API keys, access tokens, private keys, passwords, connection strings, cloud credentials, authorization headers, secret environment variables |
| Personal data | Email addresses, phone numbers, national identity numbers, bank accounts, payment cards (with check digits) |
| Your own | Regular expressions, project names and codes, notices that mark restricted source code |

Detection uses patterns, checksums and context. It finds typical formats. It
misses secrets without a recognizable form and names of people, and it can
report harmless text. Test your rules with the simulation.

## What happens

| Action | Result |
| --- | --- |
| Allow | Nothing |
| Warn | It is sent, the user sees a notice, and an event is recorded |
| Confirm | The user must agree first |
| Redact | The match is replaced before sending. The conversation on the device keeps the original |
| Require approval | It is held back. The user can ask an administrator, who sees the type and the reason but not the content. The approval covers one resend of the same content |
| Block | It is not sent |

The strongest action of all policies applies. A user is asked once for each
secret in a conversation, and never for "block".

## What is inspected

| Content | Where |
| --- | --- |
| Messages, history, summaries, attachments as text, tool results, terminal output, diffs, retrieved documents, subagent context, scheduled and background work | The complete request, directly before it is sent to an API model |
| Arguments of connectors, web tools and integrations | Before the call. Arguments cannot be redacted, so the call stops instead |
| Files | When a tool or the user opens them |
| Exports | Before the file is written |
| Shared conversations and files | On the device and again on the server |
| Requests to the gateway | On the server, after the complete request was received |
| Messages to connected agents, including corrections while the agent works | Only the user's message. It is never changed: the agent gets it as written, or not at all |

Special cases:

- **Encoded text.** Base64 and percent encoding are decoded once more and
  inspected. Other encodings and encryption are not recognized.
- **Streams.** Requests are inspected as a whole, so a secret cannot hide
  between two parts. Model output is not inspected.
- **Images, audio, archives, binary files.** They cannot be read as text. The
  setting `uninspectable` decides what happens to them.
- **Very large content.** Above `maxInspectBytes` it counts as uninspectable.
- **Voice.** Speech cannot be inspected before it is sent, so Live Voice and
  dictation are refused when a policy requires inspection.

## Protected files

Groups you can switch on: `.env` files, SSH keys, certificates and keystores,
credential files, cloud configuration, Terraform state, database backups and
secret folders. Add your own patterns with separate rules for reading and
writing. `.env.example` and similar templates stay readable.

The rules apply to file tools, search, attachments, the editor, the Git panel,
paths inside shell commands, and links that point to a protected file. A
protected file does not appear in search results.

A program that was allowed to run can still open any file the user can open.
LM Code does not isolate it from the file system.

## Classification

The levels are Public, Internal, Confidential and Restricted. A level can come
from the organization's default, a project, a folder, a path, a file type, a
detector or a shared document. The highest one counts.

- `externalMax` is the highest level that may leave the organization.
- `ceilings` limit single providers, models, tools and connectors.
- A conversation takes the highest level it has seen and never goes down.
  Subagents and summaries inherit it.

## What is recorded

An event contains the detector, the action, the number of matches and the
policy. It never contains the match, the text around it, prompts or code.
