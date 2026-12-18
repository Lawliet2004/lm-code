# LM Code icon refresh

Source of truth: `public/icon.svg`.

The UI chat mark (`src/components/ChatMark.tsx`) and browser favicon (`index.html`) already read the SVG directly, so the mark updates without component changes.

For native desktop installers, use the existing Tauri CLI to regenerate the platform icons:

```bash
npm ci
npm run tauri icon public/icon.svg
```

This updates `src-tauri/icons/` with the PNG, ICO, ICNS, Android and iOS outputs. Commit those generated files before producing a release.

Design: cobalt L + ivory M, turquoise cursor accent, dark charcoal rounded square. The high-contrast monogram is deliberately legible in the chat transcript, taskbar/dock, and app switcher.

The desktop icon bundle is not modified in this PR until the generated binaries are committed.
