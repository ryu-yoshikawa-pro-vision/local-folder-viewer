import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  selectSecurityVersion,
  buildVersionChanges,
  checkForUpdate,
  mergeVerifiedUpdate,
} from '../scripts/node-security-update.mjs';

const current = '26.14.0';
const target = '26.15.2';
const repo = 'owner/repo';
const owner = 'owner';
const branch = 'automation/node-security/' + target;
const release = (version, security = true, lts = 'LTS') => ({ version: 'v' + version, security, lts });
const releases = [
  release('27.1.0'),
  release('26.16.0', false),
  release('26.15.3', true, false),
  release('26.15.2'),
  release('26.9.9'),
  release(current, false),
  release('26.15.1'),
  release('26.99.0-rc.1'),
];
const baseFiles = {
  '.node-version': current + '\n',
  'package.json':
    JSON.stringify({ engines: { node: '^' + current }, dependencies: { a: '1.0.0' } }, null, 2) + '\n',
  'package-lock.json':
    JSON.stringify(
      {
        packages: {
          '': { engines: { node: '^' + current } },
          'node_modules/a': { engines: { node: '^' + current } },
        },
      },
      null,
      2,
    ) + '\n',
};
const nextFiles = buildVersionChanges(baseFiles, target);

test('select highest newer stable LTS security release within Node.js 26', () => {
  assert.equal(selectSecurityVersion(current, releases), target);
  assert.equal(selectSecurityVersion('26.16.0', releases), null);
  assert.throws(() => selectSecurityVersion(current, []), /missing/);
  assert.throws(
    () => selectSecurityVersion(current, [...releases, { version: 'v26.16.1', lts: 'LTS' }]),
    /metadata/,
  );
  assert.throws(() => selectSecurityVersion('24.1.0', releases), /Invalid/);
});

test('update only root Node.js engines and pin; refuse inconsistent versions or downgrade', () => {
  assert.equal(nextFiles['.node-version'], target + '\n');
  assert.equal(JSON.parse(nextFiles['package.json']).engines.node, '^' + target);
  const packages = JSON.parse(nextFiles['package-lock.json']).packages;
  assert.equal(packages[''].engines.node, '^' + target);
  assert.equal(packages['node_modules/a'].engines.node, '^' + current);
  assert.throws(() => buildVersionChanges(baseFiles, current));
  assert.throws(() => buildVersionChanges({ ...baseFiles, 'package.json': '{}' }, target), /inconsistent/);
});

function fixture(mode = 'success') {
  const writes = [];
  const pr = {
    number: 7,
    state: 'open',
    draft: mode === 'draft',
    user: { login: mode === 'other_author' ? 'other' : owner },
    base: { ref: 'main' },
    head: { ref: branch, repo: { full_name: repo }, sha: mode === 'changed_head' ? 'changed' : 'head' },
  };
  const api = (path, method = 'GET', body) => {
    if (method !== 'GET') {
      writes.push({ path, body });
      if (path === 'git/trees') return { sha: 'tree' };
      if (path === 'git/commits') return { sha: 'head' };
      if (path.endsWith('/merge')) return { merged: mode !== 'rejected' };
      return { number: 7 };
    }
    if (path === 'user') return { login: mode === 'wrong_token' ? 'other' : owner };
    if (path === 'git/ref/heads/main') return { object: { sha: 'base' } };
    if (path.startsWith('contents/')) {
      const [file, ref] = path.slice(9).split('?ref=');
      let content = (ref === 'head' ? nextFiles : baseFiles)[file];
      if (ref === 'head' && mode === 'unexpected_content') content += ' ';
      return { type: 'file', encoding: 'base64', content: Buffer.from(content).toString('base64') };
    }
    if (path.startsWith('pulls?')) {
      if (['new', 'wrong_token', 'orphan'].includes(mode)) return [];
      return [pr];
    }
    if (path.startsWith('git/matching-refs/'))
      return mode === 'orphan' ? [{ ref: 'refs/heads/' + branch, object: { sha: 'head' } }] : [];
    if (path === 'git/commits/base') return { tree: { sha: 'base-tree' } };
    if (path.startsWith('compare/')) {
      return {
        merge_base_commit: { sha: mode === 'stale' ? 'ancestor' : 'base' },
        files: Object.keys(baseFiles)
          .concat(mode === 'extra_file' ? ['src/app.js'] : [])
          .map((filename) => ({ filename, status: 'modified' })),
      };
    }
    if (path === 'actions/workflows/ci.yml') return { id: 8 };
    if (path.includes('/jobs?'))
      return {
        total_count: 1,
        jobs: [{ name: 'verify', conclusion: mode === 'failed_ci' ? 'failure' : 'success' }],
      };
    throw new Error('Unexpected API call: ' + path);
  };
  return { api, writeApi: api, releases, repo, owner, writes };
}

