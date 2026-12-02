import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const files = ['.node-version', 'package.json', 'package-lock.json'];
const prefix = 'automation/node-security/';
const maxCiAttempts = 3;
const versionPattern = /^26\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;

function compareVersions(a, b) {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  return x[1] - y[1] || x[2] - y[2];
}

export function selectSecurityVersion(current, releases) {
  if (!versionPattern.test(current) || !Array.isArray(releases)) throw new Error('Invalid release input');
  const stable26 = releases.filter(
    (row) => typeof row?.version === 'string' && /^v26\.\d+\.\d+$/.test(row.version),
  );
  if (
    stable26.some(
      (row) =>
        !versionPattern.test(row.version.slice(1)) ||
        typeof row.security !== 'boolean' ||
        !(row.lts === false || (typeof row.lts === 'string' && row.lts.length > 0)),
    )
  ) {
    throw new Error('Invalid Node.js 26 release metadata');
  }
  const lts = (row) => typeof row?.lts === 'string' && row.lts.length > 0;
  if (!releases.some((row) => row?.version === 'v' + current && lts(row))) {
    throw new Error('Current Node.js LTS release missing from the official index');
  }
  return (
    stable26
      .filter(
        (row) =>
          lts(row) &&
          row.security === true &&
          typeof row.version === 'string' &&
          row.version.startsWith('v') &&
          versionPattern.test(row.version.slice(1)),
      )
      .map((row) => row.version.slice(1))
      .filter((version) => compareVersions(version, current) > 0)
      .sort((a, b) => compareVersions(b, a))[0] || null
  );
}

export function buildVersionChanges(contents, target) {
  const current = contents['.node-version'].trim();
  if (
    !versionPattern.test(current) ||
    !versionPattern.test(target) ||
    compareVersions(target, current) <= 0
  ) {
    throw new Error('Invalid Node.js version change');
  }
  const previous = '^' + current;
  const pkg = JSON.parse(contents['package.json']);
  const lock = JSON.parse(contents['package-lock.json']);
  if (pkg.engines?.node !== previous || lock.packages?.['']?.engines?.node !== previous) {
    throw new Error('Node.js pin and engine requirements are inconsistent');
  }
  const engine = '^' + target;
  pkg.engines.node = engine;
  lock.packages[''].engines.node = engine;
  return {
    '.node-version': target + '\n',
    'package.json': JSON.stringify(pkg, null, 2) + '\n',
    'package-lock.json': JSON.stringify(lock, null, 2) + '\n',
  };
}

function versionFiles(api, sha) {
  return Object.fromEntries(
    files.map((path) => {
      const result = api('contents/' + path + '?ref=' + sha);
      if (result.type !== 'file' || result.encoding !== 'base64') throw new Error('Cannot read ' + path);
      return [path, Buffer.from(result.content, 'base64').toString('utf8')];
    }),
  );
}

function mainSha(api) {
  return api('git/ref/heads/main').object.sha;
}

function getPulls(api, owner, branch) {
  const result = api(
    'pulls?state=all&base=main&per_page=100&head=' + encodeURIComponent(owner + ':' + branch),
  );
  if (!Array.isArray(result) || result.length >= 100) throw new Error('Cannot uniquely enumerate update PRs');
  return result;
}

function eligible(pr, repo, owner, branch) {
  return (
    pr.state === 'open' &&
    !pr.draft &&
    pr.user?.login === owner &&
    pr.base?.ref === 'main' &&
    pr.head?.ref === branch &&
    pr.head?.repo?.full_name === repo
  );
}

function rootTree(api, sha) {
  const commit = api('git/commits/' + sha);
  const tree = api('git/trees/' + commit.tree.sha);
  if (tree.truncated !== false || !Array.isArray(tree.tree)) throw new Error('Incomplete Git tree');
  const entries = new Map(tree.tree.map((entry) => [entry.path, entry]));
  if (entries.size !== tree.tree.length) throw new Error('Duplicate Git tree entries');
  return entries;
}

