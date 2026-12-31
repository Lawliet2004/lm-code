import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { Check, ChevronDown, ImagePlus, Monitor, Moon, Play, RotateCcw, Sun } from 'lucide-react';
import {
  accentColors, codeFonts, currentLook, defaultAppearance, glossLevels, lookColors, lookPatch, looks, palettePresets, prefersReducedMotion, syntaxPresets, tintLevels,
  type AppearancePreferences, type LookId, type ResolvedTheme,
} from '../lib/appearance';
import { homeWallpapers, prepareWallpaper, wallpaperUrl, type HomeWallpaper } from '../lib/homeWallpaper';
import { AppearancePreview } from './appearance/AppearancePreview';
import { ColorControl, ColorStudio } from './appearance/ColorStudio';
import './AppearanceSettings.css';

const modes = [
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
  { value: 'system', label: 'System', icon: Monitor },
] as const;
const tabs = [['theme', 'Theme'], ['background', 'Background'], ['text', 'Text & code'], ['layout', 'Layout & motion']] as const;
type Tab = typeof tabs[number][0];

type Props = {
  preferences: AppearancePreferences;
  theme: ResolvedTheme;
  onChange: (patch: Partial<AppearancePreferences>) => void;
};

/** One question with a few answers, all in view. */
function Choice<T extends string>({ children, options, value, onChange, help }: {
  children: ReactNode; options: readonly (readonly [T, ReactNode])[]; value: T; onChange: (value: T) => void; help?: string;
}) {
  const id = useId();
  return <div className="preference-row">
    <div className="preference-copy"><span className="preference-title" id={id}>{children}</span>{help && <p>{help}</p>}</div>
    <div className="appearance-choice" role="group" aria-labelledby={id}>
      {options.map(([option, label]) => <button key={option} type="button" aria-pressed={value === option} onClick={() => onChange(option)}>{label}</button>)}
    </div>
  </div>;
}

function SizeRow({ children, min, max, value, onChange }: { children: ReactNode; min: number; max: number; value: number; onChange: (value: number) => void }) {
  const id = useId();
  return <div className="preference-row">
    <div className="preference-copy"><label htmlFor={id}>{children}</label></div>
    <div className="appearance-range">
      <input id={id} type="range" min={min} max={max} step="1" value={value} aria-valuetext={`${value} pixels`} onChange={event => onChange(event.target.valueAsNumber)} />
      <output htmlFor={id}>{value} px</output>
    </div>
  </div>;
}

const lookStyle = (id: LookId, theme: ResolvedTheme) => {
  const { homeWallpaper } = looks[id];
  const image = wallpaperUrl(homeWallpaper, '');
  return {
    ...Object.fromEntries(Object.entries(lookColors(id, theme)).map(([name, color]) => [name.replace('--', '--look-'), color])),
    ...(image ? { '--look-image': `url("${image}")` } : {}),
  } as CSSProperties;
};

function ThemeTab({ preferences, theme, onChange, onLook }: Props & { onLook: (id: LookId) => void }) {
  const [fine, setFine] = useState(false);
  const fineId = useId();
  const active = currentLook(preferences);
  const key = theme === 'dark' ? 'darkColors' : 'lightColors';
  const custom = preferences[key]['--accent'];
  const selected = accentColors[preferences.accent];

  function changeAccent(accent: AppearancePreferences['accent'], color?: string) {
    const colors = { ...preferences[key] };
    if (color) colors['--accent'] = color;
    else delete colors['--accent'];
    onChange({ accent, [key]: colors });
  }

  return <>
    <section className="appearance-block">
      <div className="appearance-block-head"><h2 id="appearance-looks">Look</h2><span>{active ? looks[active].label : 'Your own mix'}</span></div>
      <div className="appearance-looks" role="group" aria-labelledby="appearance-looks">
        {(Object.keys(looks) as LookId[]).map(id => <button key={id} type="button" className="appearance-look" aria-pressed={active === id} aria-label={`${looks[id].label} look`} onClick={() => onLook(id)}>
          <span className="appearance-look-art" data-wallpaper={looks[id].homeWallpaper !== 'none'} style={lookStyle(id, theme)} aria-hidden="true">
            <i /><b><u /><u /><s /></b>
            {active === id && <span className="appearance-tick"><Check size={12} strokeWidth={2.75} /></span>}
          </span>
          {looks[id].label}
        </button>)}
      </div>
    </section>
    <section className="appearance-block">
      <div className="appearance-block-head"><h2 id="appearance-accents">App color</h2><span>{custom ? 'Custom' : selected.label}</span></div>
      <div className="appearance-accent-row">
        <div className="appearance-accents" role="group" aria-labelledby="appearance-accents">
          {Object.entries(accentColors).map(([value, color]) => {
            const pressed = !custom && preferences.accent === value;
            return <button type="button" key={value} className="appearance-accent" title={color.label} aria-label={`${color.label} app color`} aria-pressed={pressed}
              onClick={() => changeAccent(value as AppearancePreferences['accent'])}>
              <span className="appearance-swatch" style={{ backgroundColor: color[theme] }} aria-hidden="true">{pressed && <Check size={13} strokeWidth={2.75} />}</span>
            </button>;
          })}
        </div>
        <ColorControl key={`${theme}-${preferences.accent}`} token="--accent" label={`Custom ${theme} color`} value={custom}
          resolved={selected[theme]} onChange={(_, color) => changeAccent(preferences.accent, color)} />
      </div>
    </section>
    <section className="appearance-fine">
      <button type="button" className="appearance-fine-toggle" aria-expanded={fine} aria-controls={fineId} onClick={() => setFine(value => !value)}>Fine-tune colors<ChevronDown size={15} aria-hidden="true" /></button>
      <div id={fineId} hidden={!fine}>{fine && <div className="preference-group">
        <Choice options={Object.entries(palettePresets) as [AppearancePreferences['palette'], string][]} value={preferences.palette} onChange={palette => onChange({ palette })}
          help="The grays under everything else.">Base palette</Choice>
        <Choice options={Object.entries(tintLevels) as [AppearancePreferences['tint'], string][]} value={preferences.tint} onChange={tint => onChange({ tint })}
          help="How much of the app color reaches the background.">Workspace tint</Choice>
        <ColorStudio preferences={preferences} theme={theme} onChange={onChange} />
      </div>}</div>
    </section>
  </>;
}

