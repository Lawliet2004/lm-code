import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { Check, ChevronDown, Download, ImagePlus, Monitor, Moon, Pencil, Play, Plus, RotateCcw, Sun, Trash2, Upload } from 'lucide-react';
import {
  accentColors, codeFonts, contrastLevels, currentLook, defaultAppearance, fontName, forTheme, glossLevels, lookColors, lookPatch, looks, palettePresets, prefersReducedMotion, syntaxPresets, textFonts, themeColors, themePatch, tintLevels,
  type AppearancePreferences, type LookId, type ResolvedTheme,
} from '../lib/appearance';
import { cssProblem } from '../lib/customCss';
import { fontInstalled, installedFonts } from '../lib/fonts';
import { labelFor } from '../lib/keybindings';
import { homeWallpapers, prepareWallpaper, wallpaperUrl, type HomeWallpaper } from '../lib/homeWallpaper';
import { readTheme, writeTheme } from '../lib/themeFile';
import { addTheme, changeTheme, cleanTheme, deleteTheme, isTheme, themeValues, useSavedThemes, type SavedTheme } from '../lib/themes';
import { applyWebviewZoom, loadZoom, saveZoom, ZOOM_CHANGE_EVENT } from '../lib/zoom';
import { NumberField, Switch, TextField } from './ui/Fields';
import { MoreMenu } from './ui/Menu';
import { Select } from './ui/Select';
import { AppearancePreview } from './appearance/AppearancePreview';
import { ColorControl, ColorStudio } from './appearance/ColorStudio';
import './AppearanceSettings.css';

const modes = [
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
  { value: 'system', label: 'System', icon: Monitor },
] as const;
const tabs = [['theme', 'Theme'], ['background', 'Background'], ['text', 'Text & code'], ['layout', 'Layout & motion'], ['css', 'Custom CSS']] as const;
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

const lookStyle = (colors: Record<string, string>, homeWallpaper: HomeWallpaper) => {
  const image = wallpaperUrl(homeWallpaper, '');
  return {
    ...Object.fromEntries(Object.entries(colors).map(([name, color]) => [name.replace('--', '--look-'), color])),
    ...(image ? { '--look-image': `url("${image}")` } : {}),
  } as CSSProperties;
};

function LookButton({ name, label = name, pressed, colors, wallpaper, onPick }: { name: string; label?: string; pressed: boolean; colors: Record<string, string>; wallpaper: HomeWallpaper; onPick: () => void }) {
  return <button type="button" className="appearance-look" aria-pressed={pressed} aria-label={label} onClick={onPick}>
    <span className="appearance-look-art" data-wallpaper={wallpaper !== 'none'} style={lookStyle(colors, wallpaper)} aria-hidden="true">
      <i /><b><u /><u /><s /></b>
      {pressed && <span className="appearance-tick"><Check size={12} strokeWidth={2.75} /></span>}
    </span>
    {name}
  </button>;
}

