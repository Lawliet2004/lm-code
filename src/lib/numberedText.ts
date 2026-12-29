/** File reads arrive as "12: text" for the model. Split the numbers from the
 * source so the transcript can show a gutter and copy the file's own text.
 * Anything that is not an unbroken run of numbered lines is left untouched. */
export function splitNumberedText(content: string): { text: string; firstLine?: number } {
  const start = /^(\d+): /.exec(content);
  if (!start) return { text: content };
  const firstLine = Number(start[1]);
  const lines = content.split('\n');
  const trailing = lines[lines.length - 1] === '' ? lines.pop() : undefined;
  const source: string[] = [];
  for (let index = 0; index < lines.length; index++) {
    const prefix = `${firstLine + index}:`;
    const line = lines[index];
    // An empty source line may lose its trailing space on the way here.
    if (line === prefix || line === `${prefix}\r`) source.push(line.slice(prefix.length));
    else if (line.startsWith(`${prefix} `)) source.push(line.slice(prefix.length + 1));
    else return { text: content };
  }
  return { text: source.join('\n') + (trailing === undefined ? '' : '\n'), firstLine };
}
