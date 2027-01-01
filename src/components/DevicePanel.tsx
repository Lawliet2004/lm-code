import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { ArrowLeft, Camera, ChevronLeft, Circle, Link2, Moon, PackagePlus, Power, RefreshCw, RotateCw, Smartphone, Square } from 'lucide-react';
import { deviceApi, gesture, KEYS, type Device, type DeviceAction, type Devices } from '../lib/devices';
import { errorMessage } from '../lib/api';
import { MoreMenu } from './ui/Menu';
import './DevicePanel.css';

const PAUSE = 120, AFTER_ERROR = 1500, GIVE_UP = 4;
const STATE = { ready: 'On', off: 'Off', starting: 'Starting', refused: 'Allow this computer on the phone' } as const;

/** A phone, an emulator or a simulator beside the thread. */
export function DevicePanel({ onAttachImage }: { onAttachImage?: (attachment: { name: string; dataUrl: string }) => void }) {
  const [found, setFound] = useState<Devices>();
  const [chosen, setChosen] = useState<Device>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const load = useCallback(async () => {
    try { setFound(await deviceApi.list()); setError(''); } catch (e) { setError(errorMessage(e)); }
  }, []);
  useEffect(() => {
    if (chosen) return;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const again = async () => { if (!document.hidden) await load(); if (!stopped) timer = setTimeout(again, 4000); };
    void again();
    return () => { stopped = true; clearTimeout(timer); };
  }, [chosen, load]);
  async function start(device: Device) {
    if (device.state === 'ready') { setChosen(device); return; }
    setBusy(device.id);
    try { await deviceApi.power(device, true); await load(); } catch (e) { setError(errorMessage(e)); } finally { setBusy(''); }
  }
  if (chosen) return <Screen key={chosen.id} device={chosen} onBack={() => setChosen(undefined)} onAttachImage={onAttachImage} />;
  return <section className="device-panel" aria-label="Devices">
    <header><h2>Devices</h2><button type="button" className="icon-button" aria-label="Look again" title="Look again" onClick={() => void load()}><RefreshCw size={15} /></button></header>
    {(error || found?.problem) && <p className="error-banner" role="alert">{error || found?.problem}</p>}
    {!found && !error && <p className="device-note" role="status">Looking for devices…</p>}
    {found && found.devices.length > 0 && <ul className="device-list">{found.devices.map(device => <li key={device.kind + device.id}>
      <Smartphone size={18} aria-hidden="true" />
      <span><strong>{device.name}</strong><small>{device.detail} · {STATE[device.state]}</small></span>
      {(device.state === 'ready' || device.state === 'off') && <button type="button" className="secondary" disabled={!!busy} onClick={() => void start(device)}>{busy === device.id ? 'Starting…' : device.state === 'ready' ? 'Open' : 'Start'}</button>}
    </li>)}</ul>}
    {found && !found.devices.length && !found.problem && <div className="device-empty">
      <Smartphone size={26} aria-hidden="true" />
      <h3>{found.android || found.ios ? 'No device yet' : 'Android and iOS tools are missing'}</h3>
      {found.android
        ? <p>Connect an Android phone with USB debugging turned on{found.emulators ? ', or make an emulator in Android Studio' : ''}.</p>
        : <p>Install the Android SDK Platform-Tools, for example with Android Studio. iOS simulators need a Mac with Xcode.</p>}
      <p>LM Code looks again by itself.</p>
    </div>}
  </section>;
}

