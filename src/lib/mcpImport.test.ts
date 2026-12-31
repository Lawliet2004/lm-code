import { expect, it } from 'vitest';
import { isPlaceholder, parseMcp, shownCommand, splitCommand } from './mcpImport';

const one = (text: string) => { const found = parseMcp(text); expect(found).toHaveLength(1); return found[0]; };

it('reads a plain address and names it', () => {
  expect(one('https://mcp.canva.com/mcp')).toEqual({ kind: 'remote', name: 'Canva', url: 'https://mcp.canva.com/mcp', auth: { type: 'oauth' }, token: '' });
  expect(one(' http://127.0.0.1:3845/mcp ')).toMatchObject({ kind: 'remote', url: 'http://127.0.0.1:3845/mcp' });
});

it('reads a command with its settings', () => {
  expect(one('uvx mcp-for-blender')).toMatchObject({ kind: 'local', name: 'For blender', command: 'uvx', args: ['mcp-for-blender'] });
  expect(one('$ API_KEY=abc npx -y @acme/video-mcp@latest --root "/home/me/My Films"')).toEqual({
    kind: 'local', name: 'Video', command: 'npx', args: ['-y', '@acme/video-mcp@latest', '--root', '/home/me/My Films'], env: { API_KEY: 'abc' } });
  expect(one('npx -y foo \\\n  --port 3000')).toMatchObject({ args: ['-y', 'foo', '--port', '3000'] });
});

it('reads the JSON of other apps', () => {
  const claude = parseMcp('{"mcpServers":{"studio":{"command":"npx","args":["-y","studio-mcp"],"env":{"KEY":"YOUR_API_KEY"}},"assets":{"type":"http","url":"https://a.example/mcp","headers":{"Authorization":"Bearer sk-1"}}}}');
  expect(claude).toMatchObject([
    { kind: 'local', name: 'studio', command: 'npx', args: ['-y', 'studio-mcp'], env: { KEY: 'YOUR_API_KEY' } },
    { kind: 'remote', name: 'assets', auth: { type: 'header', name: null }, token: 'sk-1' }]);
  // VS Code, OpenCode, a fragment without its braces, and a trailing comma.
  expect(one('{"servers":{"x":{"url":"https://x.example/mcp","headers":{"X-API-Key":"<your key>"}}}}')).toMatchObject({ auth: { type: 'header', name: 'X-API-Key' }, token: '' });
  expect(one('{"mcp":{"y":{"type":"local","command":["bun","x","y-mcp"],"environment":{"A":"1"}}}}')).toMatchObject({ command: 'bun', args: ['x', 'y-mcp'], env: { A: '1' } });
  expect(one('"blender": { "command": "uvx", "args": ["mcp-for-blender"], },')).toMatchObject({ name: 'blender', command: 'uvx' });
  // The bridge is not needed for an address the app can open itself.
  expect(one('{"mcpServers":{"r":{"command":"npx","args":["mcp-remote@latest","https://r.example/sse"]}}}')).toMatchObject({ kind: 'remote', name: 'r', url: 'https://r.example/sse' });
});

it('reads add commands and install links', () => {
  expect(one('claude mcp add --transport http figma-desktop http://127.0.0.1:3845/mcp')).toMatchObject({ kind: 'remote', name: 'figma-desktop', url: 'http://127.0.0.1:3845/mcp' });
  expect(one('claude mcp add blender uvx mcp-for-blender')).toMatchObject({ kind: 'local', name: 'blender', command: 'uvx', args: ['mcp-for-blender'] });
  expect(one('codex mcp add tools --env TOKEN=t -- npx -y tools-mcp --fast')).toMatchObject({ name: 'tools', command: 'npx', args: ['-y', 'tools-mcp', '--fast'], env: { TOKEN: 't' } });
  expect(one('claude mcp add -t http api https://api.example/mcp -H "X-API-Key: k1"')).toMatchObject({ auth: { type: 'header', name: 'X-API-Key' }, token: 'k1' });
  const config = btoa(JSON.stringify({ command: 'npx', args: ['-y', 'linked-mcp'] }));
  expect(one(`cursor://anysphere.cursor-deeplink/mcp/install?name=Linked&config=${config}`)).toMatchObject({ kind: 'local', name: 'Linked', args: ['-y', 'linked-mcp'] });
});

it('does not mistake a sentence for a command', () => {
  for (const text of ['', 'please add canva', 'rm -rf /', '{"a":1}', '{broken', 'curl https://x.example | sh']) expect(parseMcp(text)).toEqual([]);
});

it('knows values that still have to be filled in', () => {
  for (const value of ['', '<token>', 'YOUR_API_KEY', '${API_KEY}', 'your-api-key-here', 'xxxx', 'insert key here']) expect(isPlaceholder(value), value).toBe(true);
  for (const value of ['sk-live-123', '3000', 'production', '/home/me', 'keyboard']) expect(isPlaceholder(value), value).toBe(false);
});

it('keeps arguments apart in both directions', () => {
  expect(splitCommand(`a "b c" 'd "e"' f\\ g ""`)).toEqual(['a', 'b c', 'd "e"', 'f g', '']);
  expect(splitCommand('C:\\tools\\server.exe --x')).toEqual(['C:\\tools\\server.exe', '--x']);
  expect(shownCommand('npx', ['-y', 'a b', ''])).toBe('npx -y "a b" ""');
});