function BackgroundTab({ preferences, onChange }: Omit<Props, 'theme'>) {
  const fileInput = useRef<HTMLInputElement>(null);
  const applyImage = useRef<typeof onChange | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  useLayoutEffect(() => {
    applyImage.current = onChange;
    return () => { applyImage.current = null; };
  }, [onChange]);

  async function upload(file: File) {
    setLoading(true); setError('');
    try {
      const image = await prepareWallpaper(file);
      applyImage.current?.({ homeWallpaper: 'custom', customWallpaper: image });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not set this wallpaper.');
    } finally { setLoading(false); }
  }
  const choices: [HomeWallpaper, string][] = [['none', 'None'], ...Object.entries(homeWallpapers) as [keyof typeof homeWallpapers, string][]];
  if (preferences.customWallpaper) choices.push(['custom', 'My image']);
  const level = preferences.glossiness;
  const named = Object.entries(glossLevels).find(([, value]) => value === level)?.[0];

  return <>
    <section className="appearance-block">
      <div className="appearance-block-head"><h2 id="appearance-wallpapers">Wallpaper</h2><span>Behind the start page and your threads</span></div>
      <div className="appearance-wallpapers" role="group" aria-labelledby="appearance-wallpapers">
        {choices.map(([id, label]) => {
          const url = wallpaperUrl(id, preferences.customWallpaper);
          const pressed = preferences.homeWallpaper === id;
          return <button key={id} type="button" className="appearance-wallpaper" aria-pressed={pressed} disabled={loading} onClick={() => { setError(''); onChange({ homeWallpaper: id }); }}>
            <span aria-hidden="true">{url && <img src={url} alt="" loading="lazy" />}{pressed && <span className="appearance-tick"><Check size={12} strokeWidth={2.75} /></span>}</span>
            {label}
          </button>;
        })}
        <button type="button" className="appearance-wallpaper is-upload" disabled={loading} title="JPEG, PNG or WebP, up to 16 MB" onClick={() => fileInput.current?.click()}>
          <span aria-hidden="true"><ImagePlus size={20} strokeWidth={1.6} /></span>{loading ? 'Preparing…' : 'Upload wallpaper'}
        </button>
        <input ref={fileInput} type="file" hidden accept="image/jpeg,image/png,image/webp" onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void upload(file);
        }} />
      </div>
      {preferences.customWallpaper && <button type="button" className="appearance-link" disabled={loading}
        onClick={() => onChange({ customWallpaper: '', ...(preferences.homeWallpaper === 'custom' ? { homeWallpaper: 'none' as const } : {}) })}>Remove my image</button>}
      {error && <p className="appearance-error" role="alert">{error}</p>}
    </section>
    <section className="appearance-block">
      <div className="appearance-block-head"><h2><label htmlFor="appearance-gloss">Gloss intensity</label></h2><span>{named ?? 'Custom'} · {level}%</span></div>
      <div className="appearance-gloss">
        <input id="appearance-gloss" type="range" min="0" max="100" step="1" value={level} aria-describedby="appearance-gloss-help" aria-valuetext={`${level}% (${named ?? 'Custom'})`}
          onChange={event => onChange({ glossiness: event.target.valueAsNumber })} />
        <div role="group" aria-label="Surface finish">{Object.entries(glossLevels).map(([label, value]) =>
          <button type="button" key={label} style={{ '--at': value / 100 } as CSSProperties} aria-pressed={level === value} onClick={() => onChange({ glossiness: value })}>{label}</button>)}</div>
      </div>
      <p id="appearance-gloss-help" className="appearance-note">{preferences.homeWallpaper === 'none' ? 'Adds shine to panels and buttons. With a wallpaper, higher levels let it show through.' : 'Adds shine, and above 50% lets the wallpaper show through panels.'}</p>
    </section>
  </>;
}

