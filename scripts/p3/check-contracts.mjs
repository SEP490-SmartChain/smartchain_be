/**
 * P3 contract lock — source-derived wire artifacts, canonical fixture catalog,
 * cross-repo checksum and negative checks.
 *
 * Usage (run from the backend repository root):
 *   node scripts/p3/check-contracts.mjs                 # check: stale or invalid -> exit 1
 *   node scripts/p3/check-contracts.mjs --write         # regenerate BE artifacts
 *   node scripts/p3/check-contracts.mjs --write --sync-fe ../smartchain_fe
 *   node scripts/p3/check-contracts.mjs --skip-jest     # wire/fixture/hash checks only
 *
 * Exit codes: 0 PASS, 1 contract/staleness/verification failure, 2 usage error.
 *
 * This script is build/test tooling. It never imports production code into the
 * application graph and never touches a database.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import * as prettier from 'prettier';

const REQUIRE = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../..');
const WIRE_PATH = 'docs/p3/contracts/p3-wire.generated.ts';
const FIXTURES_PATH = 'docs/p3/contracts/canonical-fixtures.json';
const MANIFEST_PATH = 'docs/p3/contracts/manifest.json';
const TSCONFIG_PATH = path.join(HERE, 'tsconfig.json');
const SCHEMA_VERSION = 1;
const FE_WIRE_PATH = 'src/features/inventory/api/p3-wire.generated.ts';
const FE_FIXTURES_PATH = 'tests/fixtures/p3-canonical-contracts.json';

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const argValue = (name) => {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
};
const WRITE = flag('--write');
const SKIP_JEST = flag('--skip-jest');
const SYNC_FE = argValue('--sync-fe');

const failures = [];
const notes = [];
function fail(message) {
  failures.push(message);
  console.error(`FAIL  ${message}`);
}
function pass(message) {
  console.log(`PASS  ${message}`);
}
function note(message) {
  notes.push(message);
  console.log(`INFO  ${message}`);
}

function repoFile(relative) {
  return path.join(REPO_ROOT, relative);
}
function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}
function pascal(value) {
  return value
    .replace(/[-_\s]+(.)?/g, (_, chr) => (chr ? chr.toUpperCase() : ''))
    .replace(/^./, (chr) => chr.toUpperCase());
}
function readJsonIfExists(relative) {
  const full = repoFile(relative);
  if (!existsSync(full)) return undefined;
  return JSON.parse(readFileSync(full, 'utf8'));
}
function compareArtifact(label, relative, expected) {
  const current = existsSync(repoFile(relative))
    ? readFileSync(repoFile(relative), 'utf8')
    : undefined;
  if (current === expected) {
    pass(`${label} artifact current (${relative})`);
    return true;
  }
  if (current === undefined) {
    fail(`${label} artifact missing: ${relative}`);
  } else {
    const currentLines = current.split('\n');
    const expectedLines = expected.split('\n');
    let firstDiff = 0;
    while (
      firstDiff < currentLines.length &&
      firstDiff < expectedLines.length &&
      currentLines[firstDiff] === expectedLines[firstDiff]
    )
      firstDiff += 1;
    fail(
      `${label} artifact is STALE: ${relative} differs at line ${firstDiff + 1} (current ${JSON.stringify(
        currentLines[firstDiff] ?? '<eof>',
      )}, expected ${JSON.stringify(expectedLines[firstDiff] ?? '<eof>')}). Run with --write.`,
    );
  }
  return false;
}
function writeArtifact(relative, content) {
  const full = repoFile(relative);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content);
  pass(`wrote ${relative} (${sha256(content).slice(0, 16)}…)`);
}

// ---------------------------------------------------------------------------
// TypeScript program over the contract source files and their imports.
// ---------------------------------------------------------------------------
const parsedConfig = ts.getParsedCommandLineOfConfigFile(
  TSCONFIG_PATH,
  {},
  {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
      throw new Error(
        ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'),
      );
    },
  },
);
if (!parsedConfig) throw new Error('Unable to parse scripts/p3/tsconfig.json');
const program = ts.createProgram({
  rootNames: parsedConfig.fileNames.filter((file) => existsSync(file)),
  options: { ...parsedConfig.options, noEmit: true },
});
const checker = program.getTypeChecker();

function sourceFileFor(relative) {
  const absolute = repoFile(relative);
  const source = program
    .getSourceFiles()
    .find((file) => path.resolve(file.fileName) === absolute);
  if (!source)
    throw new Error(
      `Contract source file not in TypeScript program: ${relative}`,
    );
  return source;
}

function exportedType(relative, exportName) {
  const source = sourceFileFor(relative);
  const moduleSymbol = checker.getSymbolAtLocation(source);
  if (!moduleSymbol) throw new Error(`No module symbol for ${relative}`);
  const exported = checker
    .getExportsOfModule(moduleSymbol)
    .find((symbol) => symbol.getName() === exportName);
  if (!exported) throw new Error(`Missing export ${exportName} in ${relative}`);
  const alias =
    exported.flags & ts.SymbolFlags.Alias
      ? checker.getAliasedSymbol(exported)
      : exported;
  return checker.getDeclaredTypeOfSymbol(alias);
}

// Runtime constants (P3_CONTRACT_ROOTS / P3_SOURCE_FILES) are simple arrays of
// string literals in the contract module; read them from the AST.
function exportedStringArray(relative, exportName) {
  const source = sourceFileFor(relative);
  const unwrap = (node) => {
    while (
      ts.isAsExpression(node) ||
      ts.isSatisfiesExpression(node) ||
      ts.isParenthesizedExpression(node) ||
      ts.isTypeAssertionExpression(node)
    )
      node = node.expression;
    return node;
  };
  let found;
  const visit = (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === exportName &&
      node.initializer
    ) {
      const initializer = unwrap(node.initializer);
      if (!ts.isArrayLiteralExpression(initializer))
        throw new Error(`${exportName} must be an array literal`);
      found = initializer.elements.map((element) => {
        if (!ts.isStringLiteral(element))
          throw new Error(`${exportName} must be string literals`);
        return element.text;
      });
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (!found) throw new Error(`Cannot read exported array ${exportName}`);
  return found;
}

const sourceFiles = exportedStringArray(
  'scripts/p3/contracts.ts',
  'P3_SOURCE_FILES',
);

// ---------------------------------------------------------------------------
// Source-derived wire serializer.
// ---------------------------------------------------------------------------
const WIRE_FILE = 'scripts/p3/contracts.ts';
const requestType = exportedType(WIRE_FILE, 'P3Requests');
const responseType = exportedType(WIRE_FILE, 'P3Responses');

function propertiesOf(type) {
  return checker.getPropertiesOfType(type);
}
function symbolAt(symbol) {
  const declaration =
    symbol.valueDeclaration ??
    (symbol.declarations && symbol.declarations[0]) ??
    undefined;
  if (!declaration) return checker.getTypeOfSymbol(symbol);
  return checker.getTypeOfSymbolAtLocation(symbol, declaration);
}
function propertyOfName(type, name) {
  const property = propertiesOf(type).find((p) => p.getName() === name);
  if (!property) throw new Error(`Missing property ${name}`);
  return symbolAt(property);
}
function literalText(value) {
  if (typeof value === 'string')
    return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
  return String(value);
}
function isArrayLike(type) {
  const symbolName = type.getSymbol()?.getName();
  return (
    type.objectFlags !== undefined &&
    (type.objectFlags & ts.ObjectFlags.Reference) !== 0 &&
    checker.getTypeArguments(type).length === 1 &&
    (symbolName === 'Array' || symbolName === 'ReadonlyArray')
  );
}
function arrayItemType(type) {
  return checker.getTypeArguments(type)[0];
}
function nullishConstituents(type) {
  if ((type.flags & ts.TypeFlags.Union) === 0) {
    return {
      members: [type],
      nullable: (type.flags & ts.TypeFlags.Null) !== 0,
      optionalish: (type.flags & ts.TypeFlags.Undefined) !== 0,
    };
  }
  const members = type.types;
  return {
    members: members.filter(
      (member) =>
        (member.flags & ts.TypeFlags.Null) === 0 &&
        (member.flags & ts.TypeFlags.Undefined) === 0,
    ),
    nullable: members.some(
      (member) => (member.flags & ts.TypeFlags.Null) !== 0,
    ),
    optionalish: members.some(
      (member) => (member.flags & ts.TypeFlags.Undefined) !== 0,
    ),
  };
}
function literalUnionValues(members) {
  if (
    members.every(
      (member) =>
        (member.flags & ts.TypeFlags.StringLiteral) !== 0 ||
        (member.flags & ts.TypeFlags.NumberLiteral) !== 0,
    )
  ) {
    return members.map((member) => member.value);
  }
  return undefined;
}

const interfaces = new Map();
const manifestTypes = new Map();
const pathNames = new Map();
const currentTraversal = new Map();

function interfaceName(pathName) {
  const existing = pathNames.get(pathName);
  if (existing) return existing;
  let name = pascal(pathName);
  let suffix = 2;
  while (interfaces.has(name) || manifestTypes.has(name)) {
    name = `${pascal(pathName)}${suffix}`;
    suffix += 1;
  }
  pathNames.set(pathName, name);
  return name;
}

function isRecordType(type) {
  return type.getSymbol()?.getName() === 'Record';
}
function isDateType(type) {
  return type.getSymbol()?.getName() === 'Date';
}
/** Node 22+ types `crypto.randomUUID()` as a UUID template literal. */
function isUuidTemplate(type) {
  return (
    (type.flags & ts.TypeFlags.TemplateLiteral) !== 0 &&
    checker.typeToString(type) ===
      '`${string}-${string}-${string}-${string}-${string}`'
  );
}
function isTemplateLiteral(type) {
  return (type.flags & ts.TypeFlags.TemplateLiteral) !== 0;
}
function indexSignatureOf(type) {
  return (
    checker.getIndexTypeOfType(type, ts.IndexKind.String) ??
    checker.getIndexTypeOfType(type, ts.IndexKind.Number)
  );
}
function isBooleanLiteralUnion(members) {
  return (
    members.length > 0 &&
    members.every(
      (member) => (member.flags & ts.TypeFlags.BooleanLiteral) !== 0,
    )
  );
}
function fieldManifest(type, pathName) {
  const { members, nullable } = nullishConstituents(type);
  if (members.length === 0) return { kind: 'null', nullable: true };
  if (members.length === 1) {
    const only = members[0];
    const literals = literalUnionValues([only]);
    if (literals !== undefined) {
      return {
        kind:
          (only.flags & ts.TypeFlags.NumberLiteral) !== 0 ? 'number' : 'string',
        enum: literals,
        nullable,
      };
    }
    if (isDateType(only)) return { kind: 'string', nullable };
    if (isTemplateLiteral(only))
      return {
        kind: 'string',
        ...(isUuidTemplate(only) ? { format: 'uuid' } : {}),
        nullable,
      };
    if (isRecordType(only)) {
      const args = checker.getTypeArguments(only);
      return {
        kind: 'map',
        values:
          args.length === 2
            ? fieldManifest(args[1], `${pathName}Value`)
            : { kind: 'string' },
        nullable,
      };
    }
    if ((only.flags & ts.TypeFlags.String) !== 0)
      return { kind: 'string', nullable };
    if ((only.flags & ts.TypeFlags.Number) !== 0)
      return { kind: 'number', nullable };
    if ((only.flags & ts.TypeFlags.Boolean) !== 0)
      return { kind: 'boolean', nullable };
    if ((only.flags & ts.TypeFlags.BooleanLiteral) !== 0)
      return {
        kind: 'boolean',
        enum: [only.intrinsicName === 'true'],
        nullable,
      };
    if (isArrayLike(only)) {
      return {
        kind: 'array',
        items: fieldManifest(arrayItemType(only), `${pathName}Item`),
        nullable,
      };
    }
    if ((only.flags & ts.TypeFlags.Object) !== 0) {
      const index = indexSignatureOf(only);
      if (index && propertiesOf(only).length === 0)
        return {
          kind: 'map',
          values: fieldManifest(index, `${pathName}Value`),
          nullable,
        };
      return {
        kind: 'object',
        ref: serializeObject(only, pathName),
        nullable,
      };
    }
  }
  if (isBooleanLiteralUnion(members))
    return {
      kind: 'boolean',
      enum: members.map((member) => member.intrinsicName === 'true'),
      nullable,
    };
  const literals = literalUnionValues(members);
  if (literals !== undefined)
    return {
      kind:
        (members[0].flags & ts.TypeFlags.NumberLiteral) !== 0
          ? 'number'
          : 'string',
      enum: literals,
      nullable,
    };
  return {
    kind: 'union',
    of: members.map((member, index) =>
      fieldManifest(member, `${pathName}Member${index + 1}`),
    ),
    nullable,
  };
}

