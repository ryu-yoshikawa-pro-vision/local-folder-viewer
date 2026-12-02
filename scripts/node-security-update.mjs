import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const files = ['.node-version', 'package.json', 'package-lock.json'];
const prefix = 'automation/node-security/';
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
  const expected = buildVersionChanges(versionFiles(api, ancestor), target);
  const proposed = versionFiles(api, head);
  if (!files.every((path) => expected[path] === proposed[path]))
    throw new Error('Unexpected Node.js update content');
  return ancestor === base;
}

export function checkForUpdate({ api, writeApi, releases, repo, owner, dryRun = false }) {
  const base = mainSha(api);
  const contents = versionFiles(api, base);
  const target = selectSecurityVersion(contents['.node-version'].trim(), releases);
  if (!target) return 'No newer Node.js 26 LTS security release';
  const changes = buildVersionChanges(contents, target);
  if (dryRun) return 'Dry run: Node.js security update to ' + target;
  if (!writeApi)
    throw new Error('Configure environment secret NODE_SECURITY_UPDATE_TOKEN to create the update PR');
  if (writeApi('user').login !== owner) throw new Error('Update token must belong to the repository owner');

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
  if (pulls.length) return 'Update PR was closed previously; manual review required';

  const refs = api('git/matching-refs/heads/' + branch);
  const existing = refs.find((ref) => ref.ref === 'refs/heads/' + branch);
  if (existing) {
    if (!verifyUpdate(api, base, existing.object.sha, target)) throw new Error('Stale orphan update branch');
  } else {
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

function client(token, repo) {
  return (path, method = 'GET', body) => {
    const args = ['api', '--method', method, path === 'user' ? 'user' : 'repos/' + repo + '/' + path];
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
  } else throw new Error('Expected check or merge');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await run();
