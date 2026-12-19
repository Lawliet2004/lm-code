import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { ArrowUp, Check, ChevronDown, CodeXml, ImagePlus, Layers, LayoutPanelLeft, Monitor, Moon, Palette, Play, RotateCcw, Sun, SwatchBook, Type } from 'lucide-react';
import { accentColors, codeFonts, colorGroups, contrastRatio, defaultAppearance, glossLevels, hexColor, palettePresets, paletteTokens, prefersReducedMotion, syntaxPresets, tintLevels, type PaletteOverrides, type PaletteToken, type AppearancePreferences, type ResolvedTheme } from '../lib/appearance';
import { homeWallpapers, prepareWallpaper, wallpaperUrl, type HomeWallpaper } from '../lib/homeWallpaper';
import { ThinkingIndicator } from './ActivityIndicator';
import { ChatMark } from './ChatMark';
import { DiffLines } from './DiffView';
import { CodeBlock } from './CodeBlock';
import './AppearanceSettings.css';

const themes = [
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
  { value: 'system', label: 'System', icon: Monitor },
] as const;

type AppearanceProps = {
  preferences: AppearancePreferences;
  theme: ResolvedTheme;
  onChange: (patch: Partial<AppearancePreferences>) => void;
};

const codeSamples = {
  typescript: `// Welcome a new teammate
function greet(name: string) {
  const hello = "Hello, ";
  return hello + name;
}

greet("Sam").repeat(2);`,
  python: `# Welcome a new teammate
def greet(name: str) -> str:
    return f"Hello, {name}"

print(greet("Sam") * 2)`,
  rust: `// Welcome a new teammate
fn greet(name: &str) -> String {
    format!("Hello, {name}")
}`,
  json: `{
  "name": "Sam",
  "visits": 2,
  "active": true
}`,
  xml: `<!-- Welcome message -->
<section class="welcome">
  <a href="/">Hello, Sam</a>
</section>`,
  markdown: `# Workspace notes

- [Open workspace](/workspace)
- Read the \`README\` first.`,
} as const;

function LivePreview({ theme }: Pick<AppearanceProps, 'theme'>) {
  const [language, setLanguage] = useState<keyof typeof codeSamples>('typescript');
  return <div className="appearance-preview" role="region" aria-label="Live theme preview">
    <div className="appearance-studio-title">
      <strong>Live preview</strong><span>{theme === 'dark' ? 'Dark' : 'Light'}</span>
    </div>
    <div className="appearance-reading-preview">
      <div className="appearance-chat-nav"><ChatMark />LM Code</div>
      <div className="appearance-chat-sample">
        <p>Add a welcome message.</p>
        <div className="appearance-thinking"><ThinkingIndicator />Thinking</div>
        <div className="appearance-chat-input">Ask a follow-up<span className="appearance-chat-send"><ArrowUp size={16} /></span></div>
      </div>
    </div>
    <div className="appearance-studio-title">
      <label htmlFor="appearance-sample-language">Code preview</label>
      <select id="appearance-sample-language" value={language} onChange={event => setLanguage(event.target.value as keyof typeof codeSamples)}>
        <option value="typescript">TypeScript</option><option value="python">Python</option>
        <option value="rust">Rust</option><option value="json">JSON</option>
        <option value="xml">HTML</option><option value="markdown">Markdown</option>
      </select>
    </div>
    <CodeBlock code={codeSamples[language]} language={language} ariaLabel="Syntax color preview" lineNumbers />
  </div>;
}

