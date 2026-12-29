// Run with node --import ./scripts/register-test-loader.mjs scripts/benchmark-sidebar.mjs
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { groupByProject } from '../src/lib/projects.ts';

function benchmark(projectCount, chatCount) {
  const projects = Array.from({ length: projectCount }, (_, i) => ({
    id: `p${i}`, name: `Project ${i}`, path: `/tmp/project${i}`,
  }));
  const chats = Array.from({ length: chatCount }, (_, i) => ({
    id: `c${i}`, title: `Thread ${i}`, updatedAt: i,
  }));
  const tasks = Object.fromEntries(chats.map((chat, i) => [chat.id, {
    projectId: projects[i % projectCount].id, pinned: false, archived: false,
  }]));
  const index = { projects, tasks };
  const samples = [];
  for (let i = 0; i < 23; i++) {
    const start = performance.now();
    const groups = groupByProject(index, chats);
    const elapsed = performance.now() - start;
    assert.equal(groups.get('p0').length, Math.ceil(chatCount / projectCount));
    assert.equal(Array.from(groups.values()).reduce((sum, rows) => sum + rows.length, 0), chatCount);
    if (i >= 3) samples.push(elapsed);
  }
  samples.sort((a, b) => a - b);
  return { projectCount, chatCount, medianMs: +((samples[9] + samples[10]) / 2).toFixed(2), p95Ms: +samples[18].toFixed(2) };
}

console.log(JSON.stringify({
  runtime: process.version,
  scope: 'Synthetic sidebar grouping only. 20 samples after 3 warmups. Excludes rendering, storage and IPC.',
  samples: [benchmark(10, 500), benchmark(100, 10000), benchmark(500, 25000)],
}, null, 2));
