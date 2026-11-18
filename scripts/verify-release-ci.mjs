import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const SHA = /^[0-9a-f]{40}$/;
const RELEASE_JOB = /^Release quality passed \(([0-9a-f]{40})\)$/;
const isSha = (value) => typeof value === 'string' && SHA.test(value);
const isPositiveInteger = (value) => Number.isSafeInteger(value) && value > 0;
const isSuccess = (result) =>
  result?.status === 'completed' && result.conclusion === 'success';

export async function findVerifiedReleaseCi({
  repository,
  mergeSha,
  previousSha,
  api,
}) {
  if (
    !/^[\w.-]+\/[\w.-]+$/.test(repository) ||
    !isSha(mergeSha) ||
    !isSha(previousSha)
  ) {
    return null;
  }

  const repo = `repos/${repository}`;
  const commit = await api(`${repo}/git/commits/${mergeSha}`);
  const headSha = commit?.parents?.[1]?.sha;
  if (
    commit?.sha !== mergeSha ||
    !Array.isArray(commit.parents) ||
    commit.parents.length !== 2 ||
    commit.parents[0]?.sha !== previousSha ||
    !isSha(headSha) ||
    !isSha(commit.tree?.sha)
  ) {
    return null;
  }

  const pulls = await api(`${repo}/commits/${mergeSha}/pulls`, {
    per_page: 20,
  });
  const matchingPulls = Array.isArray(pulls)
    ? pulls.filter(
        (pull) =>
          pull?.merge_commit_sha === mergeSha &&
          typeof pull.merged_at === 'string' &&
          pull.merged_at.length > 0 &&
          pull.base?.ref === 'main' &&
          pull.base.repo?.full_name === repository &&
          pull.head?.repo?.full_name === repository &&
          pull.head.sha === headSha &&
          (pull.head.ref === 'develop' ||
            (typeof pull.head.ref === 'string' &&
              pull.head.ref.startsWith('release/'))),
      )
    : [];
  if (matchingPulls.length !== 1) return null;

  const response = await api(`${repo}/actions/workflows/ci.yml/runs`, {
    event: 'pull_request',
    head_sha: headSha,
    per_page: 1,
  });
  const run = response?.workflow_runs?.[0];
  if (
    !Array.isArray(response?.workflow_runs) ||
    !isSuccess(run) ||
    run.event !== 'pull_request' ||
    run.head_sha !== headSha ||
    run.repository?.full_name !== repository ||
    run.head_repository?.full_name !== repository ||
    !isPositiveInteger(run.id) ||
    !isPositiveInteger(run.run_attempt)
  ) {
    return null;
  }

  const attempt = await api(
    `${repo}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs`,
    {
      per_page: 100,
    },
  );
  if (
    !Array.isArray(attempt?.jobs) ||
    attempt.total_count !== attempt.jobs.length
  )
    return null;

  const evidenceJobs = attempt.jobs.filter(
    (job) => typeof job?.name === 'string' && RELEASE_JOB.test(job.name),
  );
  if (evidenceJobs.length !== 1 || !isSuccess(evidenceJobs[0])) return null;

  const candidateSha = evidenceJobs[0].name.match(RELEASE_JOB)[1];
  const candidate = await api(`${repo}/git/commits/${candidateSha}`);
  if (
    candidate?.sha !== candidateSha ||
    candidate.tree?.sha !== commit.tree.sha ||
    !Array.isArray(candidate.parents) ||
    candidate.parents.length !== 2 ||
    candidate.parents[0]?.sha !== previousSha ||
    candidate.parents[1]?.sha !== headSha
  ) {
    return null;
  }
  return run.id;
}

function githubApi(path, query = {}) {
  const fields = Object.entries(query).flatMap(([key, value]) => [
    '-f',
    `${key}=${value}`,
  ]);
  const body = execFileSync('gh', ['api', '--method', 'GET', path, ...fields], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 5_000,
    maxBuffer: 2 * 1024 * 1024,
  });
  return JSON.parse(body);
}

async function main() {
  let runId = null;
  if (process.env.GITHUB_EVENT_NAME === 'push') {
    try {
      runId = await findVerifiedReleaseCi({
        repository: process.env.GITHUB_REPOSITORY,
        mergeSha: process.env.GITHUB_SHA,
        previousSha: process.env.PREVIOUS_SHA,
        api: githubApi,
      });
    } catch {
      console.warn(
        '::warning::GitHub CI evidence could not be read. Running the full quality gate.',
      );
    }
  }
  if (runId !== null) console.log(`Reusing verified release CI run ${runId}.`);
  appendFileSync(process.env.GITHUB_OUTPUT, `reuse=${runId !== null}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main();
