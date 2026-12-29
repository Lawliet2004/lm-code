#!/usr/bin/env python3
"""Sample Linux LM Code and its WebKit helpers without reading chat data."""
import argparse
import pathlib
import time

PROC = pathlib.Path('/proc')


def memory(pid):
    # PSS apportions shared mappings. Adding RSS across WebKit processes
    # would count the same shared pages more than once.
    fields = {}
    for line in (PROC / str(pid) / 'smaps_rollup').read_text().splitlines():
        key, _, value = line.partition(':')
        if key in ('Rss', 'Pss', 'Pss_Anon', 'SwapPss'):
            fields[key] = int(value.split()[0])
    return fields


def webkit_children(root):
    children = set()
    for path in (root / 'task').glob('*/children'):
        try:
            children.update(path.read_text().split())
        except FileNotFoundError:
            continue
    for pid in children:
        try:
            if (PROC / pid / 'comm').read_text().strip().startswith('WebKit'):
                yield pid
        except FileNotFoundError:
            continue


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('pid', type=int)
    parser.add_argument('--samples', type=int, default=5)
    parser.add_argument('--interval', type=float, default=2)
    parser.add_argument('--processes', action='store_true',
                        help='Break down resident, anonymous and swapped pages by process')
    args = parser.parse_args()
    root = PROC / str(args.pid)
    if args.samples < 1 or args.interval < 0:
        parser.error('Use a positive sample count and nonnegative interval.')
    if not root.exists() or (root / 'exe').resolve().name != 'lm-code':
        parser.error('Expected the PID of a running lm-code process on Linux.')
    start = time.monotonic()
    if args.processes:
        print('sample,seconds,pid,name,rss_kib,pss_kib,anon_pss_kib,swap_pss_kib')
    else:
        print('sample,backend_rss_kib,backend_pss_kib,webkit_children,webkit_pss_kib,total_pss_kib')
    for n in range(args.samples):
        if n:
            time.sleep(args.interval)
        if (root / 'exe').resolve().name != 'lm-code':
            raise SystemExit('LM Code exited during sampling.')
        elapsed = round(time.monotonic() - start, 2)
        backend = memory(args.pid)
        rows = [(args.pid, 'lm-code', backend)]
        for child in sorted(webkit_children(root)):
            try:
                name = (PROC / child / 'comm').read_text().strip()
                rows.append((child, name, memory(child)))
            except (FileNotFoundError, ProcessLookupError):
                continue
        if args.processes:
            for pid, name, fields in rows:
                # Older kernels omit anonymous or swap PSS. Leave missing data blank.
                print(n + 1, elapsed, pid, name, fields['Rss'], fields['Pss'],
                      fields.get('Pss_Anon', ''), fields.get('SwapPss', ''), sep=',', flush=True)
        else:
            webkit = sum(fields['Pss'] for _, _, fields in rows[1:])
            print(n + 1, backend['Rss'], backend['Pss'], len(rows) - 1, webkit,
                  backend['Pss'] + webkit, sep=',', flush=True)


if __name__ == '__main__':
    main()