function ThemeTab({ preferences: all, theme, onChange, onApply }: Props & { onApply: (said: string, patch: Partial<AppearancePreferences>) => void }) {
  const [fine, setFine] = useState(false);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');
  const [renaming, setRenaming] = useState<string>();
  const fineId = useId();
  const file = useRef<HTMLInputElement>(null);
  const own = useSavedThemes();
  const preferences = forTheme(all, theme);
  const change = (patch: Partial<AppearancePreferences>) => onChange(themePatch(all, theme, patch));
  const active = currentLook(all, theme);
  const mine = own.find(item => isTheme(item, all));
  const key = theme === 'dark' ? 'darkColors' : 'lightColors';
  const custom = preferences[key]['--accent'];
  const selected = accentColors[preferences.accent];
  const tell = (work: () => void) => { setNotes(''); setError(''); try { work(); } catch (e) { setError(e instanceof Error ? e.message : 'Could not do that.'); } };

  function changeAccent(accent: AppearancePreferences['accent'], color?: string) {
    const colors = { ...preferences[key] };
    if (color) colors['--accent'] = color;
    else delete colors['--accent'];
    change({ accent, [key]: colors });
  }
  const use = (item: SavedTheme) => onApply(`${item.name} applied.`, { ...item.values, darkLook: null });
  async function bringIn(chosen: File) {
    setNotes(''); setError('');
    try {
      const { name, values, mode, notes: said } = readTheme(await chosen.text(), chosen.name);
      const added = addTheme(name, values);
      onApply(`${added.name} applied.`, { ...added.values, darkLook: null, ...(mode && all.theme !== 'system' && { theme: mode }) });
      setNotes([mode && `${added.name} has only ${mode} colors.`, ...said].filter(Boolean).join(' '));
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not read this file.'); }
  }
  function saveFile(item: SavedTheme) {
    const url = URL.createObjectURL(new Blob([writeTheme(item.name, item.values)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url; link.download = `${item.name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'theme'}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return <>
    <section className="appearance-block">
      <div className="appearance-block-head"><h2 id="appearance-looks">Look{all.darkLook && ` in ${theme} mode`}</h2><span>{active ? looks[active].label : mine?.name ?? 'Your own mix'}</span></div>
      <div className="appearance-looks" role="group" aria-labelledby="appearance-looks">
        {(Object.keys(looks) as LookId[]).map(id => <LookButton key={id} name={looks[id].label} label={`${looks[id].label} look`} pressed={active === id} colors={lookColors(id, theme)} wallpaper={looks[id].homeWallpaper}
          onPick={() => onApply(`${looks[id].label} applied.`, themePatch(all, theme, lookPatch(id)))} />)}
      </div>
    </section>
    <section className="appearance-block">
      <div className="appearance-block-head"><h2 id="appearance-own">Your themes</h2><span className="appearance-theme-actions">
        <button type="button" className="secondary" disabled={!!active || !!mine} title={active || mine ? 'Change something first' : 'Keep the colors, wallpaper and CSS you have now'} onClick={() => tell(() => { const added = addTheme('My theme', cleanTheme({ ...themeValues(preferences), ...(all.darkLook && { lightColors: all.lightColors }) })); setRenaming(added.id); })}><Plus size={13} aria-hidden="true" /> Save this one</button>
        <button type="button" className="secondary" title="A theme file of LM Code, T3 Code or VS Code" onClick={() => file.current?.click()}><Upload size={13} aria-hidden="true" /> Import</button>
        <input ref={file} type="file" hidden aria-label="Theme file" accept=".json,.jsonc,application/json" onChange={event => { const chosen = event.target.files?.[0]; event.target.value = ''; if (chosen) void bringIn(chosen); }} /></span></div>
      {error && <p className="appearance-error" role="alert">{error}</p>}
      {notes && <p className="appearance-note" role="status">{notes}</p>}
      {own.length ? <div className="appearance-looks" role="group" aria-labelledby="appearance-own">{own.map(item => <div key={item.id} className="appearance-own">
        <LookButton name={renaming === item.id ? '' : item.name} label={`Use ${item.name}`} pressed={mine?.id === item.id} colors={themeColors(item.values, theme)} wallpaper={item.values.homeWallpaper} onPick={() => use(item)} />
        {renaming === item.id && <TextField label={`Name of ${item.name}`} value={item.name} maxLength={48} onCommit={name => { changeTheme(item.id, { name }); setRenaming(undefined); }} />}
        <span className="appearance-own-menu"><MoreMenu label={`Actions for ${item.name}`} items={[
          { label: 'Rename', icon: <Pencil size={14} />, onPick: () => setRenaming(item.id) },
          { label: 'Update to what you see', icon: <RotateCcw size={14} />, disabled: mine?.id === item.id, onPick: () => tell(() => changeTheme(item.id, { values: cleanTheme(themeValues(all)) })) },
          { label: 'Export', icon: <Download size={14} />, onPick: () => saveFile(item) }, null,
          { label: 'Delete', icon: <Trash2 size={14} />, danger: true, onPick: () => tell(() => deleteTheme(item.id)) },
        ]} /></span></div>)}</div>
        : <p className="appearance-note">Change a look below and save it, or import a theme file of VS Code or T3 Code.</p>}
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
    <section className="appearance-block">
      <div className="preference-group">
        <div className="preference-row preference-toggle"><div className="preference-copy"><label htmlFor="appearance-dark-look">Another look in dark mode</label><p>{all.darkLook ? `You are changing the ${theme} one now.` : 'One look is used for both modes.'}</p></div>
          <Switch id="appearance-dark-look" label="Another look in dark mode" checked={!!all.darkLook} onChange={on => onChange({ darkLook: on ? { palette: all.palette, accent: all.accent, tint: all.tint, syntax: all.syntax } : null })} /></div>
        <Choice options={Object.entries(contrastLevels) as [AppearancePreferences['contrast'], string][]} value={all.contrast} onChange={contrast => onChange({ contrast })} help="Lines and quiet text.">Contrast</Choice>
      </div>
    </section>
    <section className="appearance-fine">
      <button type="button" className="appearance-fine-toggle" aria-expanded={fine} aria-controls={fineId} onClick={() => setFine(value => !value)}>Fine-tune colors<ChevronDown size={15} aria-hidden="true" /></button>
      <div id={fineId} hidden={!fine}>{fine && <div className="preference-group">
        <Choice options={Object.entries(palettePresets) as [AppearancePreferences['palette'], string][]} value={preferences.palette} onChange={palette => change({ palette })}
          help="The grays under everything else.">Base palette</Choice>
        <Choice options={Object.entries(tintLevels) as [AppearancePreferences['tint'], string][]} value={preferences.tint} onChange={tint => change({ tint })}
          help="How much of the app color reaches the background.">Workspace tint</Choice>
        <ColorStudio preferences={preferences} theme={theme} onChange={change} />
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

const OTHER = 'other font';
/** A font of the app, one found on this computer, or any name. */
function FontRow({ title, help, value, kind, known, same, onChange }: { title: string; help?: string; value: string; kind: 'text' | 'code'; known: Record<string, string>; /** What an empty value follows. */ same?: string; onChange: (font: string) => void }) {
  const id = useId();
  const [typing, setTyping] = useState(false);
  const here = useMemo(() => installedFonts(kind), [kind]);
  const listed = value === '' || value in known || here.includes(value);
  const options = [
    ...(same ? [{ value: '', label: same }] : []),
    ...Object.entries(known).map(([key, label]) => ({ value: key, label, group: 'With LM Code' })),
    ...(value && !listed ? [{ value, label: value, hint: fontInstalled(value) ? undefined : 'Not on this computer', group: 'On this computer' }] : []),
    ...here.map(name => ({ value: name, label: name, group: 'On this computer' })),
    { value: OTHER, label: 'Another font…', group: 'On this computer' },
  ];
  return <div className="preference-row">
    <div className="preference-copy"><label htmlFor={id}>{title}</label>{(help || (value && !listed && !fontInstalled(value))) && <p>{value && !listed && !fontInstalled(value) ? `${value} is not on this computer, so a similar one is used.` : help}</p>}</div>
    {typing ? <TextField id={id} label={title} value="" placeholder="Name of the font" maxLength={64} onCommit={name => { if (name) { if (!fontName.test(name)) throw new Error('Write only its name, such as Fira Code.'); onChange(name); } setTyping(false); }} />
      : <Select id={id} label={title} value={value} options={options} searchable={options.length > 10} onChange={next => (next === OTHER ? setTyping(true) : onChange(next))} />}
  </div>;
}

function TextTab({ preferences, onChange }: Omit<Props, 'theme'>) {
  const [zoom, setZoom] = useState(loadZoom);
  useEffect(() => { const read = () => setZoom(loadZoom()); window.addEventListener(ZOOM_CHANGE_EVENT, read); return () => window.removeEventListener(ZOOM_CHANGE_EVENT, read); }, []);
  const terminalSize = preferences.terminalFontSize || preferences.codeFontSize;
  return <div className="appearance-columns">
    <section className="appearance-block">
      <div className="appearance-block-head"><h2>Text</h2></div>
      <div className="preference-group">
        <FontRow title="Interface font" kind="text" known={textFonts} value={preferences.uiFont} onChange={uiFont => onChange({ uiFont })} />
        <div className="preference-row"><div className="preference-copy"><span className="preference-title">Interface size</span><p>Everything, including text.</p></div>
          <NumberField label="Interface size" value={Math.round(zoom * 100)} min={50} max={300} step={5} unit="%" onCommit={percent => { saveZoom(percent / 100); setZoom(percent / 100); void applyWebviewZoom(percent / 100); }} /></div>
        <FontRow title="Chat font" kind="text" known={textFonts} value={preferences.chatFont} onChange={chatFont => onChange({ chatFont })} />
        <FontRow title="Composer font" kind="text" known={textFonts} same="Same as the chat" value={preferences.promptFont} onChange={promptFont => onChange({ promptFont })} />
        <SizeRow min={12} max={20} value={preferences.chatFontSize} onChange={chatFontSize => onChange({ chatFontSize })}>Text size</SizeRow>
        <div className="preference-row preference-toggle"><div className="preference-copy"><label htmlFor="appearance-math">Render math</label><p>LaTeX between $$ or \\( \\).</p></div>
          <Switch id="appearance-math" label="Render math" checked={preferences.math} onChange={math => onChange({ math })} /></div>
      </div>
    </section>
    <section className="appearance-block">
      <div className="appearance-block-head"><h2>Code</h2><span>Also in the editor</span></div>
      <div className="preference-group">
        <FontRow title="Code font" kind="code" known={codeFonts} value={preferences.codeFont} onChange={codeFont => onChange({ codeFont })} />
        <SizeRow min={11} max={18} value={preferences.codeFontSize} onChange={codeFontSize => onChange({ codeFontSize })}>Code size</SizeRow>
        <FontRow title="Terminal font" kind="code" known={codeFonts} same="Same as code" value={preferences.terminalFont} onChange={terminalFont => onChange({ terminalFont })} />
        <SizeRow min={9} max={24} value={terminalSize} onChange={size => onChange({ terminalFontSize: size === preferences.codeFontSize ? 0 : size })}>Terminal size</SizeRow>
        <div className="preference-row"><div className="preference-copy"><label htmlFor="appearance-syntax">Syntax palette</label></div>
          <Select id="appearance-syntax" label="Syntax palette" value={preferences.syntax} options={Object.entries(syntaxPresets).map(([value, label]) => ({ value: value as AppearancePreferences['syntax'], label }))} onChange={syntax => onChange({ syntax })} /></div>
        <div className="preference-row preference-toggle"><div className="preference-copy"><label htmlFor="appearance-wrap">Wrap long lines</label><p>In code blocks. Each block still has its own button.</p></div>
          <Switch id="appearance-wrap" label="Wrap long lines" checked={preferences.wrapCode} onChange={wrapCode => onChange({ wrapCode })} /></div>
        <div className="preference-row preference-toggle"><div className="preference-copy"><label htmlFor="appearance-bold">Bold keywords</label></div>
          <Switch id="appearance-bold" label="Bold keywords" checked={preferences.boldKeywords} onChange={boldKeywords => onChange({ boldKeywords })} /></div>
        <div className="preference-row preference-toggle"><div className="preference-copy"><label htmlFor="appearance-italic">Italic comments</label></div>
          <Switch id="appearance-italic" label="Italic comments" checked={preferences.italicComments} onChange={italicComments => onChange({ italicComments })} /></div>
      </div>
    </section>
  </div>;
}

function CssTab({ preferences, onChange }: Omit<Props, 'theme'>) {
  const [text, setText] = useState(preferences.customCss);
  const shown = useRef(preferences.customCss);
  useEffect(() => { if (preferences.customCss !== shown.current) { shown.current = preferences.customCss; setText(preferences.customCss); } }, [preferences.customCss]);
  const problem = text.trim() ? cssProblem(text) : null;
  const save = (next: string) => { shown.current = next; onChange({ customCss: next }); };
  const keys = labelFor('theme.noCss');
  // Applied shortly after typing stops, and only when it is allowed.
  useEffect(() => {
    if (text === preferences.customCss || problem) return;
    const timer = setTimeout(() => save(text), 400);
    return () => clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, problem]);
  return <section className="appearance-block">
    <div className="appearance-block-head"><h2><label htmlFor="appearance-css">Custom CSS</label></h2>
      <Switch label="Use custom CSS" checked={preferences.cssOn} onChange={cssOn => onChange({ cssOn })} /></div>
    <textarea id="appearance-css" className="ui-textarea is-mono appearance-css" value={text} spellCheck={false} placeholder={':root[data-theme="dark"] { --surface: #101216; }\n.message-user-bubble { border-radius: 6px; }'} aria-invalid={!!problem || undefined}
      aria-describedby="appearance-css-help" onChange={event => setText(event.target.value)} onBlur={() => { if (!problem && text !== preferences.customCss) save(text); }} />
    {problem && <p className="appearance-error" role="alert">{problem}</p>}
    <p id="appearance-css-help" className="appearance-note">It comes after everything else and is saved with your themes. Colors are variables such as <code>--surface</code>, <code>--text</code> and <code>--accent</code>. {keys ? <>If something disappears, <kbd>{keys}</kbd> turns it off.</> : 'The command palette can turn it off again.'}</p>
  </section>;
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
      {tab === 'theme' && <ThemeTab preferences={preferences} theme={theme} onChange={onChange} onApply={(said, patch) => offerUndo(said, () => onChange(patch))} />}
      {tab === 'background' && <BackgroundTab preferences={preferences} onChange={onChange} />}
      {tab === 'text' && <TextTab preferences={preferences} onChange={onChange} />}
      {tab === 'layout' && <LayoutTab preferences={preferences} onChange={onChange} onReplay={() => setReplay(value => value + 1)} />}
      {tab === 'css' && <CssTab preferences={preferences} onChange={onChange} />}
    </div>
  </div>;
}
