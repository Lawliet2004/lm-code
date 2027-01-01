import { approvalPreview, type ProposedChange } from '../lib/approvalPreview';
import type { ToolApproval } from '../lib/types';
import { h, type Child } from './dom';
import { block, markdown } from './markdown';

export interface Answer { allow?: boolean; choice?: string | null }
interface Options { root?: string; fromAgent: boolean; may: boolean; onAnswer: (answer: Answer) => void }

const card = (title: string, ...rest: Child[]) => h('section', { class: 'card ask' }, h('h2', null, title), rest);
const text = (value: unknown) => (typeof value === 'string' ? value : '');
const button = (label: string, main: boolean, onclick: () => void) => h('button', { type: 'button', class: main ? 'button main' : 'button', onclick }, label);

function change(one: ProposedChange, named: boolean): Child {
  const rows = one.diffs.flatMap(diff => diff.split('\n')).filter(row => !/^(?:diff |index |--- |\+\+\+ |\\)/.test(row));
  return [named && h('p', { class: 'path' }, one.destination ? `${one.path} → ${one.destination}` : one.path), one.place && h('p', null, one.place),
    rows.length > 0 && h('pre', { class: 'diff', tabindex: 0 }, rows.map(row => h('span', { class: row[0] === '+' ? 'more' : row[0] === '-' ? 'less' : row.startsWith('@@') ? 'place' : undefined }, row || ' '))),
    one.content !== undefined && block(one.content)];
}
/** Whatever has no better form, by its name. */
function values(rest: Record<string, unknown>): Child {
  const list = Object.entries(rest);
  return list.length > 0 && h('dl', null, list.map(([key, value]) => [h('dt', null, key.replace(/_/g, ' ')), h('dd', null, typeof value === 'string' ? value : JSON.stringify(value, null, 2))]));
}

/** What an agent asks, with the same words and parts as in the window. */
export function request(one: ToolApproval, { root, fromAgent, may, onAnswer }: Options): HTMLElement {
  if ((one as { guest?: boolean }).guest) return card('It waits for an answer', h('p', null, 'The person who shared this thread was asked.'));
  const kind = one.kind ?? 'tool', args = one.arguments ?? {};
  if (kind === 'mcp_input' || one.installCommand) return card('It needs you on the computer', h('p', null, one.installCommand ? 'Installing a package asks for your password there.' : 'This question has a form that only the computer shows.'));
  if (!may) return card('It needs an answer', h('p', null, 'This device may not answer. Do it on the computer, or give this device more access there.'));
  if (kind === 'ask_user' || kind === 'plan_approval') {
    const plan = kind === 'plan_approval';
    const own = h('input', { type: 'text', 'aria-label': plan ? 'What should change' : 'Your answer', placeholder: plan ? 'What should change?' : 'Another answer', maxlength: 4000 });
    const options = plan || !Array.isArray(args.options) ? [] : args.options.filter((option): option is string => typeof option === 'string');
    const say = (event: Event) => { event.preventDefault(); const choice = own.value.trim(); if (choice) onAnswer({ choice }); };
    return card(plan ? 'Carry out this plan?' : text(args.question) || 'A question for you', plan && text(args.summary) && h('p', null, text(args.summary)),
      plan && h('div', { class: 'plan' }, markdown(text(args.plan))), options.map(option => button(option, false, () => onAnswer({ choice: option }))),
      h('form', { onsubmit: say }, own, h('button', { class: 'button' }, plan ? 'Ask for changes' : 'Answer')),
      h('div', { class: 'pair' }, button(plan ? 'Decline' : 'Skip', false, () => onAnswer({ choice: null })), plan && button('Approve', true, () => onAnswer({ choice: 'approved' }))));
  }
  const preview = approvalPreview(one, { root, fromAgent });
  return card(preview.title, one.purpose && h('p', null, one.purpose), preview.tool && h('p', null, h('strong', null, preview.tool)), h('p', null, preview.note),
    preview.cwd && h('p', null, 'In ', h('code', null, preview.cwd)), preview.plan && h('div', { class: 'plan' }, markdown(preview.plan)),
    preview.changes.map(entry => change(entry, preview.changes.length > 1)), preview.command !== undefined && block(preview.command),
    preview.description && h('p', null, preview.description), preview.source && [preview.source.file && h('p', null, `Script: ${preview.source.file}`), block(preview.source.code)],
    values(preview.rest),
    h('details', null, h('summary', null, 'Full request'), block(JSON.stringify(args, null, 2))),
    h('div', { class: 'pair' }, button('Deny', false, () => onAnswer({ allow: false })), button('Allow once', true, () => onAnswer({ allow: true }))));
}