function typeText(type, pathName) {
  const { members, nullable } = nullishConstituents(type);
  const nullableSuffix = nullable ? ['null'] : [];
  if (members.length === 0)
    return ['null', ...nullableSuffix.slice(1)].join(' | ');
  if (isBooleanLiteralUnion(members)) return 'boolean';
  const parts = members.map((member) => {
    const literals = literalUnionValues([member]);
    if (literals !== undefined) return literalText(literals[0]);
    if ((member.flags & ts.TypeFlags.String) !== 0) return 'string';
    if (isTemplateLiteral(member)) return 'string';
    if ((member.flags & ts.TypeFlags.Number) !== 0) return 'number';
    if ((member.flags & ts.TypeFlags.BigInt) !== 0) return 'number';
    if ((member.flags & ts.TypeFlags.Boolean) !== 0) return 'boolean';
    if ((member.flags & ts.TypeFlags.BooleanLiteral) !== 0)
      return member.intrinsicName;
    if ((member.flags & ts.TypeFlags.Any) !== 0)
      throw new Error(`any is not allowed in P3 wire contract at ${pathName}`);
    if ((member.flags & ts.TypeFlags.Unknown) !== 0)
      throw new Error(
        `unknown is not allowed in P3 wire contract at ${pathName}`,
      );
    if (isArrayLike(member))
      return `${typeText(arrayItemType(member), `${pathName}Item`)}[]`;
    if ((member.flags & ts.TypeFlags.Object) !== 0) {
      const index = indexSignatureOf(member);
      if (index && propertiesOf(member).length === 0)
        return `{ [key: string]: ${typeText(index, `${pathName}Value`)} }`;
      return serializeObject(member, pathName);
    }
    throw new Error(
      `Unsupported wire type at ${pathName}: flags=${member.flags} kind=${ts.TypeFlags[member.flags] ?? member.flags} text=${checker.typeToString(member)} symbol=${member.aliasSymbol?.getName?.() ?? member.symbol?.getName?.() ?? '<none>'}`,
    );
  });
  return [...new Set([...parts, ...nullableSuffix])].join(' | ');
}

