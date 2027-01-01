import { Download, X } from 'lucide-react';
import './UpdateNotice.css';

/** Says once that a newer version is there. What is new is on the About page. */
export function UpdateNotice({ version, onOpen, onClose }: { version: string; onOpen: () => void; onClose: () => void }) {
  return <div className="update-notice" role="status">
    <button type="button" onClick={onOpen}><Download size={14} aria-hidden="true" /> LM Code {version} is available</button>
    <button type="button" aria-label="Hide this notice" title="Hide" onClick={onClose}><X size={13} /></button>
  </div>;
}
