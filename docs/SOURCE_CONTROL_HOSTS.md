# Repository hosts and issue trackers

**Settings → Source control**, **Pull requests** and **Issues** work with the host of the open project. LM Code finds the host from the project's Git remotes.

## Hosts

| Host | Signs in with | Issues | Merge methods | Publish |
| --- | --- | --- | --- | --- |
| GitHub | `gh` | yes | squash, merge, rebase | yes |
| GitLab, also self-managed | token or `glab` | yes | squash, merge | yes |
| Forgejo, Gitea, Codeberg | token | yes | squash, merge, rebase | yes |
| Bitbucket Cloud | token | no | squash, merge | yes |
| Bitbucket Data Center | token | no | squash, merge, rebase | yes |
| Azure DevOps | token or `az` | work items | squash, merge, rebase | yes |
| GitCafe | token or `cafe` | read only | squash, merge | yes |
| TanStack Source | token or `src` | yes | squash, merge | yes |
| Cursor Origin | `origin` | no | squash, merge | no |

Add an account under **Settings → Source control → Connected accounts**. The form names the permissions the token needs. A server of your own is recognized once its account is connected.

LM Code looks for a sign-in in this order:

1. An account you connected here
2. A variable such as `GITLAB_TOKEN`, used only for the server it belongs to (`GITLAB_HOST`)
3. The host's own command line tool

Without any of them, public repositories can still be read. Git pushes and pulls keep using your Git credentials.

## Linear and Jira

Connect the account first. Then choose **Linear and Jira…** in the source menu of the Issues page and pick a team (Linear) or a project (Jira). The choice belongs to the project and all of its worktrees. The same menu switches between the host's own issues and the trackers.

An issue keeps its own name (`ENG-123`) and its team's statuses. Descriptions with content that LM Code cannot write back, such as a Jira panel, are shown but locked for editing.

## Cloning and publishing

- **Clone repository…** is in the project picker and the command palette. It takes any Git address, or `owner/name` for GitHub, and can sort clones into folders by server and owner.
- A project without a remote offers **Publish repository** under **Source control**. It creates the repository, adds the remote and pushes the current branch.

## Privacy and limits

- Tokens are stored in the system's credential store. A token is sent only to the server it was saved for. Other servers have to use HTTPS, and redirects to another address are refused.
- Offline mode stops all of this. Under an organization, connecting and publishing need the **Integration** category, and cloning and publishing need **Git write**.
- Controls that a host does not support are not shown.
- Choosing an account per project is GitHub only. Other hosts use the account connected for their server.

## For developers

GitHub answers through `gh` (`workspace_ui/github.rs`). Every other service is in `src-tauri/src/workspace_ui/forge/`: one file per service, which returns the same JSON as GitHub, so there is one interface for all. `capabilities` in `forge/mod.rs` says what a service can do. The interface reads it with `useHostInfo` (`src/lib/repositoryHost.ts`) and calls `hostAction`. Do not check for a host by name in a component when an ability says the same.

To add a service: add a `Kind`, a file that implements `Forge`, its row in `capabilities`, its form, and tests with recorded answers in `forge/tests.rs`.

## Stacked pull requests

Pull requests that go into each other's branches are shown as one stack, on every host. LM Code
reads this from the branch names of the open pull requests and leaves out branches of forks.

- The page of a pull request shows all layers and says which one to merge first.
- A new pull request from a branch that was started on another open one goes into that branch.
  You can choose another base before creating it.
- After a merge, LM Code offers to point the next layer at the branch below.
- The base branch can be changed on GitHub, GitLab and Forgejo or Gitea.

LM Code does not rebase the branches of a stack.
