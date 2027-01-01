import { useEffect, useState } from 'react';
import { ChevronDown, RotateCcw } from 'lucide-react';
import { colorGroups, contrastRatio, hexColor, paletteTokens, type AppearancePreferences, type PaletteOverrides, type PaletteToken, type ResolvedTheme } from '../../lib/appearance';
import { DiffLines } from '../DiffView';

export function ColorControl({ token, label, value, resolved, onChange }: {
  token: PaletteToken; label: string; value?: string; resolved?: string;
  onChange: (token: PaletteToken, color?: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  useEffect(() => { setDraft(null); }, [value]);
  const id = `appearance${token}`;
  const name = token === '--accent' ? 'app color' : `${label.toLowerCase()} color`;
  const invalid = draft !== null && !hexColor.test(draft.trim());
  const current = value ?? resolved ?? '';
  function commit() {
    if (draft === null) return;
    const text = draft.trim();
    if (hexColor.test(text)) {
      onChange(token, text);
      setDraft(null);
    }
  }

  return <div className="appearance-color">
    <label htmlFor={id}>{label}</label>
    <div className="appearance-color-controls">
      <input type="color" aria-label={`Pick ${name}`} value={hexColor.test(current) ? current : '#000000'} onChange={event => { setDraft(null); onChange(token, event.target.value); }} />
      <input id={id} type="text" value={draft ?? current.toUpperCase()} placeholder="#RRGGBB" maxLength={7} spellCheck={false}
        aria-invalid={invalid} aria-describedby={invalid ? `${id}-error` : undefined}
        onChange={event => setDraft(event.target.value)} onBlur={commit}
        onKeyDown={event => {
          if (event.key === 'Enter') { event.preventDefault(); commit(); }
          if (event.key === 'Escape' && draft !== null) { event.preventDefault(); event.stopPropagation(); setDraft(null); }
        }} />
      <button type="button" className="secondary" aria-label={`Reset ${name}`} title={`Reset ${name}`}
        disabled={!value && draft === null} onClick={() => { setDraft(null); onChange(token); }}><RotateCcw size={13} /></button>
    </div>
    {invalid && <small id={`${id}-error`}>Use # followed by six hex digits.</small>}
  </div>;
}

/** Every single color, for the one that is not right yet. */
export function ColorStudio({ preferences, theme, onChange }: {
  preferences: AppearancePreferences; theme: ResolvedTheme; onChange: (patch: Partial<AppearancePreferences>) => void;
}) {
  const [resolved, setResolved] = useState<PaletteOverrides>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const key = theme === 'dark' ? 'darkColors' : 'lightColors';
  const colors = preferences[key];
  const hasOverrides = Object.keys(colors).length > 0;
  const needsResolvedColors = hasOverrides || Object.values(expanded).some(Boolean);

  useEffect(() => {
    if (!needsResolvedColors) return;
    // The parent applies the palette in a layout effect before this read.
    const styles = getComputedStyle(document.documentElement);
    setResolved(Object.fromEntries(paletteTokens.map(token => [token, styles.getPropertyValue(token).trim()])));
  }, [preferences.palette, preferences.accent, preferences.tint, preferences.syntax, theme, colors, needsResolvedColors]);

  const updateColor = (token: PaletteToken, color?: string) => {
    const next = { ...colors };
    if (color) next[token] = color;
    else delete next[token];
    onChange({ [key]: next });
  };

  const allColors = { ...resolved, ...colors };
  const pairs = [
    ['--text', '--background'], ['--text', '--surface'], ['--text', '--input'],
    ['--secondary', '--sidebar'], ['--secondary', '--surface'],
    ['--accent', '--surface'], ['--accent', '--sidebar'],
    ['--diff-add-fg', '--diff-add-bg'], ['--diff-del-fg', '--diff-del-bg'],
    ...paletteTokens.filter(token => token.startsWith('--cat-')).map(token => [token, '--surface'] as const),
    ['--code-fg', '--code-bg'], ['--code-gutter', '--code-bg'],
    ...paletteTokens.filter(token => token.startsWith('--syn-')).map(token => [token, '--code-bg'] as const),
  ] as const;
  const warnings = new Set<string>();
  const labels: Record<string, string> = Object.assign({}, ...colorGroups.map(group => group.colors));
  for (const [fg, bg] of pairs) {
    const foreground = allColors[fg];
    const background = allColors[bg];
    if ((colors[fg] || colors[bg]) && foreground && background && hexColor.test(foreground) && hexColor.test(background) && contrastRatio(foreground, background) < 4.5) {
      warnings.add(`${labels[fg]} on ${labels[bg].toLowerCase()}`);
    }
  }

  return <div className="appearance-palette-controls" role="group" aria-label="Custom colors">
      {warnings.size > 0 && <p className="appearance-contrast" role="status">Low contrast (below 4.5:1) for {[...warnings].join(', ')}.</p>}
      {colorGroups.map((group, index) => {
        const open = !!expanded[group.label];
        const panelId = `appearance-color-group-${index}`;
        const entries = Object.entries(group.colors).filter(([token]) => token !== '--accent');
        const edited = entries.filter(([token]) => colors[token as PaletteToken]);
        return <div key={group.label} className="appearance-color-group">
          <button type="button" aria-expanded={open} aria-controls={panelId}
            onClick={() => setExpanded(current => ({ ...current, [group.label]: !open }))}>
            {group.label}
            <span className="appearance-color-strip" aria-hidden="true">
              {entries.map(([token]) => <i key={token} style={{ backgroundColor: `var(${token})` }} />)}
            </span>
            <ChevronDown size={15} aria-hidden="true" />
          </button>
          <div id={panelId} hidden={!open}>{open && <>
            {'--diff-add-fg' in group.colors && <DiffLines excerpt diff={'@@ -1 +1 @@\n-return "Hi"\n+return "Hello"'} />}
            <div className="appearance-color-grid" key={theme}>{entries.map(([name, label]) => {
              const token = name as PaletteToken;
              return <ColorControl key={token} token={token} label={label} value={colors[token]} resolved={resolved[token]} onChange={updateColor} />;
            })}</div>
            {edited.length > 0 && <button type="button" className="appearance-group-reset" onClick={() => {
              const next = { ...colors };
              for (const [token] of edited) delete next[token as PaletteToken];
              onChange({ [key]: next });
            }}>Reset {group.label.toLowerCase()}</button>}
          </>}</div>
        </div>;
      })}
      <div className="appearance-studio-title">
        <span>{hasOverrides ? `${Object.keys(colors).length} changed in ${theme} mode` : `Colors here apply to ${theme} mode only`}</span>
        <button type="button" className="secondary" disabled={!hasOverrides}
          onClick={() => onChange({ [key]: {} })}>Reset {theme} colors</button>
      </div>
  </div>;
}
