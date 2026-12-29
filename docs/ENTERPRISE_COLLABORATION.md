# Shared resources and collaboration

## Library

| Kind | How it works on a device |
| --- | --- |
| Skill, prompt, standard, checklist, workflow | Available as a skill in chats with API models |
| Organization instructions | Added to every chat with an API model |
| Project template | Creates files in a folder. Existing files are never replaced |
| Plugin, MCP connector, agent configuration | Shown with their settings. The user sets them up, with all usual checks |

Connected agents receive none of this. They get the user's message as written.

### From draft to device

1. An author saves a **draft** and submits it.
2. **Another** person approves or rejects it.
3. Publishing signs the content together with the permissions it asks for.
4. Members install it. Required resources arrive by themselves.

The server works out the permissions from the content, so an author cannot
leave one out. If a new version asks for more, the device keeps the accepted
version until the user agrees, also for required resources. A device refuses a
resource with a wrong signature. Content with a credential in it is refused.

You can limit a resource to teams, deprecate it with a hint, and publish an
earlier version again.

## Sharing

Nothing is shared automatically. In the desktop app, open the command menu and
choose **Share with your organization**.

- You select the messages. Tool results start unselected, because they can
  contain file contents.
- You choose people, teams, projects or the organization, and an end date.
- The device and the server both look for sensitive content. Private keys,
  credentials and content that policy blocks cannot be shared. Other findings need
  a second confirmation.
- The recipients get a copy. Later messages are not included.
- **End access** deletes the copy from the server. People may have read it.

Shared items have comments, mentions and review requests. Mentioning someone
who cannot open the item does not reveal it to them.

## Projects

A project has members, shared items, an activity list and a task list. A task
can name a workflow from the library. The server never runs it: a member starts
it on their own device, under their own policy, and reports the result.

## Notifications

Mentions, comments, reviews, approvals, budgets, assigned incidents and failed
event delivery appear in the console.
LM Code sends no email. Use event delivery to connect a chat or mail system.
