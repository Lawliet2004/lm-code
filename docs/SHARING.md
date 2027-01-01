# Sharing and access

Read and steer your threads from a phone or another computer. LM Code opens a small page of its own for that. It is off until you turn it on.

## Pair a device

1. Open **Settings → Sharing & access** and turn on **Let other devices in**.
2. Choose what the device may do, then **Make a link**.
3. Scan the code with the camera, or open the link on the other device.

The link works once and for ten minutes. The device then stays signed in until you sign it out, or until it was away for 30 days. **Add to home screen** in the phone's browser makes it feel like an app.

| It may | Meaning |
| --- | --- |
| Read | See the threads and what agents say |
| Read and write | Also send messages, start threads and stop them |
| Read, write and approve | Also allow what an agent asks for, one request at a time |

You can change this later in the list of devices. LM Code notifies you whenever a device is paired. With **Ask before a new device gets in**, a link alone is not enough: the device sees nothing until you allow it here.

## What the page shows

Threads of the sidebar, their messages, what is running, and requests for permission with the same details as in the window. A new thread starts with the model and tools that new threads get on the computer. Archived threads, side chats, attachments, files, settings and terminals are not there.

## Guests

**Share with a guest** in the menu of a thread makes a link to that one thread for a limited time. A guest never sees another thread. With **suggest**, a guest proposes messages; they wait above your message box until you use or dismiss them, and never reach a model by themselves.

## Other agents and apps

Claude Code, Codex and other programs that speak [MCP](https://modelcontextprotocol.io) can use your threads. Turn sharing on, give the app a name under **Other agents and apps** and choose **Connect**. LM Code shows a command or settings with a key to paste. The key is shown once.

An app that may read can list threads, read them and wait for an answer. One that may also write can start threads, send messages and stop them. Threads it starts use the model, tools and **permissions your new threads have**. An app can never allow what an agent asks for: a thread that needs you waits for you.

**Remove** ends the access at once. An app that is not used for 30 days is removed by itself.

## Messages on your phone

What this computer shows as a notification can also reach you elsewhere. Give an address of [ntfy](https://ntfy.sh), Slack, Discord or Gotify, or allow notifications on a paired device (this needs HTTPS). It names the thread, and says a part of the answer only when your notification settings allow it. An ntfy topic is readable for everybody who knows its name, so let LM Code make one.

## Networks

- **Devices nearby** listens on port 47832 and only answers addresses of private networks. **This computer only** is for a tunnel of your own.
- What an ordinary network carries is not encrypted. At home that is usually fine. In a café or an office, use [Tailscale](https://tailscale.com/download) on both devices and pick its address, which encrypts by itself. **HTTPS through Tailscale** gives the page a real certificate, which phones ask for before they allow notifications.
- A sleeping computer cannot be reached. See **Settings → Maintenance → Keep the computer awake**.
- If a phone cannot open the page, check that both are in the same network and that a firewall allows the port.

**Settings → Environments → Other computers** keeps the addresses of other computers with LM Code and opens their page in the browser panel. The codes are never saved. Through SSH, the other computer can stay on **This computer only**; see [Environments](ENVIRONMENTS.md).

## Security

- A pairing code has 256 random bits. Only hashes of codes and sessions are kept, codes only in memory.
- The session is a cookie that scripts cannot read and that other sites cannot use. Every change needs a header that only the page itself can send.
- The page loads nothing from elsewhere, and text from a thread is never treated as markup.
- Under an organization policy, sharing needs the right to export workspace content.
- Turning sharing off, or signing a device out, counts at once.

## For developers

`src-tauri/src/sharing.rs` is the server, `src-tauri/src/small_http.rs` the request reader it shares with webhooks. The page is `src/device/`. It is built on its own (`npm run build:device`, part of `npm run build`) into `dist/device` and served from the app's own files. It imports the wording and the request preview of the app, so both always say the same. The address for apps is `/mcp` in `sharing/apps.rs`; a key opens only that, and a device's session does not open it. Messages are in `sharing/push.rs`, Tailscale in `sharing/tailnet.rs`. A guest's session names its one thread, and every call checks it. Tests: `cargo test --lib sharing::` and `npx vitest run src/device`.