test('create only the expected version commit and PR; dry run does not write', () => {
  const ctx = fixture('new');
  assert.match(checkForUpdate({ ...ctx, dryRun: true }), /Dry run/);
  assert.deepEqual(ctx.writes, []);
  assert.match(checkForUpdate(ctx), /Created/);
  assert.deepEqual(
    ctx.writes.map((entry) => entry.path),
    ['git/trees', 'git/commits', 'git/refs', 'pulls'],
  );
  assert.equal(ctx.writes[0].body.tree.length, 3);
  assert.equal(ctx.writes[3].body.base, 'main');
});

test('no updates, missing token, owner mismatch, existing and orphan PR recovery', () => {
  const ctx = fixture('new');
  assert.match(checkForUpdate({ ...ctx, releases: [release(current, false)], writeApi: null }), /No newer/);
  assert.throws(() => checkForUpdate({ ...ctx, writeApi: null }), /Configure/);
  assert.throws(() => checkForUpdate(fixture('wrong_token')), /owner/);
  const existing = fixture();
  assert.match(checkForUpdate(existing), /already open/);
  assert.deepEqual(existing.writes, []);
  const orphan = fixture('orphan');
  assert.match(checkForUpdate(orphan), /Created/);
  assert.deepEqual(
    orphan.writes.map((entry) => entry.path),
    ['pulls'],
  );
  const stale = fixture('stale');
  assert.match(checkForUpdate(stale), /stale PR/);
  assert.deepEqual(stale.writes, [{ path: 'pulls/7/update-branch', body: { expected_head_sha: 'head' } }]);
});

const run = {
  event: 'pull_request',
  conclusion: 'success',
  head_repository: { full_name: repo },
  head_branch: branch,
  head_sha: 'head',
  workflow_id: 8,
  id: 10,
  run_attempt: 1,
};
for (const mode of [
  'success',
  'stale',
  'changed_head',
  'other_author',
  'draft',
  'failed_ci',
  'extra_file',
  'unexpected_content',
  'rejected',
]) {
  test('auto merge: ' + mode, async () => {
    const ctx = fixture(mode);
    let dispatched = 0;
    const call = () =>
      mergeVerifiedUpdate({
        ...ctx,
        run,
        dispatch: () => {
          dispatched++;
        },
      });
    if (['failed_ci', 'extra_file', 'unexpected_content', 'rejected'].includes(mode))
      await assert.rejects(call);
    else await call();
    assert.equal(ctx.writes.length, ['success', 'rejected'].includes(mode) ? 1 : 0);
    assert.equal(dispatched, mode === 'success' ? 1 : 0);
    if (mode === 'success') assert.deepEqual(ctx.writes[0].body, { sha: 'head', merge_method: 'squash' });
  });
}

test('reject unrelated CI, obsolete releases and retry main dispatch without another merge', async () => {
  const ctx = fixture();
  let attempts = 0;
  await assert.rejects(() => mergeVerifiedUpdate({ ...ctx, run: { ...run, workflow_id: 9 } }), /Unexpected/);
  assert.match(
    await mergeVerifiedUpdate({ ...ctx, run, releases: [...releases, release('26.16.1')] }),
    /no longer/,
  );
  assert.deepEqual(ctx.writes, []);
  await mergeVerifiedUpdate({
    ...ctx,
    run,
    dispatch: () => {
      if (++attempts < 3) throw Error('temporary');
    },
  });
  assert.equal(attempts, 3);
  assert.equal(ctx.writes.length, 1);
});

test('permanent dispatch failure reports failure without repeating merge', async () => {
  const ctx = fixture();
  let attempts = 0;
  await assert.rejects(
    () =>
      mergeVerifiedUpdate({
        ...ctx,
        run,
        dispatch: () => {
          attempts++;
          throw Error('unavailable');
        },
      }),
    /Merge succeeded but main CI dispatch failed/,
  );
  assert.equal(attempts, 3);
  assert.equal(ctx.writes.length, 1);
});
