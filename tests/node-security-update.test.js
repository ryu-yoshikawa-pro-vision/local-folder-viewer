import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  selectSecurityVersion,
  buildVersionChanges,
  checkForUpdate,
  mergeVerifiedUpdate,
  recoverUpdates,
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
    updated_at: '2020-01-01T00:00:00Z',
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
    if (path === 'user') {
      if (mode === 'expired_token') throw new Error('401');
      return { login: mode === 'wrong_token' ? 'other' : owner };
    }
    if (path === '') return { full_name: repo, permissions: { push: mode !== 'no_access' } };
    if (path === 'pulls?state=open&per_page=1') return [];
    if (path === 'pulls?state=open&base=main&per_page=100') {
      if (mode === 'obsolete' || mode === 'obsolete_noted')
        return [{ ...pr, number: 6, head: { ...pr.head, ref: 'automation/node-security/26.15.1' } }];
      return [];
    }
    if (path.startsWith('issues/6/comments?')) {
      return mode === 'obsolete_noted'
        ? [{ user: { login: owner }, body: '<!-- node-security-superseded:26.15.2 -->' }]
        : [];
    }
    if (path === 'git/ref/heads/main') return { object: { sha: 'base' } };
    if (path.startsWith('contents/')) {
      const [file, ref] = path.slice(9).split('?ref=');
      let content = (ref === 'head' ? nextFiles : baseFiles)[file];
      if (ref === 'head' && mode === 'unexpected_content') content += ' ';
      return { type: 'file', encoding: 'base64', content: Buffer.from(content).toString('base64') };
    }
    if (path.startsWith('pulls?')) {
      if (path.includes(encodeURIComponent(owner + ':automation/node-security/' + current))) {
        return ['main_missing', 'main_failed', 'main_pending', 'main_success'].includes(mode)
          ? [{ ...pr, merged_at: '2026-12-01', merge_commit_sha: 'base', state: 'closed' }]
          : [];
      }
      if (['new', 'wrong_token', 'orphan', 'stale_orphan'].includes(mode)) return [];
      return [pr];
    }
    if (path.startsWith('git/matching-refs/'))
      return ['orphan', 'stale_orphan'].includes(mode)
        ? [{ ref: 'refs/heads/' + branch, object: { sha: 'head' } }]
        : [];
    if (path.startsWith('git/commits/')) return { tree: { sha: path.slice(12) + '-tree' } };
    if (path.startsWith('git/trees/')) {
      const head = path === 'git/trees/head-tree';
      return {
        truncated: mode === 'truncated_tree',
        tree: [
          ...Object.keys(baseFiles).map((path) => ({
            path,
            type: 'blob',
            mode: head && mode === 'file_mode' ? '100755' : '100644',
            sha: head ? 'changed-' + path : path,
          })),
          {
            path: 'src',
            type: 'tree',
            mode: '040000',
            sha: head && mode === 'other_tree' ? 'changed' : 'same',
          },
        ],
      };
    }
    if (path.startsWith('compare/')) {
      return {
        merge_base_commit: { sha: ['stale', 'stale_orphan'].includes(mode) ? 'ancestor' : 'base' },
        files: Object.keys(baseFiles)
          .concat(mode === 'extra_file' ? ['src/app.js'] : [])
          .map((filename) => ({ filename, status: 'modified' })),
      };
    }
    if (path === 'actions/workflows/ci.yml') return { id: 8 };
    if (path.startsWith('actions/workflows/ci.yml/runs?')) {
      const main = path.includes('branch=main');
      const result = {
        ...run,
        head_branch: main ? 'main' : branch,
        head_sha: main ? 'base' : 'head',
        event: main ? 'workflow_dispatch' : 'pull_request',
        run_number: 3,
        run_attempt: mode === 'exhausted' ? 3 : 1,
        status: ['pending', 'main_pending'].includes(mode) ? 'in_progress' : 'completed',
        conclusion: ['ci_retry', 'exhausted', 'main_failed'].includes(mode)
          ? 'failure'
          : mode === 'cancelled'
            ? 'cancelled'
            : 'success',
      };
      const runs = ['missing_ci', 'main_missing'].includes(mode) ? [] : [result];
      return { total_count: runs.length, workflow_runs: runs };
    }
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
  assert.match(
    checkForUpdate({ ...ctx, releases: [release(current, false)], dryRun: true, writeApi: null }),
    /No newer/,
  );
  assert.throws(
    () => checkForUpdate({ ...ctx, releases: [release(current, false)], writeApi: null }),
    /Configure/,
  );
  assert.throws(
    () => checkForUpdate({ ...fixture('expired_token'), releases: [release(current, false)] }),
    /401/,
  );
  assert.throws(() => checkForUpdate(fixture('no_access')), /access/);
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
  'file_mode',
  'other_tree',
  'truncated_tree',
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
    if (
      [
        'failed_ci',
        'extra_file',
        'unexpected_content',
        'rejected',
        'file_mode',
        'other_tree',
        'truncated_tree',
      ].includes(mode)
    )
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