function ColorControl({ token, label, value, resolved, onChange }: {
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

function PaletteStudio({ preferences, theme, onChange }: AppearanceProps) {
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

  return <section className="preference-section" aria-labelledby="appearance-palette-heading">
    <div className="preference-section-heading">
      <h2 id="appearance-palette-heading"><SwatchBook size={17} aria-hidden="true" />Custom colors</h2>
      <p>Overrides apply to {theme} mode and stay in place when you change palettes.</p>
    </div>
    <div className="preference-group appearance-palette-controls">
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
        <span>{Object.keys(colors).length} custom {Object.keys(colors).length === 1 ? 'color' : 'colors'}</span>
        <button type="button" className="secondary" disabled={!hasOverrides}
          onClick={() => onChange({ [key]: {} })}>Reset {theme} colors</button>
      </div>
    </div>
  </section>;
}

function MotionPreview({ motion, speed }: Pick<AppearancePreferences, 'motion'> & { speed: AppearancePreferences['motionSpeed'] }) {
  const [systemReduced, setSystemReduced] = useState(() => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [run, setRun] = useState(0);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setSystemReduced(media.matches);
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);
  const reduced = motion === 'reduced' || systemReduced;

  return <div className="appearance-motion-preview">
    <div className="appearance-studio-title"><strong>Motion preview</strong>
      <button type="button" className="secondary" disabled={reduced} onClick={() => { if (!prefersReducedMotion()) setRun(value => value + 1); }}><Play size={13} />Replay animation</button>
    </div>
    <div className="appearance-motion-track">
      <div key={`${run}-${speed}-${reduced}`} className={`appearance-motion-card${reduced ? '' : ' is-animated'}`}>
        <ThinkingIndicator /><strong>Workspace ready</strong>
      </div>
    </div>
    <p className="appearance-preview-caption" role="status">{reduced ? 'The preview stays still while reduced motion is active.' : 'Speed applies to the thinking indicator and panel transitions.'}</p>
  </div>;
}

function HomeWallpaperSettings({ preferences, onChange }: {
  preferences: AppearancePreferences; onChange: (patch: Partial<AppearancePreferences>) => void;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const applyImage = useRef<typeof onChange | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  useLayoutEffect(() => {
    applyImage.current = onChange;
    return () => { applyImage.current = null; };
  }, [onChange]);

  async function upload(file: File) {
    setLoading(true);
    setError('');
    try {
      const image = await prepareWallpaper(file);
      applyImage.current?.({ homeWallpaper: 'custom', customWallpaper: image });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not set this wallpaper.');
    } finally {
      setLoading(false);
    }
  }

  const choices: [HomeWallpaper, string][] = [
    ['none', 'None'],
    ...Object.entries(homeWallpapers) as [keyof typeof homeWallpapers, string][],
  ];
  if (preferences.customWallpaper) choices.push(['custom', 'My image']);

  return <section className="preference-section" aria-labelledby="appearance-wallpaper-heading">
    <div className="preference-section-heading">
      <h2 id="appearance-wallpaper-heading"><ImagePlus size={17} aria-hidden="true" />Chat wallpaper</h2>
      <p>Choose a background for the chat screen and your conversations.</p>
    </div>
    <div className="preference-group wallpaper-settings">
      <div className="wallpaper-options" role="group" aria-label="Chat wallpaper">
        {choices.map(([id, label]) => {
          const url = wallpaperUrl(id, preferences.customWallpaper);
          const selected = preferences.homeWallpaper === id;
          return <button key={id} type="button" className="wallpaper-option" aria-pressed={selected} disabled={loading}
            onClick={() => { setError(''); onChange({ homeWallpaper: id }); }}>
            <span className="wallpaper-thumbnail" aria-hidden="true">
              {url && <img src={url} alt="" loading="lazy" />}
              {selected && <span className="wallpaper-check"><Check size={13} /></span>}
            </span>
            <span>{label}</span>
          </button>;
        })}
      </div>
      <div className="wallpaper-actions">
        <input ref={fileInput} type="file" hidden accept="image/jpeg,image/png,image/webp"
          onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void upload(file);
          }} />
        <button type="button" className="secondary" disabled={loading} onClick={() => fileInput.current?.click()}>
          <ImagePlus size={15} />{loading ? 'Preparing image…' : 'Upload wallpaper'}
        </button>
        {preferences.customWallpaper && <button type="button" className="secondary" disabled={loading}
          onClick={() => onChange({ customWallpaper: '', ...(preferences.homeWallpaper === 'custom' ? { homeWallpaper: 'none' } : {}) })}>
          Remove my image
        </button>}
        <span className="appearance-preview-caption">JPEG, PNG, or WebP · Up to 16 MB</span>
      </div>
      {error && <p className="wallpaper-error" role="alert">{error}</p>}
    </div>
  </section>;
}

function ThemeSettings({ preferences, theme, onChange }: AppearanceProps) {
  const key = theme === 'dark' ? 'darkColors' : 'lightColors';
  const custom = preferences[key]['--accent'];
  const selected = accentColors[preferences.accent];

  function changeAccent(accent: AppearancePreferences['accent'], color?: string) {
    const colors = { ...preferences[key] };
    if (color) colors['--accent'] = color;
    else delete colors['--accent'];
    onChange({ accent, [key]: colors });
  }

  return <section className="preference-section appearance-theme" aria-labelledby="appearance-theme-heading">
    <div className="preference-section-heading">
      <h2 id="appearance-theme-heading"><Palette size={17} aria-hidden="true" />App theme</h2>
    </div>
    <div className="preference-group">
      <div className="appearance-modes" role="group" aria-label="Theme previews">
        {themes.map(({ value, label, icon: Icon }) => <button key={value} type="button"
          aria-label={`Use ${value} appearance`} aria-pressed={preferences.theme === value} onClick={() => onChange({ theme: value })}>
          <Icon size={16} aria-hidden="true" />{label}
        </button>)}
      </div>
      <div className="appearance-accent-picker">
        <div className="appearance-studio-title">
          <strong id="appearance-accent-label">App color</strong>
          <span>{custom ? 'Custom' : selected.label}</span>
        </div>
        <div className="appearance-accents" role="group" aria-labelledby="appearance-accent-label">
          {Object.entries(accentColors).map(([value, color]) => {
            const pressed = !custom && preferences.accent === value;
            return <button type="button" key={value} className="appearance-accent" title={color.label}
              aria-label={`${color.label} app color`} aria-pressed={pressed}
              onClick={() => changeAccent(value as AppearancePreferences['accent'])}>
              <span className="appearance-swatch" style={{ backgroundColor: color[theme] }} aria-hidden="true">
                {pressed && <Check size={15} strokeWidth={2.5} />}
              </span>
            </button>;
          })}
        </div>
        <ColorControl key={`${theme}-${preferences.accent}`} token="--accent" label={`Custom ${theme} color`} value={custom}
          resolved={selected[theme]} onChange={(_, color) => changeAccent(preferences.accent, color)} />
      </div>
      <div className="appearance-fields">
        <label>Base palette
          <select value={preferences.palette} onChange={event => onChange({ palette: event.target.value as AppearancePreferences['palette'] })}>
            {Object.entries(palettePresets).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
          </select>
        </label>
        <label>Workspace tint
          <select value={preferences.tint} onChange={event => onChange({ tint: event.target.value as AppearancePreferences['tint'] })}>
            {Object.entries(tintLevels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
          </select>
        </label>
      </div>
    </div>
  </section>;
}

function GlossinessSettings({ preferences, onChange }: Omit<AppearanceProps, 'theme'>) {
  const { glossiness } = preferences;
  const presets = Object.entries(glossLevels);
  const current = presets.find(([, level]) => level === glossiness)?.[0];
  return <section className="preference-section" aria-labelledby="appearance-gloss-heading">
    <div className="preference-section-heading">
      <h2 id="appearance-gloss-heading"><Layers size={17} aria-hidden="true" />Glossiness</h2>
      <p id="appearance-gloss-help">Higher levels add shine and blur the wallpaper behind controls.</p>
    </div>
    <div className="preference-group">
      <div className="appearance-modes appearance-finishes" role="group" aria-label="Surface finish">
        {presets.map(([label, level]) => <button type="button" key={label} title={`${label} · ${level}%`}
          aria-pressed={glossiness === level} onClick={() => onChange({ glossiness: level })}>
          <span className="finish-sample" aria-hidden="true" style={{ '--gloss-level': level / 100 } as CSSProperties}>
            {glossiness === level && <span className="wallpaper-check"><Check size={12} strokeWidth={2.5} /></span>}
          </span>
          {label}
        </button>)}
      </div>
      <div className="appearance-range appearance-gloss-range">
        <label htmlFor="appearance-gloss">Gloss intensity</label>
        <input id="appearance-gloss" type="range" min="0" max="100" step="1" value={glossiness}
          aria-describedby="appearance-gloss-help" aria-valuetext={`${glossiness}% (${current ?? 'Custom'})`}
          onChange={event => onChange({ glossiness: event.target.valueAsNumber })} />
        <output htmlFor="appearance-gloss">{glossiness}%</output>
      </div>
    </div>
  </section>;
}

function CodeSettings({ preferences, onChange }: Omit<AppearanceProps, 'theme'>) {
  return <section className="preference-section" aria-labelledby="appearance-code-heading">
    <div className="preference-section-heading">
      <h2 id="appearance-code-heading"><CodeXml size={17} aria-hidden="true" />Code style</h2>
      <p>Font and size also apply to the editor and terminal.</p>
    </div>
    <div className="preference-group">
      <div className="preference-row">
        <div className="preference-copy"><label htmlFor="appearance-syntax">Syntax palette</label></div>
        <select id="appearance-syntax" value={preferences.syntax} onChange={event => onChange({ syntax: event.target.value as AppearancePreferences['syntax'] })}>
          {Object.entries(syntaxPresets).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
        </select>
      </div>
      <div className="appearance-fields">
        <label>Code font
          <select value={preferences.codeFont} onChange={event => onChange({ codeFont: event.target.value as AppearancePreferences['codeFont'] })}>
            {Object.entries(codeFonts).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
          </select>
        </label>
        <label>Code size
          <select value={preferences.codeFontSize} onChange={event => onChange({ codeFontSize: Number(event.target.value) })}>
            {Array.from({ length: 8 }, (_, i) => i + 11).map(size => <option value={size} key={size}>{size} px</option>)}
          </select>
        </label>
      </div>
      <div className="appearance-emphasis">
        <label><input type="checkbox" checked={preferences.boldKeywords} onChange={event => onChange({ boldKeywords: event.target.checked })} />Bold keywords</label>
        <label><input type="checkbox" checked={preferences.italicComments} onChange={event => onChange({ italicComments: event.target.checked })} />Italic comments</label>
      </div>
    </div>
  </section>;
}

export function AppearanceSettings({ preferences, theme, onChange, onReset, saveError }: AppearanceProps & {
  onReset: () => void; saveError: string;
}) {
  const [beforeReset, setBeforeReset] = useState<AppearancePreferences | null>(null);
  const isDefault = (Object.keys(defaultAppearance) as (keyof AppearancePreferences)[]).every(key =>
    key === 'lightColors' || key === 'darkColors' ? Object.keys(preferences[key]).length === 0 : preferences[key] === defaultAppearance[key]);
  useEffect(() => {
    if (!isDefault) setBeforeReset(null);
  }, [isDefault]);

  return <div className="settings-page appearance-settings">
    <div className="page-heading">
      <div className="appearance-studio-title">
        <h1>Appearance</h1>
        <button type="button" className="secondary" disabled={isDefault && !saveError} onClick={() => {
          if (!isDefault) setBeforeReset(preferences);
          onReset();
        }}><RotateCcw size={14} />Reset appearance</button>
      </div>
      {beforeReset && isDefault
        ? <p role="status">Restored defaults. <button type="button" className="appearance-undo"
          onClick={() => { onChange(beforeReset); setBeforeReset(null); }}>Undo reset</button></p>
        : !saveError && <p>Changes apply immediately and are saved on this device.</p>}
    </div>
    {saveError && <p className="appearance-save-error" role="alert">{saveError}</p>}
    <div className="appearance-studio">
      <div>
        <ThemeSettings preferences={preferences} theme={theme} onChange={onChange} />
        <GlossinessSettings preferences={preferences} onChange={onChange} />
      </div>
      <LivePreview theme={theme} />
      <div className="appearance-details">
        <CodeSettings preferences={preferences} onChange={onChange} />
        <PaletteStudio preferences={preferences} theme={theme} onChange={onChange} />
        <section className="preference-section" aria-labelledby="appearance-text-heading">
          <div className="preference-section-heading"><h2 id="appearance-text-heading"><Type size={17} aria-hidden="true" />Text &amp; readability</h2></div>
          <div className="preference-group">
            <div className="preference-row"><div className="preference-copy"><label htmlFor="appearance-font">Conversation font</label><p>Applies to messages and the composer.</p></div><select id="appearance-font" value={preferences.chatFont} onChange={event => onChange({ chatFont: event.target.value as AppearancePreferences['chatFont'] })}><option value="plex">IBM Plex Sans</option><option value="system">System font</option><option value="serif">IBM Plex Serif</option></select></div>
            <div className="preference-row"><div className="preference-copy"><label htmlFor="appearance-text-size">Text size</label></div><div className="appearance-range"><input id="appearance-text-size" type="range" min="12" max="20" step="1" value={preferences.chatFontSize} aria-valuetext={`${preferences.chatFontSize} pixels`} onChange={event => onChange({ chatFontSize: Number(event.target.value) })} /><output htmlFor="appearance-text-size">{preferences.chatFontSize} px</output></div></div>
          </div>
        </section>

        <section className="preference-section" aria-labelledby="appearance-layout-heading">
          <div className="preference-section-heading"><h2 id="appearance-layout-heading"><LayoutPanelLeft size={17} aria-hidden="true" />Layout</h2></div>
          <div className="preference-group">
            <div className="preference-row"><div className="preference-copy"><label htmlFor="appearance-density">Interface density</label></div><select id="appearance-density" value={preferences.density} onChange={event => onChange({ density: event.target.value as AppearancePreferences['density'] })}><option value="comfortable">Comfortable</option><option value="compact">Compact</option></select></div>
            <div className="preference-row"><div className="preference-copy"><label htmlFor="appearance-width">Conversation width</label></div><select id="appearance-width" value={preferences.chatWidth} onChange={event => onChange({ chatWidth: event.target.value as AppearancePreferences['chatWidth'] })}><option value="standard">Standard</option><option value="wide">Wide</option><option value="full">Full width</option></select></div>
          </div>
        </section>

        <section className="preference-section" aria-labelledby="appearance-motion-heading">
          <div className="preference-section-heading"><h2 id="appearance-motion-heading"><Play size={17} aria-hidden="true" />Motion</h2></div>
          <div className="preference-group">
            <div className="preference-row">
              <div className="preference-copy"><label htmlFor="appearance-thinking">Thinking indicator</label></div>
              <select id="appearance-thinking" value={preferences.thinking} onChange={event => onChange({ thinking: event.target.value as AppearancePreferences['thinking'] })}>
                <option value="ribbon">Flowing ribbon</option><option value="pulse">Pulsing dot</option>
              </select>
            </div>
            <div className="preference-row preference-toggle">
              <div className="preference-copy">
                <label htmlFor="appearance-motion">Reduce motion</label>
                <p id="motion-help">Keep animations still even when your device allows motion.</p>
              </div>
              <input id="appearance-motion" type="checkbox" role="switch" className="switch"
                aria-describedby="motion-help" checked={preferences.motion === 'reduced'}
                onChange={event => onChange({ motion: event.target.checked ? 'reduced' : 'system' })} />
            </div>
            <div className="preference-row">
              <div className="preference-copy"><label htmlFor="appearance-motion-speed">Animation speed</label></div>
              <select id="appearance-motion-speed" value={preferences.motionSpeed} onChange={event => onChange({ motionSpeed: event.target.value as AppearancePreferences['motionSpeed'] })}>
                <option value="fast">Fast</option><option value="standard">Standard</option><option value="slow">Slow</option>
              </select>
            </div>
          </div>
          <MotionPreview motion={preferences.motion} speed={preferences.motionSpeed} />
        </section>

      </div>
    </div>
    <HomeWallpaperSettings preferences={preferences} onChange={onChange} />
  </div>;
}