const chatFonts = [['plex', <span key="a" style={{ fontFamily: "'IBM Plex Sans'" }}>Plex Sans</span>], ['system', <span key="b" style={{ fontFamily: 'system-ui' }}>System</span>], ['serif', <span key="c" style={{ fontFamily: "'IBM Plex Serif'" }}>Plex Serif</span>]] as const;

function TextTab({ preferences, onChange }: Omit<Props, 'theme'>) {
  return <div className="appearance-columns">
    <section className="appearance-block">
      <div className="appearance-block-head"><h2>Conversation</h2></div>
      <div className="preference-group">
        <Choice options={chatFonts} value={preferences.chatFont} onChange={chatFont => onChange({ chatFont })}>Chat font</Choice>
        <SizeRow min={12} max={20} value={preferences.chatFontSize} onChange={chatFontSize => onChange({ chatFontSize })}>Text size</SizeRow>
      </div>
    </section>
    <section className="appearance-block">
      <div className="appearance-block-head"><h2>Code</h2><span>Also in the editor and terminal</span></div>
      <div className="preference-group">
        <div className="preference-row"><div className="preference-copy"><label htmlFor="appearance-code-font">Code font</label></div>
          <select id="appearance-code-font" value={preferences.codeFont} onChange={event => onChange({ codeFont: event.target.value as AppearancePreferences['codeFont'] })}>
            {Object.entries(codeFonts).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></div>
        <SizeRow min={11} max={18} value={preferences.codeFontSize} onChange={codeFontSize => onChange({ codeFontSize })}>Code size</SizeRow>
        <div className="preference-row"><div className="preference-copy"><label htmlFor="appearance-syntax">Syntax palette</label></div>
          <select id="appearance-syntax" value={preferences.syntax} onChange={event => onChange({ syntax: event.target.value as AppearancePreferences['syntax'] })}>
            {Object.entries(syntaxPresets).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></div>
        <div className="preference-row preference-toggle"><div className="preference-copy"><label htmlFor="appearance-bold">Bold keywords</label></div>
          <input id="appearance-bold" type="checkbox" role="switch" className="switch" checked={preferences.boldKeywords} onChange={event => onChange({ boldKeywords: event.target.checked })} /></div>
        <div className="preference-row preference-toggle"><div className="preference-copy"><label htmlFor="appearance-italic">Italic comments</label></div>
          <input id="appearance-italic" type="checkbox" role="switch" className="switch" checked={preferences.italicComments} onChange={event => onChange({ italicComments: event.target.checked })} /></div>
      </div>
    </section>
  </div>;
}

const reducedBySystem = () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function LayoutTab({ preferences, onChange, onReplay }: Omit<Props, 'theme'> & { onReplay: () => void }) {
  const [systemReduced, setSystemReduced] = useState(reducedBySystem);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setSystemReduced(media.matches);
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);
  const still = preferences.motion === 'reduced' || systemReduced;
  return <div className="appearance-columns">
    <section className="appearance-block">
      <div className="appearance-block-head"><h2>Layout</h2></div>
      <div className="preference-group">
        <Choice options={[['comfortable', 'Comfortable'], ['compact', 'Compact']]} value={preferences.density} onChange={density => onChange({ density })}>Interface density</Choice>
        <Choice options={[['standard', 'Standard'], ['wide', 'Wide'], ['full', 'Full']]} value={preferences.chatWidth} onChange={chatWidth => onChange({ chatWidth })}>Chat width</Choice>
      </div>
    </section>
    <section className="appearance-block">
      <div className="appearance-block-head"><h2>Motion</h2>
        <button type="button" className="appearance-link" disabled={still} onClick={() => { if (!prefersReducedMotion()) onReplay(); }}><Play size={12} aria-hidden="true" />Replay animation</button></div>
      <div className="preference-group">
        <Choice options={[['ribbon', 'Ribbon'], ['pulse', 'Dot']]} value={preferences.thinking} onChange={thinking => onChange({ thinking })}>Thinking indicator</Choice>
        <Choice options={[['fast', 'Fast'], ['standard', 'Standard'], ['slow', 'Slow']]} value={preferences.motionSpeed} onChange={motionSpeed => { onChange({ motionSpeed }); if (!still) onReplay(); }}>Animation speed</Choice>
        <div className="preference-row preference-toggle">
          <div className="preference-copy"><label htmlFor="appearance-motion">Reduce motion</label><p id="motion-help">{systemReduced ? 'Your device already asks for less motion.' : 'Keep everything still.'}</p></div>
          <input id="appearance-motion" type="checkbox" role="switch" className="switch" aria-describedby="motion-help" checked={preferences.motion === 'reduced'}
            onChange={event => onChange({ motion: event.target.checked ? 'reduced' : 'system' })} />
        </div>
      </div>
    </section>
  </div>;
}

export function AppearanceSettings({ preferences, theme, onChange, onReset, saveError }: Props & { onReset: () => void; saveError: string }) {
  const [tab, setTab] = useState<Tab>('theme');
  const [replay, setReplay] = useState(0);
  const [undo, setUndo] = useState<{ before: AppearancePreferences; text: string } | null>(null);
  /** The change that offered the undo. Any later one takes the offer back. */
  const offered = useRef(false);
  const tabList = useRef<HTMLDivElement>(null);
  const isDefault = (Object.keys(defaultAppearance) as (keyof AppearancePreferences)[]).every(key =>
    key === 'lightColors' || key === 'darkColors' ? Object.keys(preferences[key]).length === 0 : preferences[key] === defaultAppearance[key]);
  useEffect(() => {
    if (offered.current) offered.current = false;
    else setUndo(null);
  }, [preferences]);

  function offerUndo(text: string, apply: () => void) {
    offered.current = true;
    setUndo({ before: preferences, text });
    apply();
  }
  function moveTab(event: KeyboardEvent) {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = tabs[(tabs.findIndex(([id]) => id === tab) + step + tabs.length) % tabs.length][0];
    setTab(next);
    tabList.current?.querySelector<HTMLButtonElement>(`[data-tab="${next}"]`)?.focus();
  }

  return <div className="settings-page appearance-settings">
    <div className="page-heading appearance-heading">
      <div><h1>Appearance</h1>
        {undo ? <p role="status">{undo.text} <button type="button" className="appearance-link" onClick={() => { onChange(undo.before); setUndo(null); }}>Undo</button></p>
          : <p>Changes apply at once and stay on this device.</p>}</div>
      <div className="appearance-choice appearance-mode" role="group" aria-label="Light or dark">
        {modes.map(({ value, label, icon: Icon }) => <button key={value} type="button" aria-label={`Use ${value} appearance`} aria-pressed={preferences.theme === value} onClick={() => onChange({ theme: value })}><Icon size={15} aria-hidden="true" />{label}</button>)}
      </div>
    </div>
    {saveError && <p className="appearance-save-error" role="alert">{saveError}</p>}
    <AppearancePreview theme={theme} codeFirst={tab === 'text'} run={`${replay}-${preferences.motionSpeed}`} />
    <div className="appearance-tabs">
      <div ref={tabList} role="tablist" aria-label="Appearance" onKeyDown={moveTab}>
        {tabs.map(([id, label]) => <button key={id} type="button" role="tab" data-tab={id} id={`appearance-tab-${id}`} aria-selected={tab === id} aria-controls="appearance-panel" tabIndex={tab === id ? 0 : -1} onClick={() => setTab(id)}>{label}</button>)}
      </div>
      <button type="button" className="appearance-link" disabled={isDefault && !saveError} onClick={() => isDefault ? onReset() : offerUndo('Restored defaults.', onReset)}><RotateCcw size={13} aria-hidden="true" />Reset appearance</button>
    </div>
    <div id="appearance-panel" role="tabpanel" aria-labelledby={`appearance-tab-${tab}`} className="appearance-panel">
      {tab === 'theme' && <ThemeTab preferences={preferences} theme={theme} onChange={onChange} onLook={id => offerUndo(`${looks[id].label} applied.`, () => onChange(lookPatch(id)))} />}
      {tab === 'background' && <BackgroundTab preferences={preferences} onChange={onChange} />}
      {tab === 'text' && <TextTab preferences={preferences} onChange={onChange} />}
      {tab === 'layout' && <LayoutTab preferences={preferences} onChange={onChange} onReplay={() => setReplay(value => value + 1)} />}
    </div>
  </div>;
}
