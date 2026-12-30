/** Past this a value is data, not something to read. The raw record has all of it. */
const MAX_VALUE = 20_000;

/** Named values as they were sent, one per row. */
export function Parameters({ args }: { args: Record<string, unknown> }) {
  return <dl className="param-list">
    {Object.entries(args).map(([key, value]) => {
      const text = value !== null && typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value);
      return <div key={key} className="param-row">
        <dt className="param-key">{key}</dt>
        <dd className="param-value">{text.length > MAX_VALUE ? `${text.slice(0, MAX_VALUE)}… ${(text.length - MAX_VALUE).toLocaleString()} more characters` : text}</dd>
      </div>;
    })}
  </dl>;
}
