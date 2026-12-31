# Several models in one thread, and tasks for other agents

## Switching models in a thread

Every connected account keeps a session of its own for each thread. When you switch, LM Code works out which turns that session has not seen and sends them along with your next message. The turn says so: "Codex had not seen 4 earlier messages. They went along."

- Your message is never shortened or changed. The transcript keeps exactly what you typed.
- A session that is up to date gets only your message. Coming back to an agent sends only what happened in between.
- The history holds what you and the models wrote, who wrote it, and the steps taken with their exit codes. Reasoning, attachments and raw tool data stay behind.
- About 16,000 tokens fit. The first request, latest exchange and latest work take priority. When space is tight, a local keyword search can keep up to two short, relevant older messages. The rest of the space goes to recent messages. Selected messages stay in order. Agents with LM Code's tools can read the rest with `read_thread`.
- A message that is a command, like `/compact`, goes out alone. The history follows with the next message.
- If a session has expired or is full, and the agent has not done anything yet, LM Code starts a new one with the thread's history and sends your message again.

API models replay the thread themselves. Encrypted reasoning and signatures go only to the model that wrote them. What a connected agent did in its turns is added as a short record.

## Context limits

When a request does not fit an API model, LM Code archives old tool output first. Then it keeps as many recent turns as fit, with a quarter of the context left free. If you switch to a model with a larger context, the turns that were left out come back. A summary you asked for with **Compact history** stays.

Connected agents compact their own sessions. Use the agent's `/compact` if it offers one.

## Correcting a running turn

Codex, Claude Code and API models read a correction while they work. An API model reads it before its next request, and its turn does not end without it. Other agents have no way to receive one, so sending immediately stops them first.

## Tasks for other agents

An agent can give a task to another connected agent or API model. Each task runs in its own thread, in the same folder.

| Who gives the task | How |
| --- | --- |
| API models | `subagent` with `agent`, and `model` if needed |
| Claude Code, Codex, Antigravity, Copilot, Cursor, Kiro, fx, custom ACP agents | The `lmcode` tools: `list_agents`, `delegate_task`, `wait_for_task`, `message_task`, `cancel_task`, `read_thread` |
| Grok, OpenCode, Muse Code, Pi | They can receive tasks but not give them |

- Open **Thread details** to see tasks, stop them, or open their threads. The breadcrumb leads back.
- A task never has more access than the thread that gave it. An agent that cannot be held to that is refused.
- Questions from a task appear in the thread at the top.
- Stopping an agent's response also stops the tasks it gave away. If a response ends first, the result is added to the thread, and the next message carries it.
- Up to eight subagents run at once. Tasks can be passed on three times.
- The **Subagents** switch in the tool settings turns all of this off. It is also off under an organization's policy.

## How the tools reach an agent

The agent starts LM Code's own program with `--agent-tools`. It connects to the running app on a loopback port with a random token. The token belongs to one agent process and works only while that agent answers in a thread.
