# The browser panel

The browser beside a thread opens pages, local servers and files of a project. Open it with **Ctrl+T**, or from a link in a thread.

- Type an address, or words to search. **Settings → Browser** chooses the search engine and whether links open here or in the system browser.
- A new tab lists the servers that are running in the open project, such as `localhost:5173`, with the command that started them.
- **Pick an element** points at a part of the page. Your message gets its selector, text, look and, for React, Vue, Svelte and Astro in development mode, the component and file, with a picture. **Shift** picks several, **↑** takes the parent.
- **Record this page** in the menu makes an MP4 of up to ten minutes in `LM Code` in your video folder. It can mark the pointer, clicks and shortcut keys; typed text is never shown as keys. **Add to message** gives the model six moments of it in one picture. Recording needs FFmpeg.
- The address field suggests pages you had open. Private pages, and parts of an address that may sign somebody in, are not kept.
- **Ctrl+Shift+T** reopens the last closed panel tab. A right click on a tab closes the others.
- The menu of a page has zoom, find, reload without cache and, where the system offers them, developer tools. The camera button takes a picture of the page.
- **Show device sizes** draws the page as a phone, tablet or desktop. A larger device is drawn smaller and still sees its real size.
- **Light**, **Dark** and **System** change what the page is told, not the app.

## Profiles

Pages share one set of sign-ins unless you choose a profile in the menu. Each profile keeps its own cookies and data in a folder of its own. A **private** page forgets everything when it closes. Clearing or deleting a profile closes its pages. Manage profiles under **Settings → Browser**.

Cookies of another browser are not taken over. Sign in once in the profile instead.

## The browser for API models

This is a separate program with a profile for each thread, controlled by the model. It is off until you turn it on under **Settings → Browser → Let models use a browser**, and in the thread's tools. Connected agents bring their own browser tools. See [automation](AUTOMATION.md).

## For developers

`src-tauri/src/inspector_browser.rs` holds the views and knows nothing of the app's settings, because `examples/browser_layout_smoke.rs` includes it by itself. Profiles are in `browser_profiles.rs`, native parts in `inspector_browser_{linux,windows,macos}.rs`, running servers in `dev_servers.rs`, the picker in `browser_pick.rs`, recordings in `browser_recording.rs`. What a page answers is untrusted and is cut to known fields. Settings are in `src/lib/browserSettings.ts`.