function verifyTree(api, ancestor, head) {
  const before = rootTree(api, ancestor);
  const after = rootTree(api, head);
  if (before.size !== after.size) throw new Error('Unexpected Git tree changes');
  for (const [path, old] of before) {
    const next = after.get(path);
    if (!next || next.mode !== old.mode || next.type !== old.type)
      throw new Error('Unexpected Git file mode or type');
    if (files.includes(path)) {
      if (next.mode !== '100644' || next.type !== 'blob') throw new Error('Expected a regular file');
    } else if (next.sha !== old.sha) throw new Error('Unexpected Git tree changes');
  }
  if (!files.every((path) => before.has(path) && after.has(path))) throw new Error('Missing version file');
}

// Inspect only data from GitHub's API. Never execute or check out the proposed branch.
export function verifyUpdate(api, base, head, target) {
  const comparison = api('compare/' + base + '...' + head);
  const ancestor = comparison.merge_base_commit?.sha;
  if (!ancestor || comparison.files?.length !== files.length) throw new Error('Unexpected PR diff');
  if (
    !files.every((path) =>
      comparison.files.some((file) => file.filename === path && file.status === 'modified'),
    )
  ) {
    throw new Error('Unexpected files in Node.js update');
  }
  verifyTree(api, ancestor, head);
  const expected = buildVersionChanges(versionFiles(api, ancestor), target);
  const proposed = versionFiles(api, head);
  if (!files.every((path) => expected[path] === proposed[path]))
    throw new Error('Unexpected Node.js update content');
  return ancestor === base;
}

function checkCredential(writeApi, owner, repo) {
  if (!writeApi) throw new Error('Configure environment secret NODE_SECURITY_UPDATE_TOKEN');
  if (writeApi('user').login !== owner) throw new Error('Update token must belong to the repository owner');
  const repository = writeApi('');
  if (repository.full_name !== repo || repository.permissions?.push === false) {
    throw new Error('Update token cannot access the expected repository');
  }
  // These read requests check authentication and visibility, not proof of write permission.
  mainSha(writeApi);
  writeApi('pulls?state=open&per_page=1');
}

function noteObsoleteUpdates(api, writeApi, repo, owner, current, target) {
  const pulls = api('pulls?state=open&base=main&per_page=100');
  if (!Array.isArray(pulls) || pulls.length >= 100) throw new Error('Too many open PRs to inspect safely');
  for (const pr of pulls) {
    const branch = pr.head?.ref || '';
    const version = branch.slice(prefix.length);
    if (!branch.startsWith(prefix) || !versionPattern.test(version) || !eligible(pr, repo, owner, branch))
      continue;
    if (compareVersions(version, current) > 0 && (!target || compareVersions(version, target) >= 0)) continue;
    const replacement = target || current;
    const marker = '<!-- node-security-superseded:' + replacement + ' -->';
    const path = 'issues/' + pr.number + '/comments';
    const comments = api(path + '?per_page=100');
    if (!Array.isArray(comments) || comments.length >= 100)
      throw new Error('Too many comments to inspect safely');
    if (!comments.some((comment) => comment.user?.login === owner && comment.body?.includes(marker))) {
      writeApi(path, 'POST', {
        body:
          marker +
          '\nNode.js ' +
          replacement +
          ' が優先されるため、このPRは自動マージ対象外です。手動で確認してください。',
      });
    }
  }
}

export function checkForUpdate({ api, writeApi, releases, repo, owner, dryRun = false }) {
  const base = mainSha(api);
  const contents = versionFiles(api, base);
  const target = selectSecurityVersion(contents['.node-version'].trim(), releases);
  if (dryRun) {
    if (!target) return 'No newer Node.js 26 LTS security release';
    buildVersionChanges(contents, target);
    return 'Dry run: Node.js security update to ' + target;
  }
  checkCredential(writeApi, owner, repo);
  const results = [];
  const errors = [];
  try {
    results.push(
      target
        ? createOrUpdatePull({ api, writeApi, repo, owner, base, contents, target })
        : 'No newer Node.js 26 LTS security release',
    );
  } catch (err) {
    errors.push(new Error('Security update PR: ' + err.message, { cause: err }));
  }
  try {
    noteObsoleteUpdates(api, writeApi, repo, owner, contents['.node-version'].trim(), target);
  } catch (err) {
    errors.push(new Error('Obsolete PR notification: ' + err.message, { cause: err }));
  }
  return reportResults(results, errors);
}

