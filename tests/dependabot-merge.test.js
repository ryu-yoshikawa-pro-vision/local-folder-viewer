import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, delimiter } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';

const workflow = parse(
  readFileSync(new URL('../.github/workflows/dependabot-merge.yml', import.meta.url), 'utf8'),
);
const script = workflow.jobs.merge.steps[0].run;
const available =
  process.platform !== 'win32' && ['bash', 'jq'].every((cmd) => spawnSync(cmd, ['--version']).status === 0);
if (process.env.CI) assert.ok(available, 'CI requires bash and jq for Dependabot regression tests');

const fakeGh =
  "#!/usr/bin/env node\nconst fs = require('node:fs');\nconst args = process.argv.slice(2), mode = process.env.CASE, log = process.env.LOG;\nfs.appendFileSync(log, JSON.stringify(args) + '\\n');\nconst path = args.join(' ');\nconst out = (value) => console.log(JSON.stringify(value));\nif (args[0] === 'workflow') {\n  if (mode === 'dispatch_failure') process.exit(1);\n  if (mode === 'dispatch_retry' && fs.readFileSync(log, 'utf8').split('\\n').filter((line) => line.startsWith('[\"workflow\"')).length === 1) process.exit(1);\n} else if (path.includes('/actions/workflows/')) out(mode === 'wrong_workflow' ? 9 : 8);\nelse if (path.includes('/jobs')) out([{jobs:[{name:'verify',conclusion:mode === 'ci_failure' ? 'failure' : mode === 'ci_skipped' ? 'skipped' : 'success'}]}]);\nelse if (path.includes('/commits')) out([[{author:{login:mode === 'unsigned' ? 'human' : 'dependabot[bot]'},commit:{verification:{verified:mode !== 'unsigned'}}}]]);\nelse if (path.includes('/merge')) {\n  if (!args.includes('sha=abc123') || !args.includes('merge_method=squash') || mode === 'merge_rejected') process.exit(1);\n  out({merged:mode !== 'not_merged'});\n} else {\n  const pr = {number:7,user:{login:mode === 'human' ? 'human' : 'dependabot[bot]'},draft:mode === 'draft',head:{sha:mode === 'stale' ? 'changed' : 'abc123',repo:{full_name:mode === 'fork' ? 'fork/repo' : 'owner/repo'}},base:{ref:mode === 'other_base' ? 'dev' : 'main'},labels:mode === 'no_label' ? [] : [{name:'security-update'}]};\n  out([mode === 'ambiguous' ? [pr,pr] : [pr]]);\n}\n";
const cases = [
  ['success', true, 1, 1],
  ['ci_failure', false, 0, 0],
  ['ci_skipped', false, 0, 0],
  ['wrong_workflow', false, 0, 0],
  ['human', true, 0, 0],
  ['draft', true, 0, 0],
  ['stale', true, 0, 0],
  ['fork', true, 0, 0],
  ['other_base', true, 0, 0],
  ['no_label', true, 0, 0],
  ['ambiguous', true, 0, 0],
  ['unsigned', false, 0, 0],
  ['merge_rejected', false, 1, 0],
  ['not_merged', false, 1, 0],
  ['dispatch_retry', true, 1, 2],
  ['dispatch_failure', false, 1, 3],
];
for (const [mode, success, merges, dispatches] of cases) {
  test(`Dependabot merge: ${mode}`, { skip: !available }, () => {
    assert.ok(script);
    const dir = mkdtempSync(join(tmpdir(), 'lfv-merge-'));
    try {
      writeFileSync(join(dir, 'gh'), fakeGh, { mode: 0o755 });
      writeFileSync(join(dir, 'sleep'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      const log = join(dir, 'calls.jsonl');
      writeFileSync(log, '');
      const result = spawnSync('bash', ['-c', script], {
        encoding: 'utf8',
        timeout: 10000,
        env: {
          ...process.env,
          PATH: dir + delimiter + process.env.PATH,
          CASE: mode,
          LOG: log,
          GITHUB_REPOSITORY: 'owner/repo',
          GITHUB_REPOSITORY_OWNER: 'owner',
          HEAD_SHA: 'abc123',
          HEAD_BRANCH: 'dependabot/npm/foo',
          RUN_ID: '12',
          RUN_ATTEMPT: '1',
          WORKFLOW_ID: '8',
        },
      });
      assert.equal(result.status === 0, success, result.stderr);
      const calls = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
      assert.equal(calls.filter((args) => args.some((arg) => arg.endsWith('/merge'))).length, merges);
      assert.equal(calls.filter((args) => args[0] === 'workflow').length, dispatches);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
