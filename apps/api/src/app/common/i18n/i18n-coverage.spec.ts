import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { I18N_TRANSLATIONS } from './in-memory-i18n.loader';

type FlatTranslations = Record<string, string>;

function flattenTranslations(
  source: Record<string, unknown>,
  prefix = '',
): FlatTranslations {
  const flattened: FlatTranslations = {};

  for (const [name, value] of Object.entries(source)) {
    const key = prefix.length === 0 ? name : `${prefix}.${name}`;
    if (typeof value === 'object' && value !== null) {
      Object.assign(
        flattened,
        flattenTranslations(value as Record<string, unknown>, key),
      );
    } else {
      flattened[key] = String(value);
    }
  }

  return flattened;
}

function collectUsedKeys(root: string): Set<string> {
  const keys = new Set<string>();

  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory)) {
      if (['dist', 'generated', 'node_modules'].includes(entry)) {
        continue;
      }

      const path = join(directory, entry);
      if (statSync(path).isDirectory()) {
        walk(path);
        continue;
      }

      if (!entry.endsWith('.ts') || entry.endsWith('.spec.ts')) {
        continue;
      }

      const source = readFileSync(path, 'utf8');
      const patterns = [
        /i18n(?:Field)?Message\(\s*'([^']+)'/g,
        /messageKey:\s*'([^']+)'/g,
        /\[HttpStatus\.[A-Z_]+\]:\s*'([^']+)'/g,
      ];

      for (const pattern of patterns) {
        for (const match of source.matchAll(pattern)) {
          const key = match[1];
          if (key !== undefined && /^[a-z]/.test(key)) {
            keys.add(key);
          }
        }
      }
    }
  };

  walk(join(root, 'apps'));
  walk(join(root, 'packages'));

  return keys;
}

describe('i18n translation coverage', () => {
  const workspaceRoot = join(__dirname, '../../../../../..');
  const en = flattenTranslations(
    I18N_TRANSLATIONS['en'] as Record<string, unknown>,
  );
  const vi = flattenTranslations(
    I18N_TRANSLATIONS['vi'] as Record<string, unknown>,
  );
  const usedKeys = collectUsedKeys(workspaceRoot);

  it('finds translation keys so the coverage check cannot pass silently', () => {
    expect(usedKeys.size).toBeGreaterThan(10);
  });

  it('defines every used key in both supported languages', () => {
    expect([...usedKeys].filter((key) => !(key in en)).sort()).toEqual([]);
    expect([...usedKeys].filter((key) => !(key in vi)).sort()).toEqual([]);
  });

  it('keeps the same key set in English and Vietnamese', () => {
    expect(
      Object.keys(en)
        .filter((key) => !(key in vi))
        .sort(),
    ).toEqual([]);
    expect(
      Object.keys(vi)
        .filter((key) => !(key in en))
        .sort(),
    ).toEqual([]);
  });

  it('keeps interpolation placeholders aligned between languages', () => {
    const placeholders = (message: string): string[] =>
      [...message.matchAll(/\{(\w+)\}/g)]
        .map((match) => match[1])
        .filter((value): value is string => value !== undefined)
        .sort();
    const mismatches = Object.keys(en)
      .filter((key) => key in vi)
      .filter(
        (key) =>
          JSON.stringify(placeholders(en[key] ?? '')) !==
          JSON.stringify(placeholders(vi[key] ?? '')),
      );

    expect(mismatches).toEqual([]);
  });
});
