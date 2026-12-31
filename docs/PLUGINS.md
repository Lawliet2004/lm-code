# Plugins

**Settings → Plugins** has ready-made plugins, your own MCP servers, and command tools.

## Marketplace plugins

A marketplace plugin adds MCP servers, skills and rules together. The list is
`src/lib/pluginCatalog.json`; the backend is `src-tauri/src/plugin_bundles.rs`.

- The **+** button downloads and turns on the skills and activates the rules.
  MCP servers that need no account connect at once; the others wait for a
  sign-in or token in the plugin's **MCP servers** tab.
- Connecting a server from a plugin also lets the current chat use it.
- Removing a plugin stops its rules and turns off the skills it turned on. A
  skill another plugin needs stays on. Accounts stay connected and downloaded
  files stay on disk.
- Rules join the API harness instructions, for the main agent and its
  subagents. They grant no permissions. Connected agents never receive them.
- Every connector and skill in a bundle must exist in `src/lib/catalog.json`.
  A test checks this.
- A plugin can suggest a server of a program on this computer (`servers` in the
  catalog), such as Blender or the Figma desktop app. **Set up** shows the
  command or address first. Nothing starts before you confirm it.

### Creative plugins

| Plugin | Adds |
| --- | --- |
| Video editing | Rules for working with FFmpeg. No account. |
| HyperFrames | Open-source skills that make videos from HTML. Needs Node.js and FFmpeg. |
| Canva, Runway, fal, Replicate, HeyGen, Recraft, Ideogram, Photoroom, Cloudinary, Vimeo | Their own MCP servers, with a sign-in in the browser. Most of them charge for generated work. |
| ElevenLabs | Skills for speech, effects and music through your `ELEVENLABS_API_KEY`. |
| Blender | The community server MCP for Blender, started with `uvx`. |
| Figma | The server inside the Figma desktop app. Figma's web server only accepts apps it has approved. |

The service addresses were checked on 31 December 2026, and each service accepted
the sign-in registration of a desktop app. Signing in with a real account was
not tested. The HyperFrames skills describe a usage note to their makers. The
plugin's rule tells the agent not to send it unless you ask.

## Your own MCP servers

**Plugins → MCP servers → Add a server** takes whatever a server's page gives you:

- an address, such as `https://mcp.example.com/mcp`
- a command, such as `npx -y @example/mcp-server` or `uvx example-mcp`
- a `claude mcp add` or `codex mcp add` line
- an install link of Cursor or VS Code
- JSON from another app, with one or more servers

The form asks only for what is missing, such as a key or a folder, and shows the
exact command before it starts. It then connects at once. A server that needs an
account opens the sign-in in your browser. If the connection fails, nothing is
saved and the form stays filled in.

- Web addresses need `https://`. Only a server on this computer may use `http://`.
- An API key is sent as `Authorization: Bearer`, or under a header you name.
- Keys, addresses and commands are encrypted on this device.
- Package runners such as `npx`, `uvx` and `docker` get two minutes for the first
  start, because they may have to download the server.
- Pictures a server returns are shown under the answer and passed to models that
  can see. They do not count towards the 256 KiB limit for text.

A thread uses a connected server as a whole. **Settings → Tools** lists the
servers a thread uses. Connected agents such as Antigravity, Claude Code or Codex
use the servers from their own settings.

# Command tools

A plugin is a tool you write, that the model can call. The built-in tool set
is compiled in; plugins are the extension point for the tools *you* need —
deploy, ticket management, a house script, a company API.

## Format

A plugin is one JSON file in the app's data directory:

```
<app data>/plugins/<name>.json
```

```json
{
  "name": "deploy",
  "description": "Deploy the current build to staging.",
  "command": ["bash", "scripts/deploy.sh"],
  "arguments": {
    "environment": {
      "type": "string",
      "description": "Target environment"
    }
  },
  "required": ["environment"],
  "timeout_seconds": 60
}
```

| Field | Rule |
| --- | --- |
| `name` | `^[a-z][a-z0-9_]{1,48}$`. Must not collide with a built-in tool. |
| `description` | What the tool does, written for the model. |
| `command` | **An argument list**, 1–32 entries. Never a shell string. |
| `arguments` | A JSON Schema for the arguments. |
| `required` | Names of keys in `arguments.properties`. |
| `timeout_seconds` | 1–600. |

A plugin file must be under 256 KiB. At most 64 plugins are loaded.

## Why the command is an argument list

Nothing the model supplies is ever interpolated into a command line. The
plugin's `command` is fixed by you; the model's arguments are appended as
separate `--key value` entries, so a value that contains a space, a quote or
a `;` is still one argument. A shell string would make every argument a
command.

## Safety

A plugin runs with **your privileges**, exactly like a shell tool. It is
therefore:

- gated behind the same capability as local execution — disabling shell
  execution disables plugins;
- **always** approved, even under Full access;
- recorded in the ordinary tool audit, with the same cancellation and
  timeout path.

A plugin that fails validation is skipped and reported in the plugin list;
one broken file never takes the tool catalog down.

## Managing plugins

**Settings → Plugins → Command tools** lists the installed plugins and any load errors,
and creates or removes them.

Because the plugin directory is plain JSON, a plugin can also be written by
hand or checked into a repository and copied in.

## Limits

A plugin's result is `{"exit": number, "stdout": string, "stderr": string,
"truncated": boolean}`. Output is bounded at 64 KiB. A non-zero exit is a
**failed result**, not a crash — the model sees the exit code and the output.
A plugin that exceeds its timeout is killed and reported as a timeout.
