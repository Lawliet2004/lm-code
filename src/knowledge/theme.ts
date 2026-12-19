// Shared reactive theme helper reading LM Code's semantic tokens from tokens.css.
// Ensures Mermaid, ECharts, React Flow, and Excalidraw match light/dark/palette
// themes seamlessly without hardcoding duplicate color palettes.

import { useEffect, useState } from 'react';

export interface KnowledgePalette {
  dark: boolean;
  themeKey: string;
  background: string;
  surface: string;
  elevated: string;
  text: string;
  secondary: string;
  border: string;
  borderStrong: string;
  accent: string;
  accentSoft: string;
  warn: string;
  error: string;
  series: string[];
  fontSans: string;
  fontMono: string;
}

function cssVar(style: CSSStyleDeclaration | null, name: string, fallback: string): string {
  const value = style?.getPropertyValue(name)?.trim();
  return value || fallback;
}

export function readKnowledgePalette(): KnowledgePalette {
  const root = typeof document !== 'undefined' ? document.documentElement : null;
  const dark =
    root?.dataset.theme === 'dark' ||
    (root?.dataset.theme !== 'light' &&
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches);
  const style = root && typeof getComputedStyle === 'function' ? getComputedStyle(root) : null;
  const paletteName = root?.dataset.palette ?? 'default';

  const accent = cssVar(style, '--accent', dark ? '#afc9a0' : '#356349');
  const catCommand = cssVar(style, '--cat-command', dark ? '#9dbef2' : '#2f5ea8');
  const catEdit = cssVar(style, '--cat-edit', dark ? '#dfb974' : '#8a5c15');
  const catReasoning = cssVar(style, '--cat-reasoning', dark ? '#c8aef0' : '#6d4fa1');
  const catWeb = cssVar(style, '--cat-web', dark ? '#7fc8d4' : '#0e7490');
  const catRead = cssVar(style, '--cat-read', dark ? '#92b7aa' : '#48796e');

  return {
    dark,
    themeKey: `${dark ? 'dark' : 'light'}:${paletteName}:${accent}`,
    background: cssVar(style, '--background', dark ? '#191f1c' : '#eeeee7'),
    surface: cssVar(style, '--surface', dark ? '#252d27' : '#fcfcf8'),
    elevated: cssVar(style, '--elevated', dark ? '#303b32' : '#ffffff'),
    text: cssVar(style, '--text', dark ? '#f1f5ed' : '#202d26'),
    secondary: cssVar(style, '--secondary', dark ? '#c4d0c0' : '#414f43'),
    border: cssVar(style, '--border', dark ? '#424e44' : '#d3dace'),
    borderStrong: cssVar(style, '--border-strong', dark ? '#687668' : '#b8c5b9'),
    accent,
    accentSoft: cssVar(style, '--accent-soft', dark ? '#afc9a018' : '#35634914'),
    warn: cssVar(style, '--warn', dark ? '#dfb974' : '#8a5c15'),
    error: cssVar(style, '--error', dark ? '#f2a292' : '#ad4036'),
    series: [accent, catCommand, catEdit, catReasoning, catWeb, catRead],
    fontSans: cssVar(style, '--font-sans', "'IBM Plex Sans', sans-serif"),
    fontMono: cssVar(style, '--font-mono', "'JetBrains Mono', monospace"),
  };
}

function samePalette(a: KnowledgePalette, b: KnowledgePalette): boolean {
  return (
    a.dark === b.dark &&
    a.background === b.background &&
    a.surface === b.surface &&
    a.elevated === b.elevated &&
    a.text === b.text &&
    a.secondary === b.secondary &&
    a.border === b.border &&
    a.borderStrong === b.borderStrong &&
    a.accent === b.accent &&
    a.accentSoft === b.accentSoft &&
    a.warn === b.warn &&
    a.error === b.error &&
    a.fontSans === b.fontSans &&
    a.fontMono === b.fontMono &&
    a.series.length === b.series.length &&
    a.series.every((v, i) => v === b.series[i])
  );
}

export function useKnowledgeTheme(): KnowledgePalette {
  const [palette, setPalette] = useState<KnowledgePalette>(() => readKnowledgePalette());

  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    const sync = () => {
      const next = readKnowledgePalette();
      setPalette((prev) => (samePalette(prev, next) ? prev : next));
    };
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-palette', 'style'],
    });
    const media = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
    media?.addEventListener?.('change', sync);
    return () => {
      observer.disconnect();
      media?.removeEventListener?.('change', sync);
    };
  }, []);

  return palette;
}
