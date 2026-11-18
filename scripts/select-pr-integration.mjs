import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const domains = ['catalog', 'inventory', 'rules', 'iam'];
const source =
  /^packages\/(allocation|billing|catalog|dispatch|fanout|inventory|orders|rating|reconciliation|rules|tracking|uploads)\/src\/.+\.ts$/;
const appUnitTest = /^apps\/(api|worker|mock3pl)\/src\/.+\.spec\.ts$/;
const sensitive =
  /(?:auth|permission|policy|policies|privilege|guard|grant|revoke|role|scope|rls|rbac|acl|principal|access.?control|is.?admin|is.?owner|has.?access|tenant.?id|seller.?id|tenant.?context|tenant.?isolat|bypassrls|security.?definer|set_config|current_setting)/i;
const sha = /^[0-9a-f]{40}$/;

function full(reason, useAffected = false) {
  return { domains, reason, useAffected };
}

function run(command, args) {
  return execFileSync(command, args, {
    encoding: 'utf8',
    timeout: 60000,
    maxBuffer: 8 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export function selectIntegration(env, execute = run) {
  if (
    env.GITHUB_EVENT_NAME !== 'pull_request' ||
    env.PLAN_AFFECTED !== 'true'
  ) {
    return full('Full quality gate');
  }

  const { NX_BASE: base, NX_HEAD: head } = env;
  if (!sha.test(base ?? '') || !sha.test(head ?? '') || base === head) {
    return full('No distinct PR baseline and head');
  }

  try {
    if (execute('git', ['rev-parse', 'HEAD']).trim() !== head) {
      return full('PR head does not match checkout');
    }
    const common = execute('git', ['merge-base', base, head]).trim();
    if (!sha.test(common)) return full('Missing merge base');

    // Disabling rename detection exposes the old path as a deletion (full schedule).
    const diff = ['diff', '--no-renames', '--no-ext-diff', '--no-textconv'];
    const files = execute('git', [
      ...diff,
      '--name-status',
      '-z',
      common,
      head,
      '--',
    ]).split('\0');
    if (files.pop() !== '' || files.length === 0 || files.length % 2)
      return full('Incomplete Git diff');

    const owners = new Set();
    for (let i = 0; i < files.length; i += 2) {
      const file = files[i + 1];
      if (!['A', 'M'].includes(files[i]))
        return full('Deleted, renamed or non-regular change', true);
      if (/^(?:docs\/.*\.md|README\.md)$/.test(file)) continue;
      const project = source.exec(file)?.[1] ?? appUnitTest.exec(file)?.[1];
      if (
        !project ||
        sensitive.test(file) ||
        /(?:^|\/)(?:config|setup|fixtures?)(?:\/|\.)|\.config\./i.test(file)
      )
        return full('Shared, sensitive or unclassified path', true);
      owners.add(project);
    }

    if (owners.size) {
      const patch = execute('git', [
        ...diff,
        '--unified=0',
        common,
        head,
        '--',
        'packages',
        'apps',
      ]);
      if (
        patch
          .split('\n')
          .some((line) => /^[+-](?![+-]{2})/.test(line) && sensitive.test(line))
      ) {
        return full('Change to authorization or policy code', true);
      }
    }

    const affected = JSON.parse(
      execute('node_modules/.bin/nx', [
        'show',
        'projects',
        '--affected',
        '--base=' + common,
        '--head=' + head,
        '--json',
      ]),
    );
    if (
      !Array.isArray(affected) ||
      !affected.every((name) => typeof name === 'string') ||
      [...owners].some((owner) => !affected.includes(owner))
    ) {
      return full('Nx result does not cover the changed projects');
    }
    if (affected.includes('db') || affected.includes('shared'))
      return full('Shared project affected', true);
    return {
      domains: domains.filter((name) => affected.includes(name)),
      reason: 'Nx affected projects',
      useAffected: true,
    };
  } catch {
    return full('Could not determine the PR scope from Git and Nx');
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const plan = selectIntegration(process.env);
  console.log(
    `Integration groups: ${plan.domains.join(', ') || '(none)'}. ${plan.reason}. db:rls runs separately.`,
  );
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    [
      'projects=' + plan.domains.filter((name) => name !== 'iam').join(','),
      'iam=' + plan.domains.includes('iam'),
      'affected=' + plan.useAffected,
      '',
    ].join('\n'),
  );
}