function reportResults(results, errors) {
  if (errors.length) {
    throw new AggregateError(errors, [...results, ...errors.map((err) => err.message)].join('\n'));
  }
  return results.join('\n');
}

function createOrUpdatePull({ api, writeApi, repo, owner, base, contents, target }) {
  const changes = buildVersionChanges(contents, target);
  const branch = prefix + target;
  const pulls = getPulls(api, owner, branch);
  const opened = pulls.filter((pr) => pr.state === 'open');
  if (opened.length > 1) throw new Error('Ambiguous Node.js update PRs');
  if (opened.length === 1) {
    const pr = opened[0];
    if (!eligible(pr, repo, owner, branch)) throw new Error('Existing update PR is not eligible');
    if (!verifyUpdate(api, base, pr.head.sha, target)) {
      writeApi('pulls/' + pr.number + '/update-branch', 'PUT', { expected_head_sha: pr.head.sha });
      return 'Requested update of stale PR #' + pr.number;
    }
    return 'Update PR already open: #' + pr.number;
  }
  if (pulls.length) throw new Error('Update PR was closed previously; manual review required');

  const refs = api('git/matching-refs/heads/' + branch);
  const existing = refs.find((ref) => ref.ref === 'refs/heads/' + branch);
  const staleOrphan = existing && !verifyUpdate(api, base, existing.object.sha, target);
  if (!existing) {
    const parent = api('git/commits/' + base);
    const tree = writeApi('git/trees', 'POST', {
      base_tree: parent.tree.sha,
      tree: files.map((path) => ({ path, mode: '100644', type: 'blob', content: changes[path] })),
    });
    const commit = writeApi('git/commits', 'POST', {
      message: 'Update Node.js to ' + target + ' (security release)',
      tree: tree.sha,
      parents: [base],
    });
    writeApi('git/refs', 'POST', { ref: 'refs/heads/' + branch, sha: commit.sha });
  }
  const pr = writeApi('pulls', 'POST', {
    title: 'Node.js ' + target + ' へのセキュリティ更新',
    body:
      'Node.js公式リリース情報の security: true を確認した26 LTSの更新です。\n\n' +
      'https://nodejs.org/en/blog/release/v' +
      target +
      '\n\n.node-version、package.json、package-lock.jsonのNode.js要件だけを更新します。' +
      '必須CI成功後、mainの保護条件を満たす場合だけ自動マージします。',
    head: branch,
    base: 'main',
    draft: false,
  });
  if (staleOrphan) {
    writeApi('pulls/' + pr.number + '/update-branch', 'PUT', { expected_head_sha: existing.object.sha });
  }
  return 'Created update PR #' + pr.number;
}

export async function mergeVerifiedUpdate({ api, releases, repo, owner, run, dispatch }) {
  if (
    run.event !== 'pull_request' ||
    run.conclusion !== 'success' ||
    run.head_repository?.full_name !== repo ||
    !run.head_branch?.startsWith(prefix) ||
    run.workflow_id !== api('actions/workflows/ci.yml').id
  ) {
    throw new Error('Unexpected CI event');
  }
  const target = run.head_branch.slice(prefix.length);
  if (!versionPattern.test(target)) throw new Error('Invalid security update branch');
  const base = mainSha(api);
  const current = versionFiles(api, base)['.node-version'].trim();
  if (selectSecurityVersion(current, releases) !== target)
    return 'Update is no longer the latest security release';
  const candidates = getPulls(api, owner, run.head_branch).filter(
    (pr) => eligible(pr, repo, owner, run.head_branch) && pr.head.sha === run.head_sha,
  );
  if (candidates.length !== 1) return 'No unique eligible update PR for this CI revision';
  const pr = candidates[0];
  if (!verifyUpdate(api, base, run.head_sha, target)) return 'PR base is stale; do not merge';
  const jobs = api('actions/runs/' + run.id + '/attempts/' + run.run_attempt + '/jobs?per_page=100');
  const verify = jobs.jobs.filter((job) => job.name === 'verify');
  if (jobs.total_count !== jobs.jobs.length || verify.length !== 1 || verify[0].conclusion !== 'success') {
    throw new Error('Required verify job did not succeed');
  }
  const merged = api('pulls/' + pr.number + '/merge', 'PUT', { sha: run.head_sha, merge_method: 'squash' });
  if (merged.merged !== true) throw new Error('GitHub rejected merge');
  // GITHUB_TOKEN merges do not trigger the normal push workflow.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await dispatch();
      return 'Merged update PR #' + pr.number + ' and dispatched main CI';
    } catch (err) {
      if (attempt === 2) throw new Error('Merge succeeded but main CI dispatch failed: ' + err.message);
    }
  }
}

