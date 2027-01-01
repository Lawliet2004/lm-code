# Appearance

Open **Settings → Appearance**. Changes apply at once on this device. There is no Save button.

The page has one live picture of the app at the top and five tabs below it. The picture uses the real colors, fonts, wallpaper and motion, so every choice shows in the same place. Light, Dark and System sit beside the title because they apply to everything else.

| Tab | What it sets |
| --- | --- |
| Theme | **Look**: ten complete looks, each set with one click, and your own themes. **Another look in dark mode** pairs two of them. **App color**: sixteen colors or your own. **Contrast**. **Fine-tune colors** opens the base palette, the workspace tint and every single color. |
| Background | **Wallpaper**: none, four built-in pictures, or your own. **Gloss intensity**: Paper 0%, Satin 25%, Glossy 50%, Glass 100%, or anything between. |
| Text & code | A font for the interface, the chat, the composer, code and the terminal, with their sizes. Any installed font works. Syntax palette, bold keywords, italic comments, long lines and math. |
| Layout & motion | Interface density, chat width, thinking indicator, animation speed and Reduce motion. |
| Custom CSS | Your own rules on top of everything else. |

## Looks

A look sets the palette, the app color, the tint, the syntax palette, the gloss and the wallpaper together. It clears single color changes, because they would hide it. Text, layout, motion, light or dark mode and your own wallpaper file stay as they are. **Undo** brings the previous settings back until you change something else.

Looks are defined in `looks` in `src/lib/appearance.ts`. The small pictures are drawn from `paletteSurfaces`. A test compares those values with `tokens.css` and checks the contrast of every look in both modes.

## Your own themes

**Save this one** under **Your themes** keeps the current colors, wallpaper and custom CSS under a name. The menu of a theme renames it, updates it to what you see, exports it to a file or deletes it. **Import** reads three kinds of files: themes of LM Code, of T3 Code, and color themes of VS Code. From VS Code the workbench colors and the colors of code are taken over. Colors that cannot be read are left out, and the app fills them from the nearest palette.

## Custom CSS

Rules apply while you type. They cannot load anything from the internet. If a rule hides the app, press **Ctrl+Alt+Shift+C** (**Cmd** on macOS) to turn custom CSS off. The limit is 64 KB.

## Behavior

- System follows the light or dark setting of the device, also while the app is open.
- Above 50% gloss the wallpaper extends behind the sidebars, toolbar and composer. The editor and code keep solid backgrounds. The system setting for reduced transparency turns the extra blur off.
- Code font and size also apply to the editor and the terminal. An open file keeps its content and undo history.
- Reduced motion from the device or from this page stops animations and transitions.
- Colors under Fine-tune apply to the mode you are in. Text below a contrast of 4.5:1 is named in a warning.
- **Reset appearance** restores every default and can be undone. Conversations, drafts, models and permissions are not affected.

## Saving and recovery

- The preferences are stored as JSON in `localStorage` under `lmcode-appearance`. Other windows follow a change.
- Every field is checked on its own. A damaged value falls back to its default and the rest is kept.
- Older saves without `glossiness` use the earlier `finish` value. Older saves with only `lmcode-theme` still set light or dark.
- When a change cannot be saved, it stays active for the session and the page says so.

## Implementation

- `src/lib/appearance.ts`: defaults, checks, looks, and the CSS variables and attributes on the root element. `src/lib/useAppearance.ts`: live changes, saving and storage events. `src/main.tsx` applies the preferences before React starts.
- `src/components/AppearanceSettings.tsx` holds the tabs, `src/components/appearance/` the live picture and the single colors.
- The settings search opens the right tab. A control inside a tab names it with `inside` in `src/settings/controls.ts`.
- `src/lib/themes.ts` keeps your themes, `themeFile.ts` reads and writes theme files, `fonts.ts` finds installed fonts, `customCss.ts` checks and applies custom CSS.
- Tests: `npx vitest run src/lib/appearance.test.ts src/components/AppearanceSettings.test.tsx src/settings/controls.test.tsx`.