function Screen({ device, onBack, onAttachImage }: { device: Device; onBack: () => void; onAttachImage?: (attachment: { name: string; dataUrl: string }) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const press = useRef<{ x: number; y: number; at: number } | undefined>(undefined);
  const typed = useRef<{ text: string; timer?: ReturnType<typeof setTimeout> }>({ text: '' });
  const order = useRef<Promise<unknown>>(Promise.resolve());
  const [shown, setShown] = useState(false);
  const [error, setError] = useState('');
  const [lost, setLost] = useState(false);
  const [dark, setDark] = useState(false);
  const [landscape, setLandscape] = useState(false);
  const [address, setAddress] = useState<string>();
  const [working, setWorking] = useState('');
  const touch = device.kind === 'android';

  useEffect(() => {
    if (lost) return;
    let stopped = false, failures = 0;
    let timer: ReturnType<typeof setTimeout>;
    const next = async () => {
      let wait = PAUSE;
      if (!document.hidden) {
        try {
          const picture = await createImageBitmap(new Blob([await deviceApi.picture(device)], { type: 'image/png' }));
          const target = canvas.current;
          if (!stopped && target) {
            if (target.width !== picture.width || target.height !== picture.height) { target.width = picture.width; target.height = picture.height; }
            target.getContext('2d')?.drawImage(picture, 0, 0);
            setShown(true);
            if (failures) setError('');
            failures = 0;
          }
          picture.close();
        } catch (e) {
          if (stopped) return;
          setError(errorMessage(e));
          if (++failures >= GIVE_UP) { setLost(true); return; }
          wait = AFTER_ERROR;
        }
      }
      if (!stopped) timer = setTimeout(next, wait);
    };
    void next();
    return () => { stopped = true; clearTimeout(timer); };
  }, [device, lost]);

  /** One after another, as a person did them. */
  const act = useCallback((action: DeviceAction, done?: () => void) => {
    const turn = order.current.then(() => deviceApi.act(device, action)).then(() => { setError(''); done?.(); }, e => setError(errorMessage(e)));
    order.current = turn;
    return turn;
  }, [device]);
  const flush = useCallback(() => {
    clearTimeout(typed.current.timer);
    const { text } = typed.current;
    typed.current = { text: '' };
    if (text) void act({ do: 'text', text });
  }, [act]);
  useEffect(() => () => clearTimeout(typed.current.timer), []);

  const at = (event: PointerEvent<HTMLCanvasElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const place = (value: number, size: number, pixels: number) => Math.max(0, Math.min(pixels - 1, Math.round(value / size * pixels)));
    return { x: place(event.clientX - box.left, box.width, event.currentTarget.width), y: place(event.clientY - box.top, box.height, event.currentTarget.height), at: event.timeStamp };
  };
  function key(event: KeyboardEvent) {
    if (!touch || event.ctrlKey || event.metaKey || event.altKey || event.nativeEvent.isComposing) return;
    // Shift+Tab leaves the screen, so the keyboard is never caught in it.
    if (event.key === 'Tab' && event.shiftKey) return;
    const named = KEYS[event.key];
    if (!named && event.key.length !== 1) return;
    event.preventDefault();
    event.stopPropagation();
    if (named) { flush(); void act({ do: 'key', key: named }); return; }
    typed.current.text += event.key;
    clearTimeout(typed.current.timer);
    typed.current.timer = setTimeout(flush, 200);
  }
  async function install() {
    const path = await open({ multiple: false, directory: !touch, title: 'Choose an app', ...(touch && { filters: [{ name: 'Android app', extensions: ['apk'] }] }) });
    if (typeof path !== 'string') return;
    setWorking('Installing…');
    await act({ do: 'install', path });
    setWorking('');
  }
  function attach() {
    const target = canvas.current;
    if (target) onAttachImage?.({ name: `${device.name}.png`, dataUrl: target.toDataURL('image/png') });
  }
  async function off() {
    setWorking('Turning off…');
    try { await deviceApi.power(device, false); onBack(); } catch (e) { setError(errorMessage(e)); setWorking(''); }
  }
  const tool = (label: string, icon: ReactNode, run: () => void) => <button type="button" className="icon-button" aria-label={label} title={label} onClick={run}>{icon}</button>;
  return <section className="device-panel" aria-label={device.name}>
    <header>
      {tool('All devices', <ArrowLeft size={16} />, onBack)}<h2>{device.name}</h2>
      {working && <span className="device-note" role="status">{working}</span>}
      {onAttachImage && shown && tool('Add the screen to the message', <Camera size={15} />, attach)}
      <MoreMenu label="More for this device" items={[
        { label: dark ? 'Use light mode' : 'Use dark mode', icon: <Moon size={14} />, onPick: () => void act({ do: 'dark', on: !dark }, () => setDark(!dark)) },
        ...(touch ? [{ label: landscape ? 'Turn upright' : 'Turn sideways', icon: <RotateCw size={14} />, onPick: () => void act({ do: 'rotate', landscape: !landscape }, () => setLandscape(!landscape)) }] : []),
        { label: 'Open an address…', icon: <Link2 size={14} />, onPick: () => setAddress('http://localhost:') },
        { label: 'Install an app…', icon: <PackagePlus size={14} />, onPick: () => void install() },
        ...(device.physical ? [] : [{ label: 'Turn off', icon: <Power size={14} />, onPick: () => void off() }]),
      ]} />
    </header>
    {address !== undefined && <form className="device-address" onSubmit={event => { event.preventDefault(); void act({ do: 'open', url: address }, () => setAddress(undefined)); }}>
      <input aria-label="Address to open" autoFocus spellCheck={false} value={address} onChange={event => setAddress(event.target.value)} onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); setAddress(undefined); } }} />
      <button className="primary">Open</button><button type="button" className="secondary" onClick={() => setAddress(undefined)}>Cancel</button>
    </form>}
    {error && <p className="error-banner" role="alert">{error}{lost && <button type="button" className="secondary" onClick={() => { setError(''); setLost(false); }}>Try again</button>}</p>}
    <div className="device-stage">
      {!shown && !error && <p className="device-note" role="status">Waiting for the screen…</p>}
      <canvas ref={canvas} hidden={!shown} tabIndex={0} role="application" aria-label={touch ? `Screen of ${device.name}. Click, drag and type on it.` : `Screen of ${device.name}`} data-touch={touch || undefined}
        onPointerDown={event => { if (!touch || event.button !== 0) return; event.currentTarget.setPointerCapture(event.pointerId); press.current = at(event); }}
        onPointerUp={event => { const from = press.current; press.current = undefined; if (from) { flush(); void act(gesture(from, at(event), event.currentTarget.width)); } }}
        onPointerCancel={() => { press.current = undefined; }} onKeyDown={key} />
    </div>
    {touch ? <footer>
      {tool('Back', <ChevronLeft size={18} />, () => void act({ do: 'key', key: 'back' }))}
      {tool('Home', <Circle size={14} />, () => void act({ do: 'key', key: 'home' }))}
      {tool('Recent apps', <Square size={13} />, () => void act({ do: 'key', key: 'recents' }))}
    </footer> : <p className="device-note">Apple’s tools only show the screen. Tap and type in the Simulator app.</p>}
  </section>;
}
