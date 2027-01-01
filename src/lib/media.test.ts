import { expect, it } from 'vitest';
import { frameName, localMediaPath, markdownMediaIn, mediaFacts, mediaKindOf, mediaPathsIn, momentReference, playsDirectly, timecode } from './media';

it('writes times the way editors read them', () => {
  expect([0, 9.999, 75.5, 3661.25].map(value => timecode(value))).toEqual(['0:00.00', '0:10.00', '1:15.50', '1:01:01.25']);
  expect(timecode(75.5, false)).toBe('1:15');
  expect(timecode(Number.NaN)).toBe('0:00.00');
  expect(frameName('renders/final cut.mp4', 75.5)).toBe('final cut 1.15.50.jpg');
  expect(momentReference('a.mp4', 4)).toBe('a.mp4 at 0:04.00');
  expect(momentReference('a.mp4', 4, 9)).toBe('a.mp4 from 0:04.00 to 0:09.00');
});

it('lists what a person checks first', () => {
  expect(mediaFacts({ width: 1920, height: 1080, fps: 30000 / 1001, videoCodec: 'h264', audioCodec: 'aac' })).toEqual(['1920 × 1080', '29.97 fps', 'H.264']);
  expect(mediaFacts({ audioCodec: 'pcm_s24le', sampleRate: 48000, channels: 2 })).toEqual(['PCM', '48 kHz', 'Stereo']);
  expect(mediaFacts({})).toEqual([]);
});

it('asks for a preview copy when the web view cannot play a file', () => {
  // WebKitGTK without the H.264 package: only open formats play.
  const element = { canPlayType: (type: string) => /webm|ogg|mpeg|wav/.test(type) ? 'probably' : '' } as unknown as HTMLVideoElement;
  const file = (mimeType: string, videoCodec?: string, audioCodec?: string) => ({ kind: videoCodec ? 'video' as const : 'audio' as const, mimeType, details: { videoCodec, audioCodec } });
  expect(playsDirectly(file('video/mp4', 'h264', 'aac'), element)).toBe(false);
  expect(playsDirectly(file('video/webm', 'vp9', 'opus'), element)).toBe(true);
  expect(playsDirectly(file('video/webm', 'prores'), element)).toBe(false);
  expect(playsDirectly(file('audio/mpeg', undefined, 'mp3'), element)).toBe(true);
  const mac = { canPlayType: (type: string) => type.startsWith('video/mp4') ? 'probably' : '' } as unknown as HTMLVideoElement;
  expect(playsDirectly(file('video/quicktime', 'h264', 'aac'), mac)).toBe(true);
});

it('finds media in answers and commands, and nothing else', () => {
  const text = 'I rendered `renders/final cut.mp4` and saved stills/thumb-01.png.\nffmpeg -y -i raw/a.mov -vf scale=1080:-2 "out put/b.webm" /home/me/p/c.wav\nSee https://example.com/logo.png and notes.md, app.ts';
  expect(mediaPathsIn(text)).toEqual(expect.arrayContaining(['renders/final cut.mp4', 'stills/thumb-01.png', 'raw/a.mov', 'out put/b.webm', '/home/me/p/c.wav']));
  expect(mediaPathsIn(text).join(' ')).not.toMatch(/example\.com|notes\.md|app\.ts/);
  expect(mediaPathsIn('Take shot\\ one.png now')).toContain('shot one.png');
});

it('shows a project picture in an answer, and leaves web addresses alone', () => {
  expect(localMediaPath('renders/final%20cut.png')).toBe('renders/final cut.png');
  expect(localMediaPath('file:///home/me/p/a.webp')).toBe('/home/me/p/a.webp');
  for (const src of ['https://example.com/a.png', 'data:image/png;base64,AA', '//cdn/a.png', 'notes.md', undefined]) expect(localMediaPath(src)).toBeNull();
  expect(markdownMediaIn('![Draft](renders/a.png) text ![b](<renders/c.png> "Title")')).toEqual(['renders/a.png', 'renders/c.png']);
});

it('tells recordings from code', () => {
  expect(['a.MP4', 'b.wav', 'c.heic', 'clip.m2ts', 'mod.mts', 'x.ts', 'poster.psd'].map(path => mediaKindOf(path))).toEqual(['video', 'audio', 'image', 'video', null, null, 'image']);
});
