import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Select, type SelectOption } from './Select';

interface OptionProps { value?: string; disabled?: boolean; children?: ReactNode }
const textOf = (node: ReactNode): string => (Array.isArray(node) ? node.map(textOf).join('') : typeof node === 'string' || typeof node === 'number' ? String(node) : isValidElement<{ children?: ReactNode }>(node) ? textOf(node.props.children) : '');

function read(children: ReactNode, group?: string): SelectOption[] {
  return Children.toArray(children).flatMap((child): SelectOption[] => {
    if (!isValidElement(child)) return [];
    if (child.type === 'option') {
      const { value, disabled, children: label } = (child as ReactElement<OptionProps>).props;
      return [{ value: value ?? textOf(label), label: textOf(label), disabled, group }];
    }
    if (child.type === 'optgroup') { const { label, children: inside } = (child as ReactElement<{ label?: string; children?: ReactNode }>).props; return read(inside, label); }
    return read((child as ReactElement<{ children?: ReactNode }>).props.children, group);
  });
}

/** A list written with `<option>`, drawn like every other list of the app. */
export function OptionSelect({ id, label, value, onChange, disabled, className, align, describedBy, children }: {
  id?: string; label: string; value: string; onChange: (value: string) => void; disabled?: boolean; className?: string; align?: 'start' | 'end'; describedBy?: string; children: ReactNode;
}) {
  const options = read(children);
  return <Select id={id} label={label} value={value} options={options} onChange={onChange} disabled={disabled} className={className} align={align} describedBy={describedBy} searchable={options.length > 12} />;
}