test('stale orphan branch is recovered without force push', () => {
  const ctx = fixture('stale_orphan');
  assert.match(checkForUpdate(ctx), /Created/);
  assert.deepEqual(
    ctx.writes.map((entry) => entry.path),
    ['pulls', 'pulls/7/update-branch'],
  );
  assert.equal(ctx.writes[1].body.expected_head_sha, 'head');
});

test('obsolete PR is noted once, not closed or deleted', () => {
  const ctx = fixture('obsolete');
  checkForUpdate(ctx);
  assert.deepEqual(
    ctx.writes.map((entry) => entry.path),
    ['issues/6/comments'],
  );
  const noted = fixture('obsolete_noted');
  checkForUpdate(noted);
  assert.deepEqual(noted.writes, []);
});

for (const mode of [
  'ci_retry',
  'cancelled',
  'pending',
  'exhausted',
  'missing_ci',
  'success',
  'rejected',
  'main_missing',
  'main_failed',
  'main_pending',
  'main_success',
]) {
  test('daily recovery: ' + mode, async () => {
    const ctx = fixture(mode);
    let dispatched = 0;
    const call = () =>
      recoverUpdates({
        ...ctx,
        releases: mode.startsWith('main_') ? [release(current)] : releases,
        dispatch: () => {
          dispatched++;
        },
      });
    if (['exhausted', 'missing_ci', 'rejected'].includes(mode)) await assert.rejects(call);
    else await call();
    const expected = ['ci_retry', 'cancelled'].includes(mode)
      ? ['actions/runs/10/rerun']
      : ['success', 'rejected'].includes(mode)
        ? ['pulls/7/merge']
        : [];
    assert.deepEqual(
      ctx.writes.map((entry) => entry.path),
      expected,
    );
    assert.equal(dispatched, ['success', 'main_missing', 'main_failed'].includes(mode) ? 1 : 0);
  });
}

