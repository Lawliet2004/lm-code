# Limitations

What this version does not do, or what nobody has verified yet.

## Not verified with the real service

These parts have automated tests against local stand-ins. Nobody has connected
them to the real service yet:

- Identity providers: Entra ID, Okta, Google Workspace, Keycloak, SAML brokers,
  and their SCIM clients
- AI providers behind the gateway
- GitHub, GitLab, Confluence, Notion, SharePoint
- Splunk and other receivers of events
- The managed file on Windows and macOS, and the desktop changes on both
- A real Kubernetes cluster, more than one server under load, and failover
- Large organizations. There was no load test

There was no independent security review and no accessibility audit with a
screen reader. Nobody has seen the console and the new settings pages rendered,
because browser previews were declined for this project. Look at them in light
and dark mode and in a narrow window before you roll them out.

## Enforcement on devices

- Rules of the app are not isolation. A permitted program can read any file and
  open any connection that the user can.
- A user with full control of the device can change the app or delete both
  records of the organization. The managed file, owned by an administrator,
  prevents the second.
- Without a managed file, the first sign-in trusts the server's signing key
  because of its TLS certificate.
- A project is recognized by folder name and Git remote. Someone can change
  both. Put rules that must always hold into an organization policy.
- An address on the same computer counts as local, even if a program there
  forwards requests to the internet.
- A confirmation is remembered until the app closes.

## Connected agents and voice

- LM Code does not see what agents send and receive after the user's message.
  Their traffic is not inspected, and files they read are not recorded.
- Usage of agents is recorded only if the agent reports it. Voice use is not
  measured.
- An agent that does not report its account type counts as unknown.
- Grok and OpenCode cannot be limited to every approval mode and are refused
  when a policy needs one they lack.
- Dictation and Live Voice are refused when content must be inspected.
- The mode menu of an agent does not lock single modes. It shows a note, and
  the app lowers the mode when the agent starts.

## Content inspection

- Patterns find typical formats. They miss names, unusual secrets and text in
  other encodings, and sometimes report harmless text.
- Images, audio, archives and scanned documents are not read.
- Model output is not inspected.

## Server

- Rate limits count for each server process, not together.
- Meaning-based search compares vectors in the server's memory. It suits
  thousands of documents, not millions.
- Git, GitHub, GitLab and Notion do not report readers in a usable form. An
  administrator states who may search these sources.
- Confluence pages that are limited to groups are closed to everyone.
- Notifications appear in the console only. There is no email.
- Prices are entered by hand.
- Migrations only move forward. Go back by restoring a backup.
- Desktop settings cannot export usage or events. Use the console.
- Shared plugins, connectors and agent configurations are shown on the device.
  The user sets them up.
- Events that still wait on a device are lost when the user leaves the
  organization while offline. If the policy requires audit, leaving waits for the
  server.

## Dependencies

- `rsa` has an advisory without a fix (RUSTSEC-2023-0071). It concerns private
  key operations. The server only verifies signatures with public keys.
- `chrono` is reported as unmaintained (RUSTSEC-2026-0543). That is a warning,
  not a vulnerability.
- `npm audit` reports 15 advisories (1 critical, 11 high) for packages that the
  desktop app used before the enterprise edition, mainly below `mermaid`,
  `@excalidraw/excalidraw` and `cross-spawn`. The enterprise edition added no
  npm package, and none of these is in the console. Update them separately.

## Before production

1. Test your identity provider, AI providers and sources in a separate
   organization.
2. Practise a restore and the loss of the server.
3. Have the security of the setup reviewed.
4. Set up monitoring for `/readyz`, `/metrics`, backups and event delivery.
5. Sign and distribute your own build of the desktop app for each system.
6. Decide with your data protection officer how long events and usage are kept.

No setting or template makes an organization compliant with SOC 2, ISO 27001,
GDPR, HIPAA or PCI DSS.
