import { expect, it } from 'vitest';
import { composeMessage, draftFromMessage, droppedItemToAttachment, extractClipboardFiles, hasClipboardImageUri, isFileDrag, readAttachment } from './attachments';

it('includes the actual file contents as quoted reference data in the message', async () => {
  const file = new File(['name,value\nalpha,42'], 'results.csv', { type: 'text/csv' });
  const attachment = await readAttachment(file);
  const message = composeMessage('Explain this', [attachment]);
  expect(message).toContain('Explain this');
  expect(message).toContain('results.csv');
  expect(message).toContain('alpha,42');
  expect(message).toContain('reference data');
});

it('rejects unsupported, binary and oversized attachments with actionable errors', async () => {
  await expect(readAttachment(new File(['binary'], 'photo.png', { type: 'image/png' }))).rejects.toThrow(/not supported/);
  await expect(readAttachment(new File(['a\0b'], 'data.txt'))).rejects.toThrow(/UTF-8 text/);
  await expect(readAttachment(new File(['x'.repeat(256001)], 'large.txt'))).rejects.toThrow(/250 KB/);
});

it('bounds the combined request and leaves ordinary messages unchanged', () => {
  expect(composeMessage('hello', [])).toBe('hello');
  expect(() => composeMessage('x'.repeat(100000), [{ id: '1', name: 'large.txt', size: 500000, content: 'x'.repeat(500000) }])).toThrow(/500 KB/);
});

it('keeps unnamed clipboard images and binary uploads in the attachment envelope', async () => {
  const png = new Uint8Array(300000);
  png.set([137, 80, 78, 71]);
  const files = [
    new File([png], 'clipboard', { type: 'image/png' }),
    new File(['%PDF-1.7'], 'document.pdf'),
    new File([new Uint8Array([0, 0, 0, 16]), 'ftypisom'], 'clip.mp4'),
  ];
  const message = JSON.parse(composeMessage('Review', await Promise.all(files.map(readAttachment))));
  expect(message.attachments[0].imageUrl).toMatch(/^data:image\/png;base64,/);
  expect(message.attachments[1].mediaUrl).toMatch(/^data:application\/pdf;base64,/);
  expect(message.attachments[2].mediaUrl).toMatch(/^data:video\/mp4;base64,/);
});

it('assigns a default name to unnamed pasted images and extracts html/uri clipboard images', async () => {
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const unnamed = await readAttachment(new File([png], '', { type: 'image/png' }));
  expect(unnamed.name).toBe('pasted-image.png');
  expect(unnamed.imageUrl).toMatch(/^data:image\/png;base64,/);

  const b64 = btoa(String.fromCharCode(...png));
  const extracted = extractClipboardFiles({
    files: [] as unknown as FileList,
    items: [] as unknown as DataTransferItemList,
    getData: (type: string) => (type === 'text/html' ? `<img src="data:image/png;base64,${b64}">` : ''),
  } as DataTransfer);
  expect(extracted).toHaveLength(1);
  expect(extracted[0].type).toBe('image/png');

  expect(hasClipboardImageUri({
    getData: (type: string) => (type === 'text/uri-list' ? 'file:///tmp/shot.png' : ''),
  } as DataTransfer)).toBe(true);
  expect(hasClipboardImageUri({
    getData: (type: string) => (type === 'text/uri-list' ? 'file:///tmp/notes.txt' : ''),
  } as DataTransfer)).toBe(false);
});

it('detects file drags and converts native dropped items into attachments', () => {
  expect(isFileDrag({ types: ['Files'], files: [] as unknown as FileList, items: [] as unknown as DataTransferItemList } as unknown as DataTransfer)).toBe(true);
  expect(isFileDrag({ types: ['text/plain'], files: [] as unknown as FileList, items: [] as unknown as DataTransferItemList } as unknown as DataTransfer)).toBe(false);

  expect(droppedItemToAttachment({ kind: 'directory', path: '/tmp/app', name: 'app' })).toBeNull();
  expect(droppedItemToAttachment({ kind: 'error', path: '/tmp/bad', name: 'bad', message: 'nope' })).toBeNull();

  const image = droppedItemToAttachment({
    kind: 'image',
    path: '/tmp/shot.png',
    name: 'shot.png',
    size: 12,
    mimeType: 'image/png',
    imageUrl: 'data:image/png;base64,AAAA',
  });
  expect(image?.imageUrl).toBe('data:image/png;base64,AAAA');

  const pdf = droppedItemToAttachment({
    kind: 'media',
    path: '/tmp/doc.pdf',
    name: 'doc.pdf',
    size: 20,
    mimeType: 'application/pdf',
    mediaUrl: 'data:application/pdf;base64,JVBERi0x',
  });
  expect(pdf?.mediaUrl).toBe('data:application/pdf;base64,JVBERi0x');

  const text = droppedItemToAttachment({
    kind: 'text',
    path: '/tmp/notes.md',
    name: 'notes.md',
    size: 5,
    content: 'hello',
  });
  expect(text?.content).toBe('hello');
});

it('turns a sent message back into its text and every kind of attachment', () => {
  const file = (name: string, rest: object = {}) => ({ id: name, name, size: 0, content: '', ...rest });
  const media = [
    file('shot.png', { imageUrl: 'data:image/png;base64,AAAA' }), file('spec.pdf', { mediaUrl: 'data:application/pdf;base64,JVBERg==' }),
    file('notes.txt', { content: 'héllo' }),
  ];
  const draft = draftFromMessage(composeMessage('Compare these', media));
  expect(draft.text).toBe('Compare these');
  expect(draft.attachments).toMatchObject([
    { name: 'shot.png', size: 3, imageUrl: 'data:image/png;base64,AAAA' }, { name: 'spec.pdf', size: 4, mediaUrl: 'data:application/pdf;base64,JVBERg==' },
    { name: 'notes.txt', size: 6, content: 'héllo' },
  ]);
  expect(new Set(draft.attachments.map(item => item.id)).size).toBe(3);
  expect(composeMessage(draft.text, draft.attachments)).toBe(composeMessage('Compare these', media));

  // Text files travel inside the message. The quoted boundary must not confuse it.
  const inner = composeMessage('Inner', [file('a.txt', { content: 'one' })]);
  const nested = draftFromMessage(composeMessage(inner, [file('b.txt', { content: 'two' })]));
  expect(nested.text).toBe(inner);
  expect(nested.attachments.map(item => item.content)).toEqual(['two']);
  expect(draftFromMessage(composeMessage('', media)).text).toBe('');
  expect(draftFromMessage('Plain {text}')).toEqual({ text: 'Plain {text}', attachments: [] });
});