test('previous main CI exhaustion does not block retrying a newer security PR', async () => {
  const ctx = fixture('ci_retry');
  const api = (path, method, body) => {
    if (path.includes(encodeURIComponent(owner + ':automation/node-security/' + current))) {
      return [
        {
          merged_at: '2026-12-01',
          merge_commit_sha: 'base',
          user: { login: owner },
          base: { ref: 'main' },
          head: { repo: { full_name: repo } },
        },
      ];
    }
    if (path.startsWith('actions/workflows/ci.yml/runs?') && path.includes('branch=main')) {
      const response = ctx.api(path);
      return {
        total_count: 1,
        workflow_runs: [{ ...response.workflow_runs[0], id: 20, run_attempt: 3, conclusion: 'failure' }],
      };
    }
    return ctx.api(path, method, body);
  };
  await assert.rejects(
    () => recoverUpdates({ ...ctx, api, dispatch: () => assert.fail('unexpected dispatch') }),
    (err) => {
      assert.match(err.message, /Main CI recovery:.*attempts: 3/);
      assert.match(err.message, /PR #7: requested CI retry 2\/3/);
      return true;
    },
  );
  assert.deepEqual(
    ctx.writes.map((entry) => entry.path),
    ['actions/runs/10/rerun'],
  );
});

test('pending main CI does not block merging a newer verified security PR', async () => {
  const ctx = fixture();
  const api = (path, method, body) => {
    if (path.includes(encodeURIComponent(owner + ':automation/node-security/' + current))) {
      return [
        {
          merged_at: '2026-12-01',
          merge_commit_sha: 'base',
          user: { login: owner },
          base: { ref: 'main' },
          head: { repo: { full_name: repo } },
        },
      ];
    }
    if (path.startsWith('actions/workflows/ci.yml/runs?') && path.includes('branch=main')) {
      const response = ctx.api(path);
      return {
        total_count: 1,
        workflow_runs: [{ ...response.workflow_runs[0], status: 'in_progress', conclusion: null }],
      };
    }
    return ctx.api(path, method, body);
  };
  let dispatched = 0;
  const result = await recoverUpdates({
    ...ctx,
    api,
    dispatch: () => {
      dispatched++;
    },
  });
  assert.match(result, /Main: CI already pending or running/);
  assert.match(result, /Merged update PR #7/);
  assert.deepEqual(
    ctx.writes.map((entry) => entry.path),
    ['pulls/7/merge'],
  );
  assert.equal(dispatched, 1);
});

for (const mode of ['comment_read', 'comment_write', 'comment_limit']) {
  test('obsolete PR notification failure does not block new PR: ' + mode, () => {
    const ctx = fixture('new');
    const api = (path, method = 'GET', body) => {
      if (path === 'pulls?state=open&base=main&per_page=100') {
        return [
          {
            number: 6,
            state: 'open',
            draft: false,
            user: { login: owner },
            base: { ref: 'main' },
            head: { ref: 'automation/node-security/26.15.1', repo: { full_name: repo } },
          },
        ];
      }
      if (path === 'issues/6/comments?per_page=100') {
        if (mode === 'comment_read') throw new Error('read unavailable');
        return mode === 'comment_limit' ? Array(100).fill({}) : [];
      }
      if (path === 'issues/6/comments' && mode === 'comment_write') throw new Error('write unavailable');
      return ctx.api(path, method, body);
    };
    assert.throws(
      () => checkForUpdate({ ...ctx, api, writeApi: api }),
      (err) => {
        assert.match(err.message, /Created update PR #7/);
        assert.match(err.message, /Obsolete PR notification:/);
        return true;
      },
    );
    assert.deepEqual(
      ctx.writes.map((entry) => entry.path),
      ['git/trees', 'git/commits', 'git/refs', 'pulls'],
    );
  });
}

test('fork CI does not count toward retry limits or become a retry target', async () => {
  const ctx = fixture('ci_retry');
  const api = (path, method, body) => {
    const response = ctx.api(path, method, body);
    if (path.startsWith('actions/workflows/ci.yml/runs?')) {
      const local = response.workflow_runs[0];
      return {
        total_count: 2,
        workflow_runs: [
          local,
          { ...local, id: 99, run_number: 99, run_attempt: 3, head_repository: { full_name: 'fork/repo' } },
        ],
      };
    }
    return response;
  };
  await recoverUpdates({ ...ctx, api, dispatch: () => assert.fail('unexpected dispatch') });
  assert.deepEqual(
    ctx.writes.map((entry) => entry.path),
    ['actions/runs/10/rerun'],
  );
});

test('fork-only CI cannot be retried or merged', async () => {
  const ctx = fixture('ci_retry');
  const api = (path, method, body) => {
    const response = ctx.api(path, method, body);
    if (path.startsWith('actions/workflows/ci.yml/runs?')) {
      return {
        total_count: 1,
        workflow_runs: [{ ...response.workflow_runs[0], head_repository: { full_name: 'fork/repo' } }],
      };
    }
    return response;
  };
  await assert.rejects(
    () => recoverUpdates({ ...ctx, api, dispatch: () => assert.fail('unexpected dispatch') }),
    /no CI run found/,
  );
  assert.deepEqual(ctx.writes, []);
});

test('manually closed update PR requires intervention without recreation', () => {
  const ctx = fixture();
  const api = (path, method, body) => {
    const response = ctx.api(path, method, body);
    if (path.startsWith('pulls?state=all')) return response.map((pr) => ({ ...pr, state: 'closed' }));
    return response;
  };
  assert.throws(
    () => checkForUpdate({ ...ctx, api, writeApi: api }),
    /closed previously; manual review required/,
  );
  assert.deepEqual(ctx.writes, []);
});

test('main recovery counts attempts across separate runs and never reruns an old artifact upload', async () => {
  const ctx = fixture('main_failed');
  const initial = ctx.api('actions/workflows/ci.yml/runs?branch=main').workflow_runs[0];
  let runs = [{ ...initial, id: 20, run_number: 20 }];
  const api = (path, method, body) => {
    if (path.startsWith('actions/workflows/ci.yml/runs?')) {
      return { total_count: runs.length, workflow_runs: runs };
    }
    return ctx.api(path, method, body);
  };
  const recover = () =>
    recoverUpdates({
      ...ctx,
      api,
      releases: [release(current)],
      dispatch: () => {
        const id = 20 + runs.length;
        runs.push({ ...initial, id, run_number: id, run_attempt: 1 });
      },
    });
  assert.match(await recover(), /Main: requested CI retry 2\/3/);
  assert.match(await recover(), /Main: requested CI retry 3\/3/);
  await assert.rejects(recover, /attempts: 3/);
  assert.equal(runs.length, 3);
  assert.deepEqual(ctx.writes, []);
});

test('main recovery counts manual reruns toward the same revision limit', async () => {
  const ctx = fixture('main_failed');
  const api = (path, method, body) => {
    const response = ctx.api(path, method, body);
    if (path.startsWith('actions/workflows/ci.yml/runs?')) {
      return { total_count: 1, workflow_runs: [{ ...response.workflow_runs[0], run_attempt: 3 }] };
    }
    return response;
  };
  await assert.rejects(
    () =>
      recoverUpdates({
        ...ctx,
        api,
        releases: [release(current)],
        dispatch: () => assert.fail('unexpected dispatch'),
      }),
    /attempts: 3/,
  );
  assert.deepEqual(ctx.writes, []);
});

test('main retry refuses to dispatch after the main revision changes', async () => {
  const ctx = fixture('main_failed');
  let reads = 0;
  const api = (path, method, body) => {
    if (path === 'git/ref/heads/main' && ++reads > 1) return { object: { sha: 'new-base' } };
    return ctx.api(path, method, body);
  };
  await assert.rejects(
    () =>
      recoverUpdates({
        ...ctx,
        api,
        releases: [release(current)],
        dispatch: () => assert.fail('unexpected dispatch'),
      }),
    /Main changed/,
  );
  assert.deepEqual(ctx.writes, []);
});

test('failed main dispatch is reported and can be retried on the next recovery', async () => {
  const ctx = fixture('main_failed');
  const recover = (dispatch) => recoverUpdates({ ...ctx, releases: [release(current)], dispatch });
  await assert.rejects(
    () =>
      recover(() => {
        throw new Error('dispatch unavailable');
      }),
    /Main CI recovery: dispatch unavailable/,
  );
  let dispatched = 0;
  assert.match(
    await recover(() => {
      dispatched++;
    }),
    /Main: requested CI retry 2\/3/,
  );
  assert.equal(dispatched, 1);
  assert.deepEqual(ctx.writes, []);
});
