/** Git quotes names containing control characters and non-ASCII bytes with C escapes. */
export function diffPath(header: string): string | undefined {
  let path = header.slice(4).split('\t', 1)[0];
  if (path.startsWith('"') && path.endsWith('"')) {
    try {
      // Unescape octets before decoding the UTF-8 path, keeping literal backslashes intact.
      const bytes = path.slice(1, -1).replace(/\\([0-7]{3}|.)/g, (_, value: string) => {
        if (value.length === 3) return String.fromCharCode(parseInt(value, 8));
        if (value === 't') return '\t';
        if (value === 'n') return '\n';
        if (value === 'r') return '\r';
        return value;
      });
      path = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bytes, c => c.charCodeAt(0)));
    } catch { return; }
  }
  if (path.startsWith('a/') || path.startsWith('b/')) return path.slice(2);
}