function serializeObject(type, pathName) {
  const symbol = type.getSymbol();
  if (symbol?.getName() === 'Date') return 'string';
  if (symbol?.getName() === 'Record') {
    const args = checker.getTypeArguments(type);
    if (args.length === 2)
      return `{ [key: string]: ${typeText(args[1], `${pathName}Value`)} }`;
    return '{ [key: string]: string }';
  }
  if (currentTraversal.has(type.id)) return currentTraversal.get(type.id);
  const index = indexSignatureOf(type);
  if (index && propertiesOf(type).length === 0)
    return `{ [key: string]: ${typeText(index, `${pathName}Value`)} }`;
  const name = interfaceName(pathName);
  currentTraversal.set(type.id, name);
  const fields = [];
  const manifestFields = {};
  for (const property of propertiesOf(type)) {
    const propertyName = property.getName();
    const propertyType = symbolAt(property);
    // Optional keys follow the source declaration and its inferred union: a
    // projection expression like `rows[49]?.id` may yield undefined, which JSON
    // serialization omits, so the frozen wire contract stays conservative.
    const optional =
      (property.flags & ts.SymbolFlags.Optional) !== 0 ||
      nullishConstituents(propertyType).optionalish;
    const childPath = `${name}${pascal(propertyName)}`;
    const rendered = typeText(propertyType, childPath);
    fields.push(`  ${propertyName}${optional ? '?' : ''}: ${rendered};`);
    manifestFields[propertyName] = {
      ...fieldManifest(propertyType, childPath),
      optional,
    };
  }
  interfaces.set(name, fields);
  manifestTypes.set(name, { fields: manifestFields });
  currentTraversal.delete(type.id);
  return name;
}

