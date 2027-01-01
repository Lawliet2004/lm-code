# Prompt links

A prompt link opens LM Code with a text for the message box. Write a message, open the command
palette and choose **Copy the message as a prompt link**, or write one by hand:

```text
lmcode://new?prompt=Fix%20the%20build
lmcode://new?prompt=Fix%20the%20build&repo=owner/name
lmcode://new?prompt=Fix%20the%20build&repo=https%3A%2F%2Fgitlab.com%2Fgroup%2Fname
```

| Part | Meaning |
| --- | --- |
| `prompt` | The text, up to 8,000 characters. |
| `repo` | `owner/name` on GitHub, or the HTTPS address of a repository elsewhere. The thread starts in your project with this remote, if you have one. |

LM Code shows the text first. It goes into a new thread only when you agree, and is never sent by
itself. A link cannot choose a model, permissions or a branch. Invisible characters are taken out,
and you are told when there were some.

Links work once LM Code is installed from a package (deb, the Windows installer, or the app in
Applications on macOS). An AppImage has to be added to the system first. GitHub does not make
addresses with `lmcode://` clickable in comments, so paste them into a browser or a chat there.
