import { shortcutLabel, shortcutParts } from '../../lib/keybindings';
import './ui.css';

/** A shortcut as keycaps, in the names this system uses. */
export function Keys({ shortcut }: { shortcut: string }) {
  return <span className="ui-keys" role="img" aria-label={shortcutLabel(shortcut)}>
    {shortcutParts(shortcut).map((part, index) => <kbd key={index}>{part}</kbd>)}
  </span>;
}
