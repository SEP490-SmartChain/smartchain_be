import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** Only bundled font assets are public; caller input can never select another local file. */
export function mockConsoleAsset(filename: string): Buffer | null {
  if (
    !/^archivo-(latin|latin-ext|vietnamese)-(400|500|600|700)-normal\.woff2$/.test(
      filename,
    ) &&
    filename !== 'LICENSE-Archivo.txt'
  )
    return null;
  const bases = [
    'assets/fonts',
    'dist/apps/mock3pl/assets/fonts',
    'apps/mock3pl/src/assets/fonts',
    'src/assets/fonts',
  ];
  for (const base of bases) {
    const path = resolve(process.cwd(), base, filename);
    if (existsSync(path)) return readFileSync(path);
  }
  return null;
}
