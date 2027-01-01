import { AppWindow, Bug, Check, Cookie, Database, ExternalLink, Monitor, MoreVertical, RotateCw, RotateCwSquare, Search, SmartphoneNfc, Video, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, nativeAvailable } from '../lib/api';
import { DEVICES, PRIVATE, SHARED, type BrowserView, type PageScheme } from '../lib/browserSettings';
import type { BrowserProfile } from '../lib/types';
import { Choice, NumberField } from './ui/Fields';
import { menuKeys, Popover } from './ui/Popover';
import { Select } from './ui/Select';
import './BrowserMenu.css';

const ZOOMS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
export const SCHEMES: { value: PageScheme; label: string }[] = [{ value: 'system', label: 'System' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }];
export const nextZoom = (zoom: number, step: 1 | -1) => (step > 0 ? ZOOMS.find(value => value > zoom + 0.001) ?? 3 : [...ZOOMS].reverse().find(value => value < zoom - 0.001) ?? 0.5);

export function BrowserMenu({ view, open: page, local, deviceBar, recording, onRecord, onFind, onReload, onDevtools, onWindow, onSystem, onDeviceBar, onZoom, onScheme, onProfile, onClear }: {
  view: BrowserView; open: boolean; local: boolean; deviceBar: boolean;
  /** This page, or the one of another tab. */
  recording?: 'here' | 'elsewhere'; onRecord: () => void;
  onFind: () => void; onReload: () => void; onDevtools: () => void; onWindow: () => void; onSystem: () => void; onDeviceBar: () => void;
  onZoom: (zoom: number) => void; onScheme: (scheme: PageScheme) => void; onProfile: (profile: string) => void; onClear: (what: 'cookies' | 'cache') => void;
}) {
  const [open, setOpen] = useState(false);
  const [profiles, setProfiles] = useState<BrowserProfile[]>([]);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (open && nativeAvailable) void api.browserProfiles?.('list').then(setProfiles, () => {}); }, [open]);
  const item = (label: string, icon: React.ReactNode, pick: () => void, disabled = !page, title?: string) =>
    <button type="button" role="menuitem" disabled={disabled} title={title} onClick={() => { setOpen(false); pick(); }}>{icon}{label}</button>;
  return <>
    <button ref={trigger} type="button" className="icon-button" aria-label="More browser actions" title="More browser actions" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}><MoreVertical size={15} /></button>
    <Popover open={open} onClose={() => setOpen(false)} anchor={trigger} align="end" role="menu" label="Browser actions" className="ui-menu browser-menu" onKeyDown={menuKeys}>
      {item('Find on page', <Search size={14} />, onFind)}
      {item(recording === 'here' ? 'Stop recording' : 'Record this page', <Video size={14} />, onRecord, !page || recording === 'elsewhere', recording === 'elsewhere' ? 'Another page is being recorded' : 'Makes a video of what happens on the page')}
      {item('Reload without cache', <RotateCw size={14} />, onReload)}
      {item('Developer tools', <Bug size={14} />, onDevtools)}
      {item(deviceBar ? 'Hide device sizes' : 'Show device sizes', <SmartphoneNfc size={14} />, onDeviceBar, false)}
      {item('Open in its own window', <AppWindow size={14} />, onWindow)}
      {item('Open in the system browser', <ExternalLink size={14} />, onSystem, !page || local, local ? 'Not for local files' : undefined)}
      <hr />
      <div className="browser-menu-row" role="group" aria-label="Page zoom"><span>Zoom</span><span className="browser-menu-zoom">
        <button type="button" aria-label="Zoom out page" disabled={view.zoom <= 0.5} onClick={() => onZoom(nextZoom(view.zoom, -1))}>−</button>
        <button type="button" aria-label="Reset page zoom" title="Reset" disabled={view.zoom === 1} onClick={() => onZoom(1)}>{Math.round(view.zoom * 100)}%</button>
        <button type="button" aria-label="Zoom in page" disabled={view.zoom >= 3} onClick={() => onZoom(nextZoom(view.zoom, 1))}>+</button></span></div>
      <div className="browser-menu-row"><span>Page</span><Choice label="Page appearance" value={view.scheme} options={SCHEMES} onChange={onScheme} /></div>
      <hr />
      <div role="group" aria-label="Profile" className="browser-menu-profiles"><small>Profile</small>
        {[{ id: SHARED, name: 'Default' }, ...profiles, { id: PRIVATE, name: 'Private' }].map(profile => <button key={profile.id} type="button" role="menuitemradio" aria-checked={view.profile === profile.id}
          title={profile.id === PRIVATE ? 'Forgets everything when the tab closes' : undefined} onClick={() => { setOpen(false); onProfile(profile.id); }}>
          <span className="browser-menu-check">{view.profile === profile.id && <Check size={13} />}</span>{profile.name}</button>)}</div>
      <hr />
      {item('Clear cookies', <Cookie size={14} />, () => onClear('cookies'))}
      {item('Clear cache', <Database size={14} />, () => onClear('cache'))}
    </Popover>
  </>;
}

/** The size a page thinks it has. */
export function BrowserDeviceBar({ view, scale, onChange, onClose }: { view: BrowserView; scale: number; onChange: (values: Partial<BrowserView>) => void; onClose: () => void }) {
  const fixed = view.width > 0;
  const size = (values: Partial<BrowserView>) => onChange({ ...values, device: 'own' });
  return <div className="browser-device-bar" role="toolbar" aria-label="Device size">
    <Monitor size={14} aria-hidden="true" />
    <Select label="Device" value={view.device} align="start" options={[...DEVICES.map(device => ({ value: device.id, label: device.label, hint: device.width ? `${device.width} × ${device.height}` : undefined })), ...(view.device === 'own' ? [{ value: 'own', label: 'Own size' }] : [])]}
      onChange={id => { const device = DEVICES.find(entry => entry.id === id); if (device) onChange({ device: id, width: device.width, height: device.height }); }} />
    {fixed && <>
      <NumberField label="Width" value={view.width} min={200} max={3840} step={10} onCommit={width => size({ width })} /><span aria-hidden="true">×</span>
      <NumberField label="Height" value={view.height} min={200} max={3840} step={10} onCommit={height => size({ height })} />
      <button type="button" className="icon-button" aria-label="Turn the device" title="Turn" onClick={() => onChange({ width: view.height, height: view.width })}><RotateCwSquare size={14} /></button>
      {scale < 1 && <span className="browser-device-scale" title="Drawn smaller to fit. The page sees its real size.">{Math.round(scale * 100)}%</span>}
    </>}
    <button type="button" className="icon-button browser-device-close" aria-label="Hide device sizes" onClick={onClose}><X size={14} /></button>
  </div>;
}
