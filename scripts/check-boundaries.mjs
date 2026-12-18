import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

export const APPROVED_LOCAL_STORAGE_MIGRATION_FILES = new Set(['src/core/auth/tokenStore.ts']);

const GLOBAL_RECEIVERS = new Set(['window', 'globalThis', 'self']);

function toPosix(filePath) {
  return filePath.replaceAll('\\', '/');
}

function stripQueryAndHash(specifier) {
  return specifier.split(/[?#]/, 1)[0];
}

function stripExtension(filePath) {
  return filePath.replace(/\.(?:[cm]?[jt]sx?)$/, '');
}

/**
 * Resolve an internal `@/` alias or relative specifier against a repo-relative
 * POSIX importer path (e.g. `src/features/chat/ChatView.tsx`).
 * Returns `null` for bare external/builtin package specifiers.
 */
export function resolveImportTarget(importerRelPath, specifier) {
  const clean = stripQueryAndHash(specifier);
  if (clean.startsWith('@/')) {
    return path.posix.normalize(`src/${clean.slice(2)}`);
  }
  if (clean.startsWith('./') || clean.startsWith('../') || clean === '.' || clean === '..') {
    const importerDir = path.posix.dirname(toPosix(importerRelPath));
    return path.posix.normalize(path.posix.join(importerDir, clean));
  }
  return null;
}

function getLineCol(sourceFile, node) {
  const { line, character } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  return { line: line + 1, column: character + 1 };
}

function isStringLiteralLike(node) {
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
}

function isImportMetaGlob(expr) {
  return (
    ts.isPropertyAccessExpression(expr) &&
    expr.name.text === 'glob' &&
    ts.isMetaProperty(expr.expression) &&
    expr.expression.keywordToken === ts.SyntaxKind.ImportKeyword &&
    expr.expression.name.text === 'meta'
  );
}

/**
 * Extract static imports, re-exports, type imports (`import('...').Foo`),
 * `import.meta.glob(...)`, and dynamic imports from TS/TSX source.
 * Non-literal dynamic imports are returned with `dynamicNonLiteral: true`.
 */
export function extractImports(sourceText, filePath = 'probe.tsx') {
  const scriptKind = filePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true, scriptKind);
  const imports = [];

  function visit(node) {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      isStringLiteralLike(node.moduleSpecifier)
    ) {
      const pos = getLineCol(sourceFile, node.moduleSpecifier);
      imports.push({ specifier: node.moduleSpecifier.text, ...pos });
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      isStringLiteralLike(node.argument.literal)
    ) {
      const pos = getLineCol(sourceFile, node.argument.literal);
      imports.push({ specifier: node.argument.literal.text, ...pos });
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      node.moduleReference.expression &&
      isStringLiteralLike(node.moduleReference.expression)
    ) {
      const pos = getLineCol(sourceFile, node.moduleReference.expression);
      imports.push({ specifier: node.moduleReference.expression.text, ...pos });
    } else if (ts.isCallExpression(node) && node.arguments.length >= 1) {
      const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require';
      if (isDynamicImport || isRequire) {
        const arg = node.arguments[0];
        const pos = getLineCol(sourceFile, arg);
        if (isStringLiteralLike(arg)) {
          imports.push({ specifier: arg.text, ...pos });
        } else if (isDynamicImport) {
          imports.push({ specifier: null, dynamicNonLiteral: true, ...pos });
        }
      } else if (isImportMetaGlob(node.expression)) {
        const arg = node.arguments[0];
        const candidates = ts.isArrayLiteralExpression(arg) ? arg.elements : [arg];
        for (const item of candidates) {
          const pos = getLineCol(sourceFile, item);
          if (isStringLiteralLike(item)) {
            imports.push({ specifier: item.text.replace(/^!/, ''), ...pos });
          } else {
            imports.push({ specifier: null, dynamicNonLiteral: true, ...pos });
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return imports;
}

function isWebStorageAccessExpr(node, storageName) {
  if (ts.isIdentifier(node) && node.text === storageName) {
    const parent = node.parent;
    if (!parent) return true;
    if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false;
    if (ts.isPropertyAssignment(parent) && parent.name === node) return false;
    if (ts.isPropertySignature(parent) && parent.name === node) return false;
    if (ts.isMethodDeclaration(parent) && parent.name === node) return false;
    if (ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent)) return false;
    if (ts.isTypeReferenceNode(parent) || ts.isInterfaceDeclaration(parent)) return false;
    return true;
  }
  if (
    ts.isPropertyAccessExpression(node) &&
    node.name.text === storageName &&
    ts.isIdentifier(node.expression) &&
    GLOBAL_RECEIVERS.has(node.expression.text)
  ) {
    return true;
  }
  if (
    ts.isElementAccessExpression(node) &&
    ts.isIdentifier(node.expression) &&
    GLOBAL_RECEIVERS.has(node.expression.text) &&
    node.argumentExpression &&
    isStringLiteralLike(node.argumentExpression) &&
    node.argumentExpression.text === storageName
  ) {
    return true;
  }
  return false;
}

function isLocalStorageSetItemExpr(node) {
  if (
    ts.isPropertyAccessExpression(node) &&
    node.name.text === 'setItem' &&
    isWebStorageAccessExpr(node.expression, 'localStorage')
  ) {
    return true;
  }
  if (
    ts.isElementAccessExpression(node) &&
    node.argumentExpression &&
    isStringLiteralLike(node.argumentExpression) &&
    node.argumentExpression.text === 'setItem' &&
    isWebStorageAccessExpr(node.expression, 'localStorage')
  ) {
    return true;
  }
  return false;
}

function isLayerTarget(resolvedTarget, layer) {
  return resolvedTarget === `src/${layer}` || resolvedTarget.startsWith(`src/${layer}/`);
}

function isAllowedPlatformTypeTarget(resolvedTarget) {
  const withoutExt = stripExtension(resolvedTarget);
  return withoutExt === 'src/platforms/types';
}

/** Check architectural boundaries for a single source file (repo-relative path + content). */
export function checkSourceBoundaries(filePath, sourceText) {
  const relFile = toPosix(filePath).replace(/^\.\//, '');
  const violations = [];
  const imports = extractImports(sourceText, relFile);

  const isCore = relFile.startsWith('src/core/');
  const featureMatch = /^src\/features\/([^/]+)\//.exec(relFile);
  const importerFeature = featureMatch ? featureMatch[1] : null;

  for (const imp of imports) {
    if (imp.dynamicNonLiteral) {
      if (isCore || importerFeature) {
        violations.push({
          rule: isCore ? 'core-layer-isolation' : 'feature-slice-isolation',
          file: relFile,
          line: imp.line,
          column: imp.column,
          message: `Non-literal dynamic import/glob is disallowed in ${isCore ? 'src/core/**' : 'src/features/**'} because it cannot be statically verified against module boundaries.`,
        });
      }
      continue;
    }

    const resolvedTarget = resolveImportTarget(relFile, imp.specifier);
    if (!resolvedTarget) continue;

    if (isCore) {
      if (
        isLayerTarget(resolvedTarget, 'ui') ||
        isLayerTarget(resolvedTarget, 'features') ||
        isLayerTarget(resolvedTarget, 'platforms')
      ) {
        violations.push({
          rule: 'core-layer-isolation',
          file: relFile,
          line: imp.line,
          column: imp.column,
          specifier: imp.specifier,
          resolvedTarget,
          message: `src/core/** must not import "${imp.specifier}" (resolves to "${resolvedTarget}"). Core must stay independent of src/ui/**, src/features/**, and src/platforms/**.`,
        });
      }
    }

    if (importerFeature) {
      const targetFeatureMatch = /^src\/features\/([^/]+)(?:\/|$)/.exec(resolvedTarget);
      if (targetFeatureMatch && targetFeatureMatch[1] !== importerFeature) {
        violations.push({
          rule: 'feature-slice-isolation',
          file: relFile,
          line: imp.line,
          column: imp.column,
          specifier: imp.specifier,
          resolvedTarget,
          message: `Feature "${importerFeature}" must not import from sibling feature "${targetFeatureMatch[1]}" via "${imp.specifier}" (resolves to "${resolvedTarget}"). Share via src/core, props, or context.`,
        });
      }

      if (isLayerTarget(resolvedTarget, 'platforms') && !isAllowedPlatformTypeTarget(resolvedTarget)) {
        violations.push({
          rule: 'platform-adapter-boundary',
          file: relFile,
          line: imp.line,
          column: imp.column,
          specifier: imp.specifier,
          resolvedTarget,
          message: `Features must not import concrete platform adapters via "${imp.specifier}" (resolves to "${resolvedTarget}"). Depend only on @/core/platform/types, @/platforms/types, or @/ui/PlatformContext.`,
        });
      }
    }
  }

  // Approved token/web-storage boundary across all of src/** (excluding tests).
  if (relFile.startsWith('src/') && !/\.test\.[cm]?[jt]sx?$/.test(relFile)) {
    const scriptKind = relFile.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const sourceFile = ts.createSourceFile(relFile, sourceText, ts.ScriptTarget.Latest, true, scriptKind);
    const isApprovedMigrationFile = APPROVED_LOCAL_STORAGE_MIGRATION_FILES.has(relFile);

    function visitStorage(node) {
      if (isWebStorageAccessExpr(node, 'sessionStorage')) {
        const pos = getLineCol(sourceFile, node);
        violations.push({
          rule: 'auth-token-storage-boundary',
          file: relFile,
          line: pos.line,
          column: pos.column,
          message: `Direct sessionStorage access is disallowed in src/**. Use chrome.storage.local or chrome.storage.session.`,
        });
        return;
      }
      if (isApprovedMigrationFile) {
        if (isLocalStorageSetItemExpr(node)) {
          const pos = getLineCol(sourceFile, node);
          violations.push({
            rule: 'auth-token-storage-boundary',
            file: relFile,
            line: pos.line,
            column: pos.column,
            message: `${relFile} is approved only for migrating/removing legacy localStorage tokens and must never call localStorage.setItem.`,
          });
          return;
        }
      } else if (isWebStorageAccessExpr(node, 'localStorage')) {
        const pos = getLineCol(sourceFile, node);
        violations.push({
          rule: 'auth-token-storage-boundary',
          file: relFile,
          line: pos.line,
          column: pos.column,
          message: `Direct localStorage access is disallowed in src/**. Store tokens through src/core/auth/tokenStore.ts (chrome.storage.local).`,
        });
        return;
      }
      ts.forEachChild(node, visitStorage);
    }

    visitStorage(sourceFile);
  }

  return violations;
}

function collectSourceFiles(rootDir, currentDir = path.join(rootDir, 'src')) {
  const results = [];
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectSourceFiles(rootDir, fullPath));
    } else if (/\.(?:ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      results.push(fullPath);
    }
  }
  return results;
}

/** Check architectural boundaries across every TS/TSX file under `<rootDir>/src`. */
export function checkDirectoryBoundaries(rootDir) {
  const resolvedRoot = path.resolve(rootDir);
  const files = collectSourceFiles(resolvedRoot).sort();
  const violations = [];

  for (const fullPath of files) {
    const relPath = toPosix(path.relative(resolvedRoot, fullPath));
    const sourceText = readFileSync(fullPath, 'utf8');
    violations.push(...checkSourceBoundaries(relPath, sourceText));
  }

  return { filesChecked: files.length, violations };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const rootDir = process.argv[2] ? path.resolve(process.argv[2]) : process.cwd();
  const { filesChecked, violations } = checkDirectoryBoundaries(rootDir);
  if (violations.length > 0) {
    for (const v of violations) {
      console.error(`${v.file}:${v.line}:${v.column} [${v.rule}] ${v.message}`);
    }
    process.exit(1);
  }
  console.log(`Verified module boundaries across ${filesChecked} source files.`);
}