function rootFields(mapType) {
  return propertiesOf(mapType).map((property) => {
    const name = property.getName();
    const type = symbolAt(property);
    const suffix = mapType === requestType ? 'Input' : 'View';
    return { name, type, rootName: `${pascal(name)}${suffix}` };
  });
}

const requestFields = rootFields(requestType);
const responseFields = rootFields(responseType);
for (const field of [...requestFields, ...responseFields]) {
  field.typeName = serializeObject(field.type, field.rootName);
}

const wireManifest = {
  schemaVersion: SCHEMA_VERSION,
  roots: {
    requests: Object.fromEntries(
      requestFields.map((field) => [field.name, field.typeName]),
    ),
    responses: Object.fromEntries(
      responseFields.map((field) => [field.name, field.typeName]),
    ),
  },
  types: Object.fromEntries(
    [...manifestTypes.entries()].sort(([a], [b]) => a.localeCompare(b)),
  ),
};

const interfaceOrder = [
  ...new Set([
    ...requestFields.map((field) => field.typeName),
    ...responseFields.map((field) => field.typeName),
  ]),
];
const allInterfaceNames = [...interfaces.keys()];
// Emit every nested interface before its parent: collect declaration order from
// the recursive serializer, then keep only stable, unique names.
const orderedNames = [...new Set([...allInterfaceNames, ...interfaceOrder])];

