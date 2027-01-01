export function nextSketchFilename(existingNames: readonly string[]): string {
  const taken = new Set(existingNames.map((n) => n.trim().toLowerCase()));
  if (!taken.has('sketch.png')) return 'sketch.png';
  let index = 2;
  while (taken.has(`sketch-${index}.png`)) {
    index += 1;
  }
  return `sketch-${index}.png`;
}
