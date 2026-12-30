import { describe, expect, it } from 'vitest';
import { commandLooks, displayCommand } from './shellCommand';

describe('displayCommand', () => {
  it('shows the command a login shell was asked to run', () => {
    expect(displayCommand(`/bin/bash -lc "sed -n '1,220p' src/lib/search.ts"`)).toBe("sed -n '1,220p' src/lib/search.ts");
    expect(displayCommand(`bash -lc 'npm test -- --run'`)).toBe('npm test -- --run');
    expect(displayCommand('/usr/bin/zsh -lc ls')).toBe('ls');
    expect(displayCommand(`/bin/bash -lc "rg -n \\"a\\\\b\\" src"`)).toBe('rg -n "a\\b" src');
    expect(displayCommand(`'it'"'"'s'`)).toBe(`'it'"'"'s'`);
    expect(displayCommand(`bash -lc 'echo it'"'"'s'`)).toBe("echo it's");
    expect(displayCommand('"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -NoProfile -Command "Get-ChildItem src"')).toBe('Get-ChildItem src');
  });
  it('leaves anything it cannot read exactly as it was', () => {
    for (const command of ['npm test', 'bash script.sh', 'bash -lc npm test', `bash -lc "unterminated`, 'sh']) {
      expect(displayCommand(command)).toBe(command);
    }
  });
  it('drops a change to the project folder but keeps any other', () => {
    expect(displayCommand('cd /home/me/app && npm test', '/home/me/app/')).toBe('npm test');
    expect(displayCommand('cd "/home/me/my app" && npm test', '/home/me/my app')).toBe('npm test');
    expect(displayCommand('cd /home/me/other && npm test', '/home/me/app')).toBe('cd /home/me/other && npm test');
    expect(displayCommand('cd /home/me/app && npm test')).toBe('cd /home/me/app && npm test');
  });
});

describe('commandLooks', () => {
  it('recognizes commands that only look', () => {
    expect(commandLooks("sed -n '1,220p' src/a.ts")).toEqual([{ kind: 'read', target: 'src/a.ts' }]);
    expect(commandLooks('cat a.ts b.ts | head -n 20')).toEqual([{ kind: 'read', target: 'a.ts' }, { kind: 'read', target: 'b.ts' }]);
    expect(commandLooks("rg -n -g '*.ts' 'NoteList' src 2>/dev/null")).toEqual([{ kind: 'search', target: 'NoteList' }]);
    expect(commandLooks('grep -rn --include=*.rs "fn main" src | wc -l')).toEqual([{ kind: 'search', target: 'fn main' }]);
    expect(commandLooks('ls -la')).toEqual([{ kind: 'folder', target: '.' }]);
    expect(commandLooks("find src -name '*.tsx' && echo done")).toEqual([{ kind: 'search', target: '*.tsx' }]);
    expect(commandLooks('git status --short; git diff --stat')).toEqual([{ kind: 'git', target: 'status' }, { kind: 'git', target: 'diff' }]);
  });
  it('never calls a command that could change something a look', () => {
    for (const command of ['cat a > b', 'sed -i s/a/b/ a.ts', "sed -n 'w out.txt' a.ts", 'find . -name x -delete', 'find . -exec rm {} +', 'rg x | xargs rm',
      'cat a && rm b', 'cat $(ls)', 'cat `ls`', 'git checkout main', 'git diff --output=x', 'fd x -x rm', 'npm test', 'ls & rm a', 'cat <<EOF', 'echo hi', '']) {
      expect(commandLooks(command), command).toBeUndefined();
    }
  });
});