function generatedSource(sourceSha) {
  const lines = [];
  lines.push('/**');
  lines.push(
    ' * AUTO-GENERATED by `node scripts/p3/check-contracts.mjs --write`. DO NOT EDIT.',
  );
  lines.push(
    ` * P3 wire contract schema v${SCHEMA_VERSION}; source SHA ${sourceSha}.`,
  );
  lines.push(' *');
  lines.push(
    ' * Request types are derived from @orca/inventory DTO classes; response types',
  );
  lines.push(
    ' * are derived from the actual Nest controller projections. Shared by BE and FE',
  );
  lines.push(
    ' * contract tests; regenerated from source, never hand-edited in either repo.',
  );
  lines.push(' */');
  for (const name of orderedNames) {
    const fields = interfaces.get(name);
    if (!fields) continue;
    lines.push(`export interface ${name} {`);
    lines.push(...fields);
    lines.push('}');
  }
  lines.push('export interface P3WireRequests {');
  for (const field of requestFields)
    lines.push(`  ${field.name}: ${field.typeName};`);
  lines.push('}');
  lines.push('export interface P3WireResponses {');
  for (const field of responseFields)
    lines.push(`  ${field.name}: ${field.typeName};`);
  lines.push('}');
  const emittedManifest = {
    schemaVersion: SCHEMA_VERSION,
    sourceSha,
    roots: wireManifest.roots,
    types: wireManifest.types,
  };
  lines.push(
    'export const P3_WIRE = ' +
      JSON.stringify(emittedManifest, null, 2) +
      ' as const;',
  );
  lines.push('');
  return lines.join('\n');
}

async function formatWire(text) {
  return prettier.format(text, {
    parser: 'typescript',
    singleQuote: true,
    endOfLine: 'lf',
  });
}

