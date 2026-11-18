import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const SHA = /^[0-9a-f]{40}$/;
const SIGNERS = '.github/workflows/local-release-signers';
const gitOptions = {
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'ignore'],
  timeout: 5_000,
};
const git = (...args) => execFileSync('git', args, gitOptions).trim();

export function evidenceMessage(previousSha, treeSha) {
  return `orca-local-ci-v1\nbase ${previousSha}\ntree ${treeSha}`;
}

export function verifyLocalRelease({ mergeSha, previousSha, readGit = git }) {
  if (
    ![mergeSha, previousSha].every(
      (sha) => typeof sha === 'string' && SHA.test(sha),
    )
  ) {
    return false;
  }

  const [treeSha, baseSha, headSha, ...extraParents] = readGit(
    'show',
    '-s',
    '--format=%T %P',
    mergeSha,
    '--',
  ).split(' ');
  if (
    baseSha !== previousSha ||
    !SHA.test(treeSha) ||
    !SHA.test(headSha) ||
    extraParents.length
  ) {
    return false;
  }

  const tagRef = `refs/tags/local-ci/${headSha}`;
  const tagId = readGit('rev-parse', '--verify', `${tagRef}^{tag}`);
  if (!SHA.test(tagId)) return false;

  // Verify and read the same immutable tag object.
  readGit(
    '-c',
    'gpg.format=ssh',
    '-c',
    `gpg.ssh.allowedSignersFile=${SIGNERS}`,
    'verify-tag',
    tagId,
  );
  const tag = readGit('cat-file', 'tag', tagId);
  const separator = tag.indexOf('\n\n');
  if (separator < 0) return false;

  const headers = tag.slice(0, separator).split('\n');
  const signedMessage = tag
    .slice(separator + 2)
    .split('\n-----BEGIN SSH SIGNATURE-----')[0];
  return (
    headers[0] === `object ${headSha}` &&
    headers[1] === 'type commit' &&
    headers[2] === `tag local-ci/${headSha}` &&
    signedMessage === evidenceMessage(previousSha, treeSha)
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  let verified = false;
  if (process.env.GITHUB_EVENT_NAME === 'push') {
    try {
      verified = verifyLocalRelease({
        mergeSha: process.env.GITHUB_SHA,
        previousSha: process.env.PREVIOUS_SHA,
      });
    } catch {
      console.log(
        'No verified local CI signature for this merge. Running the full quality gate.',
      );
    }
  }
  if (verified) console.log('Reusing local CI verified for this merge.');
  appendFileSync(process.env.GITHUB_OUTPUT, `reuse=${verified}\n`);
}
