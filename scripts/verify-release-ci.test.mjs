import assert from 'node:assert/strict';
import test from 'node:test';

import { findVerifiedReleaseCi } from './verify-release-ci.mjs';

const repository = 'example/orca';
const previousSha = 'a'.repeat(40);
const headSha = 'b'.repeat(40);
const mergeSha = 'c'.repeat(40);
const candidateSha = 'd'.repeat(40);
const treeSha = 'e'.repeat(40);
const prefix = `repos/${repository}`;

function fixture() {
  const base = {
    sha: previousSha,
    ref: 'main',
    repo: { full_name: repository },
  };
  const head = {
    sha: headSha,
    ref: 'develop',
    repo: { full_name: repository },
  };
  const merge = {
    sha: mergeSha,
    parents: [base, head],
    tree: { sha: treeSha },
  };
  const candidate = { ...structuredClone(merge), sha: candidateSha };
  const pull = {
    base,
    head,
    merge_commit_sha: mergeSha,
    merged_at: '2026-01-01T00:00:00Z',
  };
  const run = {
    id: 23,
    run_attempt: 2,
    head_sha: headSha,
    event: 'pull_request',
    status: 'completed',
    conclusion: 'success',
    repository: { full_name: repository },
    head_repository: { full_name: repository },
  };
  const job = {
    name: `Release quality passed (${candidateSha})`,
    status: 'completed',
    conclusion: 'success',
  };
  const pulls = [pull];
  const jobs = { total_count: 1, jobs: [job] };
  const api = async (endpoint, query) => {
    switch (endpoint) {
      case `${prefix}/git/commits/${mergeSha}`:
        return merge;
      case `${prefix}/commits/${mergeSha}/pulls`:
        assert.deepEqual(query, { per_page: 20 });
        return pulls;
      case `${prefix}/actions/workflows/ci.yml/runs`:
        assert.deepEqual(query, {
          event: 'pull_request',
          head_sha: headSha,
          per_page: 1,
        });
        return { workflow_runs: [run] };
      case `${prefix}/actions/runs/23/attempts/2/jobs`:
        assert.deepEqual(query, { per_page: 100 });
        return jobs;
      case `${prefix}/git/commits/${candidateSha}`:
        return candidate;
      default:
        assert.fail(`Unexpected endpoint ${endpoint}`);
    }
  };
  return { merge, candidate, pull, pulls, run, jobs, job, api };
}

test('reuses successful CI for identical trees and parents even when merge SHAs differ', async () => {
  const { api } = fixture();
  assert.equal(
    await findVerifiedReleaseCi({ repository, mergeSha, previousSha, api }),
    23,
  );
});

const rejectedEvidence = {
  'the actual release has a single parent': ({ merge }) => merge.parents.pop(),
  'the candidate tree differs': ({ candidate }) =>
    (candidate.tree.sha = 'f'.repeat(40)),
  'the candidate used another base': ({ candidate }) =>
    (candidate.parents[0].sha = headSha),
  'the candidate used another head': ({ candidate }) =>
    (candidate.parents[1].sha = previousSha),
  'the associated PR targets develop': ({ pull }) =>
    (pull.base.ref = 'develop'),
  'the associated PR came from a fork': ({ pull }) =>
    (pull.head.repo.full_name = 'fork/orca'),
  'the associated PR is ambiguous': ({ pulls, pull }) => pulls.push(pull),
  'the workflow is pending': ({ run }) => (run.status = 'in_progress'),
  'another CI check failed': ({ run }) => (run.conclusion = 'failure'),
  'the current attempt lacks the evidence job': ({ jobs }) => (jobs.jobs = []),
  'the evidence job was skipped': ({ job }) => (job.conclusion = 'skipped'),
  'two jobs claim evidence': ({ jobs, job }) => {
    jobs.jobs.push(job);
    jobs.total_count = 2;
  },
};

for (const [reason, change] of Object.entries(rejectedEvidence)) {
  test(`falls back when ${reason}`, async () => {
    const evidence = fixture();
    change(evidence);
    const { api } = evidence;
    assert.equal(
      await findVerifiedReleaseCi({ repository, mergeSha, previousSha, api }),
      null,
    );
  });
}