function sourceDigest() {
  const hash = createHash('sha256');
  const entries = [];
  for (const relative of [...sourceFiles].sort()) {
    const content = readFileSync(repoFile(relative), 'utf8');
    hash.update(`${relative}\n`);
    hash.update(content);
    hash.update('\n');
    entries.push({ path: relative, sha256: sha256(content) });
  }
  return { sourceSha: hash.digest('hex'), sources: entries };
}

// ---------------------------------------------------------------------------
// Canonical fixtures: execute the runtime-free TS modules in a scratch dir.
// ---------------------------------------------------------------------------
function transpileModuleTo(relative, outputDir) {
  const source = readFileSync(repoFile(relative), 'utf8');
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
      isolatedModules: true,
    },
    fileName: relative,
  });
  const full = path.join(
    outputDir,
    path.basename(relative).replace(/\.ts$/, '.js'),
  );
  writeFileSync(full, transpiled.outputText);
  return full;
}
function loadFixtures() {
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'orca-p3-contracts-'));
  try {
    transpileModuleTo('scripts/p3/contracts.ts', scratch);
    transpileModuleTo('scripts/p3/contract-fixtures.ts', scratch);
    const requireFromScratch = createRequire(path.join(scratch, 'index.js'));
    const fixtureModule = requireFromScratch(
      path.join(scratch, 'contract-fixtures.js'),
    );
    if (typeof fixtureModule.canonicalFixtures !== 'function')
      throw new Error('contract-fixtures.ts must export canonicalFixtures()');
    return fixtureModule.canonicalFixtures();
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
async function stableJson(value) {
  return prettier.format(JSON.stringify(value), {
    parser: 'json',
    tabWidth: 2,
    endOfLine: 'lf',
  });
}

async function main() {
  const { sourceSha, sources } = sourceDigest();
  const rawWire = generatedSource(sourceSha);
  const wireText = await formatWire(rawWire);
  const wireSha = sha256(wireText);

  let fixtures;
  let fixturesText;
  let fixturesSha;
  try {
    fixtures = loadFixtures();
    fixturesText = await stableJson({
      schemaVersion: SCHEMA_VERSION,
      sourceSha,
      wireSha,
      requests: fixtures.requests,
      responses: fixtures.responses,
      privacy: fixtures.privacy,
    });
    fixturesSha = sha256(fixturesText);
  } catch (error) {
    fail(`cannot build canonical fixtures: ${error.message}`);
  }

  const manifestText = await stableJson({
    schemaVersion: SCHEMA_VERSION,
    generatedBy: 'scripts/p3/check-contracts.mjs',
    endpointCount: {
      requests: requestFields.length,
      responses: responseFields.length,
      wireInterfaces: orderedNames.length,
    },
    sourceSha,
    wireSha,
    fixturesSha,
    files: {
      [WIRE_PATH]: wireSha,
      [FIXTURES_PATH]: fixturesSha,
    },
    sources,
  });

  if (WRITE) {
    writeArtifact(WIRE_PATH, wireText);
    if (fixturesText) writeArtifact(FIXTURES_PATH, fixturesText);
    writeArtifact(MANIFEST_PATH, manifestText);
    if (SYNC_FE) {
      const feRoot = path.resolve(REPO_ROOT, SYNC_FE);
      if (!existsSync(feRoot))
        throw new Error(`--sync-fe target does not exist: ${feRoot}`);
      for (const [target, content] of [
        [FE_WIRE_PATH, wireText],
        [FE_FIXTURES_PATH, fixturesText],
      ]) {
        if (!content) continue;
        const full = path.join(feRoot, target);
        mkdirSync(path.dirname(full), { recursive: true });
        writeFileSync(full, content);
        pass(`synced ${target} -> ${feRoot}`);
      }
    }
  } else {
    compareArtifact('wire', WIRE_PATH, wireText);
    if (fixturesText) compareArtifact('fixtures', FIXTURES_PATH, fixturesText);
    compareArtifact('manifest', MANIFEST_PATH, manifestText);
  }

  if (SYNC_FE && !WRITE) {
    const feRoot = path.resolve(REPO_ROOT, SYNC_FE);
    for (const [target, content] of [
      [FE_WIRE_PATH, wireText],
      [FE_FIXTURES_PATH, fixturesText],
    ]) {
      if (!content) continue;
      const full = path.join(feRoot, target);
      const current = existsSync(full) ? readFileSync(full, 'utf8') : undefined;
      if (current !== content) fail(`FE contract copy drift: ${target}`);
      else pass(`FE contract copy current: ${target}`);
    }
  }

  // Negative check: tampered source must never hash-match the frozen artifact.
  const tampered = wireText.replace(
    'operationId: string;',
    'operationId: number;',
  );
  if (tampered === wireText)
    fail('negative digest check unavailable: operationId field not found');
  else if (sha256(tampered) === wireSha)
    fail(
      'negative digest check failed: tampered wire text matched frozen hash',
    );
  else pass('negative digest check: tampered wire text rejected');

  if (!SKIP_JEST) {
    try {
      execFileSync(
        process.execPath,
        [
          path.join(REPO_ROOT, 'node_modules/typescript/bin/tsc'),
          '-p',
          TSCONFIG_PATH,
          '--noEmit',
        ],
        {
          cwd: REPO_ROOT,
          stdio: 'inherit',
        },
      );
      pass('typecheck: scripts/p3/tsconfig.json');
    } catch {
      fail('typecheck failed for scripts/p3 (see diagnostics above)');
    }
    try {
      const jestConfig = {
        rootDir: REPO_ROOT,
        testEnvironment: 'node',
        roots: [
          '<rootDir>/scripts/p3',
          '<rootDir>/packages',
          '<rootDir>/node_modules',
        ],
        modulePathIgnorePatterns: ['<rootDir>/dist', '<rootDir>/.nx'],
        transformIgnorePatterns: [
          'node_modules/(?!.*(@nestjs/bullmq|@nestjs/bull-shared))',
        ],
        testMatch: ['<rootDir>/scripts/p3/contracts.spec.ts'],
        moduleFileExtensions: ['ts', 'js', 'json'],
        moduleNameMapper: {
          '^@orca/([a-z-]+)$': '<rootDir>/packages/$1/src/index.ts',
        },
        transform: {
          '^.+\\.[tj]s$': [
            'ts-jest',
            {
              tsconfig: {
                isolatedModules: true,
                module: 'commonjs',
                moduleResolution: 'node',
                ignoreDeprecations: '6.0',
                target: 'ES2022',
                esModuleInterop: true,
                experimentalDecorators: true,
                emitDecoratorMetadata: true,
                resolveJsonModule: true,
                skipLibCheck: true,
              },
            },
          ],
        },
      };
      execFileSync(
        process.execPath,
        [
          path.join(REPO_ROOT, 'node_modules/jest/bin/jest.js'),
          '--config',
          JSON.stringify(jestConfig),
          '--runInBand',
          '--ci',
        ],
        { cwd: REPO_ROOT, stdio: 'inherit' },
      );
      pass('runtime fixture/DTO contract spec');
    } catch {
      fail('contracts.spec.ts failed (see Jest output above)');
    }
  }

  const endpoints = requestFields.length + responseFields.length;
  if (failures.length > 0) {
    console.error(
      `\nP3 CONTRACTS: FAIL (${failures.length} failure(s); ${endpoints} endpoints, ${orderedNames.length} wire types)`,
    );
    process.exitCode = 1;
    return;
  }
  console.log(
    `\nP3 CONTRACTS: PASS (${endpoints} endpoints, ${orderedNames.length} wire types, source ${sourceSha.slice(0, 12)}…, wire ${wireSha.slice(0, 12)}…)`,
  );
  for (const message of notes) console.log(`INFO  ${message}`);
}

main().catch((error) => {
  console.error(`P3 CONTRACTS: ERROR ${error.stack ?? error.message}`);
  process.exitCode = 1;
});