// The recovery job has no PAT. It inspects exact-revision CI runs and uses the same merge guard.
function workflowRuns(api, repo, branch, sha, event) {
  const query =
    'branch=' +
    encodeURIComponent(branch) +
    '&head_sha=' +
    sha +
    '&per_page=100' +
    (event ? '&event=' + event : '');
  const result = api('actions/workflows/ci.yml/runs?' + query);
  if (!Array.isArray(result.workflow_runs) || result.total_count !== result.workflow_runs.length) {
    throw new Error('Incomplete CI run list');
  }
  const id = api('actions/workflows/ci.yml').id;
  return result.workflow_runs.filter(
    (run) =>
      run.head_branch === branch &&
      run.head_sha === sha &&
      run.workflow_id === id &&
      run.head_repository?.full_name === repo &&
      (!event || run.event === event),
  );
}

function latestRun(runs) {
  return [...runs].sort((a, b) => b.run_number - a.run_number || b.run_attempt - a.run_attempt)[0];
}

async function retryCi(runs, label, retry) {
  if (runs.some((run) => run.status !== 'completed')) return label + ': CI already pending or running';
  const run = latestRun(runs);
  if (!run) throw new Error(label + ': no CI run found; check PR workflow approval or dispatch main CI');
  if (run.conclusion === 'success') return null;
  // Count all attempts for this revision, including manually started runs.
  const attempts = runs.reduce((sum, item) => {
    if (!Number.isInteger(item.run_attempt) || item.run_attempt < 1) throw new Error('Invalid CI attempt');
    return sum + item.run_attempt;
  }, 0);
  if (
    !['failure', 'cancelled', 'timed_out', 'startup_failure', 'stale'].includes(run.conclusion) ||
    attempts >= maxCiAttempts
  ) {
    throw new Error(
      label + ': CI cannot be retried automatically; inspect Actions (attempts: ' + attempts + ')',
    );
  }
  await retry(run);
  return label + ': requested CI retry ' + (attempts + 1) + '/' + maxCiAttempts;
}

export async function recoverUpdates({ api, releases, repo, owner, dispatch }) {
  const base = mainSha(api);
  const current = versionFiles(api, base)['.node-version'].trim();
  const target = selectSecurityVersion(current, releases);

  const results = [];
  const errors = [];
  try {
    const result = await recoverMain({ api, repo, owner, base, current, dispatch });
    if (result) results.push(result);
  } catch (err) {
    errors.push(new Error('Main CI recovery: ' + err.message, { cause: err }));
  }
  try {
    results.push(await recoverPull({ api, releases, repo, owner, base, target, dispatch }));
  } catch (err) {
    errors.push(new Error('Security update PR recovery: ' + err.message, { cause: err }));
  }
  return reportResults(results, errors);
}

async function recoverMain({ api, repo, owner, base, current, dispatch }) {
  // Recover a missing or failed main deployment after a security PR was squash-merged.
  const merged = getPulls(api, owner, prefix + current).filter(
    (pr) =>
      pr.merged_at &&
      pr.merge_commit_sha === base &&
      pr.user?.login === owner &&
      pr.base?.ref === 'main' &&
      pr.head?.repo?.full_name === repo,
  );
  if (merged.length > 1) throw new Error('Ambiguous merged Node.js update');
  if (merged.length === 1) {
    const runs = workflowRuns(api, repo, 'main', base).filter((run) =>
      ['push', 'workflow_dispatch'].includes(run.event),
    );
    if (!runs.length) {
      if (mainSha(api) !== base) return 'Main changed; check on next run';
      await dispatch();
      return 'Recovered missing main CI after Node.js update';
    }
    const result = await retryCi(runs, 'Main', async () => {
      // A new run has its own artifact namespace; re-running the old run can
      // leave multiple github-pages artifacts or conflict with the earlier upload.
      if (mainSha(api) !== base) throw new Error('Main changed; check on next run');
      await dispatch();
    });
    if (result) return result;
  }
  return null;
}

