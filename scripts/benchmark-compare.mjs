// Compare the same workload across independent processes, alternating order to
// reduce warm-up and system load bias. The baseline is read from local Git.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';

const root = resolve(import.meta.dirname, '..');
const bench = join(root, 'scripts/benchmark.mjs');
const supplied = process.argv[2];
const before = supplied ? resolve(supplied) : mkdtempSync(join(tmpdir(), 'pixivplus-baseline-'));
const samples = [[], []];
try {
  if (!supplied) {
    const archive = execFileSync('git', ['archive', '--format=tar', 'v2.4.0', '--', 'manifest.json', 'background', 'content', 'lib'], {cwd:root});
    execFileSync('tar', ['-xf', '-', '-C', before], {input:archive});
  }
  for (let round = 0; round < 5; round++) {
    for (const index of round % 2 ? [1,0] : [0,1]) {
      const run = JSON.parse(execFileSync(process.execPath, [bench, index ? root : before], {encoding:'utf8'}));
      assert.equal(run.browser, samples[0][0]?.browser ?? run.browser);
      samples[index].push(run);
      console.error('Round ' + (round + 1) + '/5 completed for ' + run.version);
    }
  }
  const [old, current] = samples;
  const median = list => list.sort((a,b) => a-b)[2];
  const rows = {};
  for (const suite of ['controls','fallback']) {
    for (const metric of Object.keys(old[0][suite])) {
      const [a,b] = samples.map(runs => median(runs.map(run => run[suite][metric])));
      rows[suite+'.'+metric] = !metric.endsWith('Ms')
        ? {beforeCount:a,afterCount:b}
        : {beforeMs:+a.toFixed(6),afterMs:+b.toFixed(6),speedup:+(a/b).toFixed(2)};
    }
  }
  console.log(JSON.stringify({before:old[0].version,after:current[0].version,browser:old[0].browser,rounds:5,rows},null,2));
} finally {
  if (!supplied) rmSync(before, {recursive:true, force:true});
}
