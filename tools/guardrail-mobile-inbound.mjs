#!/usr/bin/env node
import { execSync } from 'node:child_process';
import fs from 'node:fs';

/**
 * Standard V2 Compiler & File Ownership Guardrails
 * 1. Forbids `: any`, `as any`, `Record<string, any>` (TypeScript) or `dynamic` (Dart) in feature directory
 * 2. Verifies required exports (`<PKG_ID>_CONTROLLERS`, `<PKG_ID>_PROVIDERS` or Dart screen/provider exports)
 */
export function enforceGuardrails({
  pkgId,
  featureDir,
  language = 'ts',
  requiredExports = [],
}) {
  if (!fs.existsSync(featureDir)) {
    console.error(
      `❌ [${pkgId}] GUARDRAIL FAILED: Missing featureDir ${featureDir}`,
    );
    process.exit(1);
  }

  const pattern =
    language === 'ts'
      ? '(:\\s*any\\b|\\bas\\s+any\\b|Record<string,\\s*any>)'
      : '(\\bdynamic\\b)';

  const grepOut = execSync(`grep -rnE "${pattern}" "${featureDir}" || true`, {
    encoding: 'utf8',
  });

  if (grepOut.trim()) {
    console.error(
      `❌ [${pkgId}] GUARDRAIL FAILED: Forbidden untyped escape hatch in ${featureDir}:\n${grepOut}`,
    );
    process.exit(1);
  }

  const entryFile =
    language === 'ts' ? `${featureDir}/index.ts` : `${featureDir}/index.dart`;
  if (!fs.existsSync(entryFile)) {
    console.error(
      `❌ [${pkgId}] GUARDRAIL FAILED: Missing module entrypoint ${entryFile}`,
    );
    process.exit(1);
  }

  const entryContent = fs.readFileSync(entryFile, 'utf8');
  for (const symbol of requiredExports) {
    if (!entryContent.includes(symbol)) {
      console.error(
        `❌ [${pkgId}] GUARDRAIL FAILED: ${entryFile} does not export required symbol '${symbol}'`,
      );
      process.exit(1);
    }
  }

  console.log(`✅ [${pkgId}] Guardrails passed for ${featureDir}`);
}
