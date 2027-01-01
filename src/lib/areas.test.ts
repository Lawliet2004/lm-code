import { afterEach, expect, it } from 'vitest';
import { stepArea } from './areas';

const at = () => document.activeElement?.id;
afterEach(() => { document.body.innerHTML = ''; });

it('goes around the window and back to where the keyboard was', () => {
  document.body.innerHTML = `<aside class="codex-sidebar"><button class="codex-chat-btn" id="one"></button><div class="active-conversation"><button class="codex-chat-btn" id="open"></button></div></aside>
    <div class="chat-scroll" id="thread" tabindex="0"></div><div class="composer-region"><button id="attach"></button><textarea aria-label="Message" id="message"></textarea></div>
    <aside class="workspace-panel" hidden><button role="tab" aria-selected="true" id="tab"></button></aside>`;
  expect(stepArea(1)).toBe(true); expect(at()).toBe('open');
  stepArea(1); expect(at()).toBe('thread');
  stepArea(1); expect(at()).toBe('message');
  document.getElementById('attach')!.focus();
  // A closed panel is not in the way.
  stepArea(1); expect(at()).toBe('open');
  stepArea(-1); expect(at()).toBe('attach');
  document.querySelector<HTMLElement>('.workspace-panel')!.hidden = false;
  stepArea(1); expect(at()).toBe('tab');
  document.querySelector('.codex-sidebar')!.classList.add('is-collapsed');
  stepArea(1); expect(at()).toBe('thread');
});

it('stays inside Settings, and leaves other dialogs alone', () => {
  document.body.innerHTML = `<div class="chat-scroll" id="thread" tabindex="0"></div><dialog open class="settings-modal"><nav class="settings-navigation"><button id="a"></button><button id="b" aria-current="page"></button></nav>
    <div class="settings-scroll"><button disabled></button><input id="field"></div></dialog>`;
  stepArea(-1); expect(at()).toBe('field');
  stepArea(1); expect(at()).toBe('b');
  stepArea(1); expect(at()).toBe('field');
  document.querySelector('dialog')!.className = 'thread-file';
  expect(stepArea(1)).toBe(false);
  expect(at()).toBe('field');
});