async function recoverPull({ api, releases, repo, owner, base, target, dispatch }) {
  if (!target) return 'No pending Node.js security update to recover';
  if (mainSha(api) !== base) return 'Main changed; check on next run';
  const branch = prefix + target;
  const candidates = getPulls(api, owner, branch).filter((pr) => eligible(pr, repo, owner, branch));
  if (candidates.length > 1) throw new Error('Ambiguous Node.js update PRs');
  if (!candidates.length) return 'No open eligible security update PR';
  const pr = candidates[0];
  if (!verifyUpdate(api, base, pr.head.sha, target)) return 'PR base is stale; check job will request update';
  const runs = workflowRuns(api, repo, branch, pr.head.sha, 'pull_request');
  if (!runs.length && Date.now() - Date.parse(pr.updated_at) < 15 * 60 * 1000) {
    return 'PR #' + pr.number + ': awaiting CI registration';
  }
  const result = await retryCi(runs, 'PR #' + pr.number, (run) =>
    api('actions/runs/' + run.id + '/rerun', 'POST'),
  );
  if (result) return result;
  return mergeVerifiedUpdate({ api, releases, repo, owner, run: latestRun(runs), dispatch });
}

function client(token, repo) {
  return (path, method = 'GET', body) => {
    const args = [
      'api',
      '--method',
      method,
      path === 'user' ? 'user' : 'repos/' + repo + (path ? '/' + path : ''),
    ];
    if (body) args.push('--input', '-');
    const output = execFileSync('gh', args, {
      encoding: 'utf8',
      input: body ? JSON.stringify(body) : undefined,
      env: { ...process.env, GH_TOKEN: token, NODE_SECURITY_UPDATE_TOKEN: '' },
      maxBuffer: 8 * 1024 * 1024,
    });
    return output.trim() ? JSON.parse(output) : null;
  };
}

async function run() {
  const {
    GH_TOKEN,
    NODE_SECURITY_UPDATE_TOKEN,
    GITHUB_REPOSITORY,
    GITHUB_REPOSITORY_OWNER,
    GITHUB_EVENT_PATH,
  } = process.env;
  const api = client(GH_TOKEN, GITHUB_REPOSITORY);
  const response = await fetch('https://nodejs.org/dist/index.json', {
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw new Error('Official Node.js release index HTTP ' + response.status);
  const releases = await response.json();
  const context = { api, releases, repo: GITHUB_REPOSITORY, owner: GITHUB_REPOSITORY_OWNER };
  if (process.argv[2] === 'check') {
    const writeApi = NODE_SECURITY_UPDATE_TOKEN
      ? client(NODE_SECURITY_UPDATE_TOKEN, GITHUB_REPOSITORY)
      : null;
    console.log(checkForUpdate({ ...context, writeApi, dryRun: process.env.DRY_RUN === 'true' }));
  } else if (process.argv[2] === 'recover') {
    console.log(
      await recoverUpdates({
        ...context,
        dispatch: () => api('actions/workflows/ci.yml/dispatches', 'POST', { ref: 'main' }),
      }),
    );
  } else if (process.argv[2] === 'merge') {
    const { readFileSync } = await import('node:fs');
    const event = JSON.parse(readFileSync(GITHUB_EVENT_PATH, 'utf8'));
    console.log(
      await mergeVerifiedUpdate({
        ...context,
        run: event.workflow_run,
        dispatch: () => api('actions/workflows/ci.yml/dispatches', 'POST', { ref: 'main' }),
      }),
    );
  } else throw new Error('Expected check, recover or merge');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await run();
