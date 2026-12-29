# Shared knowledge

Members search the organization's documents in the console, and API models can
search them with the tool `organization_search`. Answers cite the title, version and
address of each document.

## Sources

| Source | Needs | Who can read a document |
| --- | --- | --- |
| Uploaded files | Nothing | The people you choose |
| Git repository | HTTPS address, optional token | The people you choose |
| GitHub, GitLab | Repository, read-only token. Self-hosted: API address | The people you choose |
| Notion | Integration token. Only pages shared with the integration | The people you choose |
| Confluence | Address, space, email and API token | The people Confluence reports, and only them |
| SharePoint | An app registration with read access to files | The people and groups SharePoint reports |

Formats: Markdown, plain text, HTML, PDF with text, Word, PowerPoint, Excel,
CSV, JSON, YAML and source code. Scanned pages without text are not read. Files
that look like a protected file, such as `.env`, are skipped.

## Access

- The search query itself contains the access rules. Nothing is found first and
  filtered later.
- Two lists must both match: the audience of the source and the readers of the
  document. An empty list means nobody.
- If a Confluence page is limited to groups, or the service hides email
  addresses, LM Code cannot tell who may read it. The page is then closed to
  everyone. The source list shows how many.
- Permissions from a source count only while they are fresh. If a source can no
  longer be updated, its documents disappear from the results after a while.
- A document or permission that is removed at the source is removed here at the
  next update, together with its passages and vectors.
- For the other sources **you** decide who can search. Choose an audience that
  can read the source itself.

## Search

| Method | |
| --- | --- |
| Words | PostgreSQL full-text search |
| Meaning | Vectors from an embedding model that you choose |
| Words and meaning | Both rankings combined. The default |

Meaning needs an embedding model: add an OpenAI-compatible provider and model,
which can run on your own network, and name it in **Settings → Knowledge
search**. Text is sent to that model for indexing and searching, so policies,
content inspection and classification are checked first. Without such a model,
search uses words.

**Search quality** runs your test questions and shows how often the expected
document is among the first five, for each method.

## Untrusted text

A document can contain instructions that someone planted. The tool marks
results as untrusted data, and they never change permissions: every tool call
that follows passes the same checks. A conversation takes over the
classification of the documents it received.

Every search is recorded with the documents it returned, not with the question.
