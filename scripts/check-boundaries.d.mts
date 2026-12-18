export type BoundaryRuleId =
  | 'core-layer-isolation'
  | 'feature-slice-isolation'
  | 'platform-adapter-boundary'
  | 'auth-token-storage-boundary';

export interface BoundaryViolation {
  rule: BoundaryRuleId;
  file: string;
  line: number;
  column: number;
  specifier?: string;
  resolvedTarget?: string;
  message: string;
}

export interface ExtractedImport {
  specifier: string;
  line: number;
  column: number;
}

export interface DirectoryBoundaryReport {
  filesChecked: number;
  violations: BoundaryViolation[];
}

export declare const APPROVED_LOCAL_STORAGE_MIGRATION_FILES: ReadonlySet<string>;
export declare function resolveImportTarget(importerRelPath: string, specifier: string): string | null;
export declare function extractImports(sourceText: string, filePath?: string): ExtractedImport[];
export declare function checkSourceBoundaries(filePath: string, sourceText: string): BoundaryViolation[];
export declare function checkDirectoryBoundaries(rootDir: string): DirectoryBoundaryReport;
