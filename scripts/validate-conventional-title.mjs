import { readFileSync } from 'node:fs';

const allowedTypes = [
  'feat',
  'fix',
  'docs',
  'perf',
  'refactor',
  'test',
  'build',
  'ci',
  'chore',
  'revert',
];

const input = process.argv[2];

if (!input) {
  console.error('Thiếu file commit message hoặc tiêu đề cần kiểm tra.');
  process.exit(2);
}

let title;
try {
  title = readFileSync(input, 'utf8').split(/\r?\n/, 1)[0].trim();
} catch {
  // Cho phép gọi tay: npm run lint:commit -- "fix(api): sửa lỗi".
  title = input.trim();
}

const typePattern = allowedTypes.join('|');
const conventionalTitle = new RegExp(
  `^(?:${typePattern})(?:\\([a-z0-9][a-z0-9._/-]*\\))?!?: [^\\s].{0,99}$`,
);

if (conventionalTitle.test(title)) process.exit(0);

console.error(
  `\nCommit/PR title không đúng Conventional Commits:\n  ${title || '(trống)'}\n`,
);
console.error('Định dạng: type(scope): mô tả ngắn');
console.error(`Type hợp lệ: ${allowedTypes.join(', ')}`);
console.error('Ví dụ: feat(orders): add order allocation endpoint\n');
process.exit(1);
