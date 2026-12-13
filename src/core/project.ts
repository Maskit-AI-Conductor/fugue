/**
 * Project management — .fugue/ directory operations (v3 hardened).
 */

import fs from 'node:fs';
import path from 'node:path';
import { loadYaml, saveYaml, writeFileAtomic } from '../utils/yaml.js';
import {
  SchemaValidationError,
  validateKickoffData,
  assertKickoffData,
  validateTaskDataV3,
  assertTaskDataV3,
  validateRulePatchData,
  assertRulePatchData,
  validateReqSpec,
  assertReqSpec,
  validateUnknownData,
  assertUnknownData,
  CASE_KINDS,
  PROOF_TYPES,
  VERIFIER_AUTHORITIES,
  VERIFICATION_CONFIDENCES,
  UNKNOWN_STATUSES,
  UNKNOWN_SEVERITIES,
  UNKNOWN_DISPOSITIONS,
  type ValidationResult,
  type ValidateOptions,
  type KickoffData,
  type IntakeMode,
  type ServiceTrack,
  type MissingAssetStatus,
  type MissingClientAsset,
  type WbsMilestone,
  type TaskStatusV3,
  type OriginZone,
  type TechFeasibility,
  type TechFeasibilityOption,
  type ImplOutline,
  type LockedUiAction,
  type HumanSignatureRecord,
  type TaskHumanSignatures,
  type MatoriHandoff,
  type VerificationReport,
  type RulePatchData,
  type AppliedRulePatch,
  type RootCauseStage,
  type RulePatchTargetType,
  type CaseKind,
  type ProofType,
  type VerifierAuthority,
  type VerificationConfidence,
  type ReqDepthLevel,
  type ReqClauseL5,
  type ReqClauseL4,
  type ReqVerificationPolicy,
  type UnknownStatus,
  type UnknownSeverity,
  type UnknownDisposition,
  type RecommendedProbe,
  type UnknownResolution,
  type UnknownData,
  type ExternalRef,
  type OkfPillar,
  type OkfConfig,
  type OkfProgramEntity,
  type OkfScreenEntity,
  type OkfTestcaseEntity,
  type GovernanceConfig,
  type GovernanceGatePolicy,
  type GovernanceTrackPolicy,
  type GovernanceVerifier,
  OKF_PILLARS,
  OKF_ENTITY_PATTERNS,
  classifyOkfPillar,
  isOkfEntityId,
  validateOkfProgramEntity,
} from './schema-v3.js';
import { writeCompiledMatrixMarkdown, rebuildMatrixFromSpecs } from './matrix.js';

export {
  SchemaValidationError,
  validateKickoffData,
  assertKickoffData,
  validateTaskDataV3,
  assertTaskDataV3,
  validateRulePatchData,
  assertRulePatchData,
  validateReqSpec,
  assertReqSpec,
  validateUnknownData,
  assertUnknownData,
  CASE_KINDS,
  PROOF_TYPES,
  VERIFIER_AUTHORITIES,
  VERIFICATION_CONFIDENCES,
  UNKNOWN_STATUSES,
  UNKNOWN_SEVERITIES,
  UNKNOWN_DISPOSITIONS,
  rebuildMatrixFromSpecs,
  type ValidationResult,
  type ValidateOptions,
  type KickoffData,
  type IntakeMode,
  type ServiceTrack,
  type MissingAssetStatus,
  type MissingClientAsset,
  type WbsMilestone,
  type OriginZone,
  type TechFeasibility,
  type TechFeasibilityOption,
  type ImplOutline,
  type LockedUiAction,
  type HumanSignatureRecord,
  type TaskHumanSignatures,
  type MatoriHandoff,
  type VerificationReport,
  type RulePatchData,
  type AppliedRulePatch,
  type RootCauseStage,
  type RulePatchTargetType,
  type CaseKind,
  type ProofType,
  type VerifierAuthority,
  type VerificationConfidence,
  type ReqDepthLevel,
  type ReqClauseL5,
  type ReqClauseL4,
  type ReqVerificationPolicy,
  type UnknownStatus,
  type UnknownSeverity,
  type UnknownDisposition,
  type RecommendedProbe,
  type UnknownResolution,
  type UnknownData,
  type ExternalRef,
  type OkfPillar,
  type OkfConfig,
  type OkfProgramEntity,
  type OkfScreenEntity,
  type OkfTestcaseEntity,
  type GovernanceConfig,
  type GovernanceGatePolicy,
  type GovernanceTrackPolicy,
  type GovernanceVerifier,
  OKF_PILLARS,
  OKF_ENTITY_PATTERNS,
  classifyOkfPillar,
  isOkfEntityId,
  validateOkfProgramEntity,
};

export const FUGUE_DIR = '.fugue';
export const CONFIG_FILE = 'config.yaml';
export const MODELS_FILE = 'models.yaml';
export const KICKOFF_FILE = 'kickoff.yaml';

export const SUBDIRS = [
  'specs',
  'staging',
  'matrix',
  'tests',
  'agents',
  'logs',
  'reports',
  'plans',
  'policies',
  'changes',
  'tasks',
  'workflows',
  'unknowns',
];

export interface CorruptedYamlDiagnostic {
  file: string;
  path: string;
  error: string;
}

export interface GenerationConfig {
  req_naming?: {
    pattern?: string;  // "REQ-{area}-{seq:03d}"
    areas?: Record<string, string>;  // { PUB: "Public", ADM: "Admin", ... }
  };
  limits?: {
    max_draft_per_confirmed?: number;  // default 5
    max_total_draft?: number;          // default 200
  };
  priority_rules?: {
    max_high_ratio?: number;  // default 0.30
  };
  test_generation?: {
    enabled?: boolean;          // default true
    min_tc_per_req?: number;    // default 1
    tc_naming?: string;         // "{req_id}-TC-{seq:02d}"
  };
  code_ref_validation?: {
    enabled?: boolean;
    must_exist?: boolean;
    exclude_globs?: string[];
  };
}

export interface FugueConfig {
  version: number;
  project_name: string;
  conductor?: string;
  conductor_name?: string;
  scan: {
    include: string[];
    exclude: string[];
  };
  plan?: {
    source?: string;
    imported_at?: string;
    original_path?: string;
  };
  generation?: GenerationConfig;
  progressive_detail?: ProgressiveDetailConfig;
  okf?: OkfConfig;
  governance?: GovernanceConfig;
  code_ref_validation?: {
    enabled?: boolean;
    must_exist?: boolean;
    exclude_globs?: string[];
  };
  created: string;
  [key: string]: unknown;
}

export const CORE_NON_CODE_EXCLUDE_GLOBS = [
  '.fugue/**',
  '**/.fugue/**',
  'node_modules/**',
  '**/node_modules/**',
  'dist/**',
  '**/dist/**',
  '**/*.md',
  '*.md',
] as const;

export function isOkfEnabled(config: FugueConfig | null | undefined): boolean {
  return config?.okf?.enabled === true;
}

export function resolveOkfSpecsDir(fuguePath: string, config?: FugueConfig | null): string {
  const projectRoot = path.dirname(fuguePath);
  const rel = config?.okf?.specs_dir ?? config?.okf?.root ?? 'specs';
  return path.isAbsolute(rel) ? rel : path.resolve(projectRoot, rel);
}

export function resolveOkfCachePath(fuguePath: string, config?: FugueConfig | null): string {
  const projectRoot = path.dirname(fuguePath);
  const rel = config?.okf?.cache_path ?? '.fugue/graph-cache.json';
  return path.isAbsolute(rel) ? rel : path.resolve(projectRoot, rel);
}

export function getCodeRefExcludeGlobs(config?: FugueConfig | null): string[] {
  const globs = new Set<string>(CORE_NON_CODE_EXCLUDE_GLOBS);
  for (const g of config?.scan?.exclude ?? []) {
    if (typeof g === 'string' && g.trim()) globs.add(g.trim());
  }
  for (const g of config?.code_ref_validation?.exclude_globs ?? []) {
    if (typeof g === 'string' && g.trim()) globs.add(g.trim());
  }
  for (const g of config?.generation?.code_ref_validation?.exclude_globs ?? []) {
    if (typeof g === 'string' && g.trim()) globs.add(g.trim());
  }
  return [...globs];
}

export interface ProgressiveDetailConfig {
  l2_threshold: number;   // code_refs count to suggest L2 (default: 5)
  l3_threshold: number;   // code_refs count to suggest L3 (default: 10)
  l3_cross_ref: number;   // REQs sharing same file to suggest L3 (default: 3)
}

export interface ModelsRegistry {
  version: number;
  models: ModelEntry[];
}

export interface ModelEntry {
  name: string;
  provider: string;
  model: string;
  endpoint?: string;
  api_key?: string;
  env_var?: string;
  subscription?: boolean;
  added_at: string;
}

export const DEFAULT_CONFIG: FugueConfig = {
  version: 2,
  project_name: '',
  scan: {
    include: [
      '**/*.py', '**/*.ts', '**/*.tsx', '**/*.js', '**/*.jsx',
      '**/*.go', '**/*.rs', '**/*.java', '**/*.kt',
    ],
    exclude: [
      '**/node_modules/**', '**/.venv/**', '**/venv/**',
      '**/dist/**', '**/build/**', '**/__pycache__/**',
      '**/.fugue/**', '**/.git/**',
    ],
  },
  created: '',
};

const GITIGNORE_CONTENT = `# fugue credentials — never commit API keys
models.yaml
.credentials/
`;

/**
 * Walk up from start to find .fugue/ directory.
 */
export function findProjectRoot(start?: string): string | null {
  let current = start ?? process.cwd();
  const { root } = path.parse(current);

  while (true) {
    if (fs.existsSync(path.join(current, FUGUE_DIR))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current || parent === root) {
      if (fs.existsSync(path.join(root, FUGUE_DIR))) {
        return root;
      }
      return null;
    }
    current = parent;
  }
}

/**
 * Get .fugue/ path if project exists.
 */
export function getFugueDir(start?: string): string | null {
  const root = findProjectRoot(start);
  return root ? path.join(root, FUGUE_DIR) : null;
}

/**
 * Require .fugue/ to exist, or throw.
 */
export function requireFugueDir(start?: string): string {
  const dir = getFugueDir(start);
  if (!dir) {
    throw new Error('Not a fugue project. Run `fugue init` first.');
  }
  return dir;
}

/**
 * Initialize .fugue/ directory with default structure.
 */
export function initProject(rootPath?: string, force = false): string {
  const root = rootPath ?? process.cwd();
  const fuguePath = path.join(root, FUGUE_DIR);

  if (fs.existsSync(fuguePath) && !force) {
    throw new Error(`.fugue/ already exists at ${root}`);
  }

  fs.mkdirSync(fuguePath, { recursive: true });
  for (const subdir of SUBDIRS) {
    fs.mkdirSync(path.join(fuguePath, subdir), { recursive: true });
  }

  const config: FugueConfig = {
    ...DEFAULT_CONFIG,
    project_name: path.basename(root),
    created: new Date().toISOString(),
  };
  saveConfig(fuguePath, config);

  const modelsRegistry: ModelsRegistry = {
    version: 1,
    models: [],
  };
  saveModels(fuguePath, modelsRegistry);

  writeFileAtomic(path.join(fuguePath, '.gitignore'), GITIGNORE_CONTENT);

  return fuguePath;
}

// --- Config ---

export function loadConfig(fuguePath: string): FugueConfig {
  const configPath = path.join(fuguePath, CONFIG_FILE);
  try {
    return loadYaml<FugueConfig>(configPath) ?? { ...DEFAULT_CONFIG };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export function saveConfig(fuguePath: string, config: FugueConfig): void {
  saveYaml(path.join(fuguePath, CONFIG_FILE), config);
}

// --- Kickoff (.fugue/kickoff.yaml) ---

export function loadKickoff(fuguePath: string): KickoffData | null {
  const kickoffPath = path.join(fuguePath, KICKOFF_FILE);
  if (!fs.existsSync(kickoffPath)) return null;
  const loaded = loadYaml<KickoffData>(kickoffPath);
  if (!loaded || typeof loaded !== 'object' || Array.isArray(loaded)) return null;
  return loaded;
}

export function saveKickoff(fuguePath: string, kickoff: KickoffData): void {
  assertKickoffData(kickoff);
  saveYaml(path.join(fuguePath, KICKOFF_FILE), kickoff);
}

// --- Models ---

export function loadModels(fuguePath: string): ModelsRegistry {
  const modelsPath = path.join(fuguePath, MODELS_FILE);
  try {
    return loadYaml<ModelsRegistry>(modelsPath) ?? { version: 1, models: [] };
  } catch {
    return { version: 1, models: [] };
  }
}

export function saveModels(fuguePath: string, registry: ModelsRegistry): void {
  const safeRegistry: ModelsRegistry = {
    ...registry,
    models: registry.models.map((m) => {
      const entry = { ...m };
      if (entry.api_key && entry.api_key.length > 8) {
        entry.api_key = entry.api_key.slice(0, 4) + '...' + entry.api_key.slice(-4);
      }
      return entry;
    }),
  };
  saveYaml(path.join(fuguePath, MODELS_FILE), safeRegistry);
}

/**
 * Save models WITHOUT redacting keys (for internal use).
 */
export function saveModelsRaw(fuguePath: string, registry: ModelsRegistry): void {
  saveYaml(path.join(fuguePath, MODELS_FILE), registry);
}

// --- Specs ---

export interface HistoryEntry {
  rev: number;
  at: string;
  by: string;
  field: string;
  from: string;
  to: string;
  reason?: string;
}

export interface AiContext {
  summary: string;
  key_rules: string[];
  common_mistakes: string[];
  auto_generated?: boolean;
}

export interface ReqSpec {
  id: string;
  title: string;
  priority: string;
  description: string;
  status: string;
  created: string;
  confirmed_at?: string;
  code_refs?: string[];
  test_refs?: string[];
  source?: {
    file?: string;
    section?: string;
  };
  source_files?: string[];
  assigned_model?: string;
  // Progressive Detail fields (TRAC-009~017)
  detail_level?: number;        // 0=commit tag, 1=REQ, 2=ai_context, 3=policy
  ai_context?: AiContext | null;
  policy_ref?: string | null;   // path to .fugue/policies/{domain}/{name}.md
  task_id?: string | null;      // TASK-NNN that generated this REQ
  methodology_ref?: string | null; // e.g. "ch05-traceability"
  // v3.1 Granularity (L1~L5) & REA Verification Policy fields
  parent_req?: string | null;
  depth_level?: ReqDepthLevel;
  clauses?: ReqClauseL4[];
  verification_policy?: ReqVerificationPolicy | null;
  human_signatures?: Record<string, unknown> | null;
  revision?: number;
  history?: HistoryEntry[];
  [key: string]: unknown;
}

function isValidLoadedRecord(v: unknown, requireTitle = true): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const obj = v as Record<string, unknown>;
  if (typeof obj.id !== 'string' || obj.id.trim().length === 0) return false;
  if (requireTitle && (typeof obj.title !== 'string' || obj.title.trim().length === 0)) return false;
  return true;
}

/**
 * Load all REQ specs with fault-isolated diagnostics for corrupted YAML files.
 */
export function loadSpecsWithDiagnostics(fuguePath: string): {
  specs: ReqSpec[];
  corrupted_specs: CorruptedYamlDiagnostic[];
} {
  const specsDir = path.join(fuguePath, 'specs');
  if (!fs.existsSync(specsDir)) {
    return { specs: [], corrupted_specs: [] };
  }

  const files = fs.readdirSync(specsDir)
    .filter((f) => f.startsWith('REQ-') && f.endsWith('.yaml'))
    .sort();

  const specs: ReqSpec[] = [];
  const corrupted_specs: CorruptedYamlDiagnostic[] = [];

  for (const file of files) {
    const fullPath = path.join(specsDir, file);
    try {
      const spec = loadYaml<ReqSpec>(fullPath);
      if (!isValidLoadedRecord(spec, true)) {
        corrupted_specs.push({
          file,
          path: fullPath,
          error: 'Invalid REQ YAML structure (expected mapping with non-empty id and title)',
        });
        continue;
      }
      specs.push(spec);
    } catch (err: unknown) {
      corrupted_specs.push({
        file,
        path: fullPath,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return { specs, corrupted_specs };
}

export function loadSpecs(fuguePath: string): ReqSpec[] {
  return loadSpecsWithDiagnostics(fuguePath).specs;
}

/** Tracked fields for automatic history recording (TRAC-013) */
const TRACKED_FIELDS = ['title', 'description', 'priority', 'status'] as const;

/** Preserved metadata fields when re-saving an existing spec unless explicitly replaced or resetRefs=true */
const PRESERVED_METADATA_FIELDS = [
  'ai_context',
  'policy_ref',
  'task_id',
  'methodology_ref',
  'confirmed_at',
  'human_signatures',
  'source',
  'source_files',
  'assigned_model',
  'feedback',
  'target_code_refs',
  'parent_req',
  'depth_level',
  'clauses',
  'verification_policy',
  'origin',
] as const;

export interface SaveSpecOptions {
  resetRefs?: boolean;
}

/**
 * Save a REQ spec with lossless metadata/reference preservation and cumulative history tracking.
 */
export function saveSpec(
  fuguePath: string,
  req: ReqSpec,
  by = 'system',
  reason?: string,
  opts?: SaveSpecOptions,
): void {
  const specsDir = path.join(fuguePath, 'specs');
  fs.mkdirSync(specsDir, { recursive: true });

  const specPath = path.join(specsDir, `${req.id}.yaml`);
  let existing: ReqSpec | null = null;
  try {
    const loaded = loadYaml<ReqSpec>(specPath);
    if (isValidLoadedRecord(loaded, true)) {
      existing = loaded as ReqSpec;
    }
  } catch {
    existing = null;
  }

  const resetRefs = opts?.resetRefs === true;
  const merged: ReqSpec = {
    ...(existing && !resetRefs ? existing : {}),
  } as ReqSpec;

  // Copy defined fields from incoming req
  for (const [key, val] of Object.entries(req)) {
    if (val !== undefined) {
      merged[key] = val;
    }
  }

  if (merged.description === undefined) {
    merged.description = existing?.description ?? '';
  }

  if (existing && !resetRefs) {
    // 1. Preserve original creation timestamp
    if (typeof existing.created === 'string' && existing.created.trim().length > 0) {
      merged.created = existing.created;
    } else if (!merged.created) {
      merged.created = new Date().toISOString();
    }

    // 2. Preserve / deduplicated-union code_refs
    const extCodeRefs = Array.isArray(existing.code_refs) ? existing.code_refs : [];
    const newCodeRefs = Array.isArray(req.code_refs) ? req.code_refs : [];
    if (newCodeRefs.length === 0) {
      merged.code_refs = [...extCodeRefs];
    } else if (extCodeRefs.length === 0) {
      merged.code_refs = [...new Set(newCodeRefs)];
    } else {
      merged.code_refs = [...new Set([...extCodeRefs, ...newCodeRefs])];
    }

    // 3. Preserve / deduplicated-union test_refs
    const extTestRefs = Array.isArray(existing.test_refs) ? existing.test_refs : [];
    const newTestRefs = Array.isArray(req.test_refs) ? req.test_refs : [];
    if (newTestRefs.length === 0) {
      merged.test_refs = [...extTestRefs];
    } else if (extTestRefs.length === 0) {
      merged.test_refs = [...new Set(newTestRefs)];
    } else {
      merged.test_refs = [...new Set([...extTestRefs, ...newTestRefs])];
    }

    // 4. Preserve metadata fields when not explicitly supplied on req
    for (const field of PRESERVED_METADATA_FIELDS) {
      const incomingVal = (req as Record<string, unknown>)[field];
      const existingVal = (existing as Record<string, unknown>)[field];
      if (incomingVal === undefined && existingVal !== undefined) {
        (merged as Record<string, unknown>)[field] = existingVal;
      }
    }

    // Preserve highest detail_level unless explicitly specified higher
    if (req.detail_level === undefined) {
      merged.detail_level = existing.detail_level ?? 1;
    } else {
      merged.detail_level = req.detail_level;
    }
  } else {
    if (!merged.created) {
      merged.created = new Date().toISOString();
    }
    if (merged.detail_level === undefined) {
      merged.detail_level = existing?.detail_level ?? 1;
    }
    if (resetRefs) {
      merged.code_refs = Array.isArray(req.code_refs) ? [...new Set(req.code_refs)] : [];
      merged.test_refs = Array.isArray(req.test_refs) ? [...new Set(req.test_refs)] : [];
    }
  }

  // 5. Cumulative history & revision tracking (never drop existing.history)
  if (existing) {
    const baseHistory: HistoryEntry[] = Array.isArray(existing.history)
      ? existing.history.map((h) => ({ ...h }))
      : [];
    const maxHistRev = baseHistory.reduce(
      (max, h) => Math.max(max, typeof h?.rev === 'number' ? h.rev : 0),
      0,
    );
    let currentRev = Math.max(
      typeof existing.revision === 'number' ? existing.revision : 0,
      maxHistRev,
    );

    for (const field of TRACKED_FIELDS) {
      const oldVal = String(existing[field] ?? '');
      const newVal = String(merged[field] ?? '');
      if (oldVal !== newVal) {
        currentRev += 1;
        baseHistory.push({
          rev: currentRev,
          at: new Date().toISOString(),
          by,
          field,
          from: oldVal,
          to: newVal,
          ...(reason ? { reason } : {}),
        });
      }
    }

    merged.history = baseHistory;
    merged.revision = currentRev;
  } else {
    merged.history = Array.isArray(req.history) ? [...req.history] : [];
    merged.revision = typeof req.revision === 'number' ? req.revision : 0;
  }

  assertReqSpec(merged);
  saveYaml(specPath, merged);
  Object.assign(req, merged);
}

// --- Matrix ---

export interface TraceMatrix {
  version: number;
  created: string;
  entries: Record<string, { code_refs: string[]; test_refs: string[] }>;
}

export function loadMatrix(fuguePath: string): TraceMatrix | null {
  try {
    return loadYaml<TraceMatrix>(path.join(fuguePath, 'matrix', 'matrix.yaml'));
  } catch {
    return null;
  }
}

export function saveMatrix(fuguePath: string, matrix: TraceMatrix): void {
  const matrixDir = path.join(fuguePath, 'matrix');
  fs.mkdirSync(matrixDir, { recursive: true });
  saveYaml(path.join(matrixDir, 'matrix.yaml'), matrix);
  try {
    writeCompiledMatrixMarkdown(fuguePath);
  } catch {
    // Keep saveMatrix resilient if specs/config are in partial teardown state
  }
}

// --- Staging ---

export interface StagingMeta {
  timestamp: string;
  conductor: string;
  model_assignments: Array<{ agent: string; model: string }>;
  total_reqs: number;
}

export function getStagingDir(fuguePath: string): string {
  return path.join(fuguePath, 'staging');
}

export function hasStagingData(fuguePath: string): boolean {
  const stagingDir = getStagingDir(fuguePath);
  const metaFile = path.join(stagingDir, '_meta.yaml');
  return fs.existsSync(metaFile);
}

export function saveStagingSpec(fuguePath: string, req: ReqSpec): void {
  const stagingDir = getStagingDir(fuguePath);
  fs.mkdirSync(stagingDir, { recursive: true });
  saveYaml(path.join(stagingDir, `${req.id}.yaml`), req);
}

export function saveStagingMeta(fuguePath: string, meta: StagingMeta): void {
  const stagingDir = getStagingDir(fuguePath);
  fs.mkdirSync(stagingDir, { recursive: true });
  saveYaml(path.join(stagingDir, '_meta.yaml'), meta);
}

export function loadStagingSpecsWithDiagnostics(fuguePath: string): {
  specs: ReqSpec[];
  corrupted_specs: CorruptedYamlDiagnostic[];
} {
  const stagingDir = getStagingDir(fuguePath);
  if (!fs.existsSync(stagingDir)) {
    return { specs: [], corrupted_specs: [] };
  }

  const files = fs.readdirSync(stagingDir)
    .filter((f) => f.startsWith('REQ-') && f.endsWith('.yaml'))
    .sort();

  const specs: ReqSpec[] = [];
  const corrupted_specs: CorruptedYamlDiagnostic[] = [];

  for (const file of files) {
    const fullPath = path.join(stagingDir, file);
    try {
      const spec = loadYaml<ReqSpec>(fullPath);
      if (!isValidLoadedRecord(spec, true)) {
        corrupted_specs.push({
          file,
          path: fullPath,
          error: 'Invalid staging REQ YAML structure',
        });
        continue;
      }
      specs.push(spec);
    } catch (err: unknown) {
      corrupted_specs.push({
        file,
        path: fullPath,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return { specs, corrupted_specs };
}

export function loadStagingSpecs(fuguePath: string): ReqSpec[] {
  return loadStagingSpecsWithDiagnostics(fuguePath).specs;
}

export function loadStagingMeta(fuguePath: string): StagingMeta | null {
  const stagingDir = getStagingDir(fuguePath);
  try {
    return loadYaml<StagingMeta>(path.join(stagingDir, '_meta.yaml'));
  } catch {
    return null;
  }
}

export function clearStaging(fuguePath: string): void {
  const stagingDir = getStagingDir(fuguePath);
  if (fs.existsSync(stagingDir)) {
    const files = fs.readdirSync(stagingDir);
    for (const file of files) {
      fs.unlinkSync(path.join(stagingDir, file));
    }
  }
}

export function deleteSpec(fuguePath: string, reqId: string): void {
  const specFile = path.join(fuguePath, 'specs', `${reqId}.yaml`);
  if (fs.existsSync(specFile)) {
    fs.unlinkSync(specFile);
  }
}

export type DiffStatus = 'NEW' | 'CHANGED' | 'SAME' | 'REMOVED' | 'PROTECTED';

export interface DiffEntry {
  id: string;
  status: DiffStatus;
  title: string;
  stagingSpec?: ReqSpec;
  existingSpec?: ReqSpec;
  changes?: string[];  // list of changed fields
}

const PROTECTED_STATUSES = ['CONFIRMED', 'DEV', 'DONE'];

export function diffStagingVsSpecs(fuguePath: string): DiffEntry[] {
  const staging = loadStagingSpecs(fuguePath);
  const existing = loadSpecs(fuguePath);

  const existingMap = new Map(existing.map((s) => [s.id, s]));
  const stagingMap = new Map(staging.map((s) => [s.id, s]));

  const entries: DiffEntry[] = [];

  for (const stg of staging) {
    const ext = existingMap.get(stg.id);
    if (!ext) {
      entries.push({ id: stg.id, status: 'NEW', title: stg.title, stagingSpec: stg });
    } else if (PROTECTED_STATUSES.includes(ext.status)) {
      entries.push({
        id: stg.id,
        status: 'PROTECTED',
        title: ext.title,
        stagingSpec: stg,
        existingSpec: ext,
      });
    } else {
      const changes: string[] = [];
      if (stg.title !== ext.title) changes.push('title');
      if (stg.description !== ext.description) changes.push('description');
      if (stg.priority !== ext.priority) changes.push('priority');
      if ((stg.parent_req ?? null) !== (ext.parent_req ?? null)) changes.push('parent_req');
      if ((stg.depth_level ?? null) !== (ext.depth_level ?? null)) changes.push('depth_level');
      if (JSON.stringify(stg.clauses ?? null) !== JSON.stringify(ext.clauses ?? null)) {
        changes.push('clauses');
      }
      if (
        JSON.stringify(stg.verification_policy ?? null) !==
        JSON.stringify(ext.verification_policy ?? null)
      ) {
        changes.push('verification_policy');
      }
      if (changes.length > 0) {
        entries.push({
          id: stg.id,
          status: 'CHANGED',
          title: stg.title,
          stagingSpec: stg,
          existingSpec: ext,
          changes,
        });
      } else {
        entries.push({ id: stg.id, status: 'SAME', title: stg.title, stagingSpec: stg, existingSpec: ext });
      }
    }
  }

  for (const ext of existing) {
    if (!stagingMap.has(ext.id)) {
      if (PROTECTED_STATUSES.includes(ext.status)) {
        entries.push({
          id: ext.id,
          status: 'PROTECTED',
          title: ext.title,
          existingSpec: ext,
        });
      } else {
        entries.push({ id: ext.id, status: 'REMOVED', title: ext.title, existingSpec: ext });
      }
    }
  }

  entries.sort((a, b) => a.id.localeCompare(b.id));
  return entries;
}

// --- Tasks (v3 backward-compatible) ---

export type TaskStatus = TaskStatusV3;

export interface TaskEscalation {
  req_id: string;
  reason: string;
  created_at: string;
  resolved: boolean;
}

export interface TaskData {
  id: string;
  external_req_id?: string;
  external_ticket_id?: string;
  external_ref?: ExternalRef;
  title: string;
  requester?: string;
  assignees: string[];
  status: TaskStatus;
  created_at: string;
  updated_at?: string;
  plan_file?: string;
  req_ids: string[];
  spec_refs?: string[];
  escalations: TaskEscalation[];
  validation?: {
    pass: boolean;
    issue_count: number;
    validated_at: string;
  } | null;
  // v3 optional blocks
  origin_zone?: OriginZone;
  depends_on_tasks?: string[];
  tech_feasibility?: TechFeasibility | null;
  impl_outline?: ImplOutline | null;
  human_signatures?: TaskHumanSignatures | null;
  matori_handoff?: MatoriHandoff | null;
  verification_report?: VerificationReport | null;
  [key: string]: unknown;
}

/**
 * Bidirectionally normalize TaskData v2/v3 fields (spec_refs <-> req_ids, optional legacy arrays).
 */
export function normalizeTaskData(raw: Record<string, unknown>): TaskData {
  const rawReqIds = Array.isArray(raw.req_ids)
    ? (raw.req_ids as unknown[]).map(String)
    : undefined;
  const rawSpecRefs = Array.isArray(raw.spec_refs)
    ? (raw.spec_refs as unknown[]).map(String)
    : undefined;

  const normalizedReqs =
    rawReqIds && rawReqIds.length > 0
      ? rawReqIds
      : rawSpecRefs && rawSpecRefs.length > 0
        ? rawSpecRefs
        : rawReqIds ?? rawSpecRefs ?? [];

  const normalizedSpecRefs =
    rawSpecRefs && rawSpecRefs.length > 0 ? rawSpecRefs : [...normalizedReqs];

  // Transparently map legacy *_req_id keys to external_req_id on read (REQ-AGNT-016)
  let externalReqId =
    typeof raw.external_req_id === 'string'
      ? raw.external_req_id
      : typeof raw.external_ticket_id === 'string'
        ? raw.external_ticket_id
        : undefined;
  if (!externalReqId) {
    for (const key of Object.keys(raw)) {
      if (key !== 'external_req_id' && /^[a-z]{2,8}_req_id$/.test(key) && typeof raw[key] === 'string') {
        externalReqId = raw[key] as string;
        break;
      }
    }
  }

  return {
    ...(raw as unknown as TaskData),
    ...(externalReqId ? { external_req_id: externalReqId } : {}),
    assignees: Array.isArray(raw.assignees) ? (raw.assignees as unknown[]).map(String) : [],
    created_at: typeof raw.created_at === 'string' ? raw.created_at : '',
    req_ids: normalizedReqs,
    spec_refs: normalizedSpecRefs,
    escalations: Array.isArray(raw.escalations) ? (raw.escalations as TaskEscalation[]) : [],
  };
}

/**
 * Get tasks directory path.
 */
export function getTasksDir(fuguePath: string): string {
  return path.join(fuguePath, 'tasks');
}

/**
 * Generate the next TASK-NNN ID.
 */
export function nextTaskId(fuguePath: string): string {
  const tasksDir = getTasksDir(fuguePath);
  if (!fs.existsSync(tasksDir)) return 'TASK-001';

  const nums = fs.readdirSync(tasksDir)
    .filter((f) => f.startsWith('TASK-') && f.endsWith('.yaml'))
    .map((f) => parseInt(f.replace('TASK-', '').replace('.yaml', ''), 10))
    .filter((n) => Number.isFinite(n));

  if (nums.length === 0) return 'TASK-001';
  const maxNum = Math.max(...nums);
  return `TASK-${String(maxNum + 1).padStart(3, '0')}`;
}

/**
 * Validate and atomically save a task to .fugue/tasks/TASK-NNN.yaml.
 */
export function saveTask(fuguePath: string, task: TaskData | Record<string, unknown>): void {
  assertTaskDataV3(task);
  const normalized = normalizeTaskData(task as Record<string, unknown>);
  const tasksDir = getTasksDir(fuguePath);
  fs.mkdirSync(tasksDir, { recursive: true });
  saveYaml(path.join(tasksDir, `${normalized.id}.yaml`), normalized);
  Object.assign(task, normalized);
}

/**
 * Load a single task by ID.
 */
export function loadTask(fuguePath: string, taskId: string): TaskData | null {
  const filePath = path.join(getTasksDir(fuguePath), `${taskId}.yaml`);
  try {
    const raw = loadYaml<Record<string, unknown>>(filePath);
    if (!isValidLoadedRecord(raw, true)) return null;
    return normalizeTaskData(raw);
  } catch {
    return null;
  }
}

/**
 * Load all tasks with fault-isolated diagnostics for corrupted YAML files.
 */
export function loadTasksWithDiagnostics(fuguePath: string): {
  tasks: TaskData[];
  corrupted_tasks: CorruptedYamlDiagnostic[];
} {
  const tasksDir = getTasksDir(fuguePath);
  if (!fs.existsSync(tasksDir)) {
    return { tasks: [], corrupted_tasks: [] };
  }

  const files = fs.readdirSync(tasksDir)
    .filter((f) => f.startsWith('TASK-') && f.endsWith('.yaml'))
    .sort();

  const tasks: TaskData[] = [];
  const corrupted_tasks: CorruptedYamlDiagnostic[] = [];

  for (const file of files) {
    const fullPath = path.join(tasksDir, file);
    try {
      const raw = loadYaml<Record<string, unknown>>(fullPath);
      if (!isValidLoadedRecord(raw, true)) {
        corrupted_tasks.push({
          file,
          path: fullPath,
          error: 'Invalid TASK YAML structure (expected mapping with non-empty id and title)',
        });
        continue;
      }
      tasks.push(normalizeTaskData(raw));
    } catch (err: unknown) {
      corrupted_tasks.push({
        file,
        path: fullPath,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return { tasks, corrupted_tasks };
}

/**
 * Load all tasks.
 */
export function loadTasks(fuguePath: string): TaskData[] {
  return loadTasksWithDiagnostics(fuguePath).tasks;
}

// --- Rule Self-Evolution Patches (.fugue/changes/RULE-PATCH-NNN.yaml) ---

export function getChangesDir(fuguePath: string): string {
  return path.join(fuguePath, 'changes');
}

export function nextRulePatchId(fuguePath: string): string {
  const changesDir = getChangesDir(fuguePath);
  if (!fs.existsSync(changesDir)) return 'RULE-PATCH-001';

  const nums = fs.readdirSync(changesDir)
    .filter((f) => f.startsWith('RULE-PATCH-') && f.endsWith('.yaml'))
    .map((f) => parseInt(f.replace('RULE-PATCH-', '').replace('.yaml', ''), 10))
    .filter((n) => Number.isFinite(n));

  if (nums.length === 0) return 'RULE-PATCH-001';
  const maxNum = Math.max(...nums);
  return `RULE-PATCH-${String(maxNum + 1).padStart(3, '0')}`;
}

export function loadRulePatchesWithDiagnostics(fuguePath: string): {
  patches: RulePatchData[];
  corrupted_patches: CorruptedYamlDiagnostic[];
} {
  const changesDir = getChangesDir(fuguePath);
  if (!fs.existsSync(changesDir)) {
    return { patches: [], corrupted_patches: [] };
  }

  const files = fs.readdirSync(changesDir)
    .filter((f) => f.startsWith('RULE-PATCH-') && f.endsWith('.yaml'))
    .sort();

  const patches: RulePatchData[] = [];
  const corrupted_patches: CorruptedYamlDiagnostic[] = [];

  for (const file of files) {
    const fullPath = path.join(changesDir, file);
    try {
      const patch = loadYaml<RulePatchData>(fullPath);
      if (!isValidLoadedRecord(patch, false)) {
        corrupted_patches.push({
          file,
          path: fullPath,
          error: 'Invalid RULE-PATCH YAML structure (expected mapping with non-empty id)',
        });
        continue;
      }
      patches.push(patch);
    } catch (err: unknown) {
      corrupted_patches.push({
        file,
        path: fullPath,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return { patches, corrupted_patches };
}

export function loadRulePatches(fuguePath: string): RulePatchData[] {
  return loadRulePatchesWithDiagnostics(fuguePath).patches;
}

export function saveRulePatch(fuguePath: string, patch: RulePatchData): void {
  assertRulePatchData(patch);
  const changesDir = getChangesDir(fuguePath);
  fs.mkdirSync(changesDir, { recursive: true });
  saveYaml(path.join(changesDir, `${patch.id}.yaml`), patch);
}

function resolvePolicyTargetPath(
  fuguePath: string,
  targetPath: string | undefined,
  domainArea: string | undefined,
): string {
  const policiesRoot = path.resolve(fuguePath, 'policies');
  let rel = (targetPath ?? '').trim();

  if (!rel) {
    const slug = (domainArea ?? 'self-evolved').toLowerCase().replace(/[^a-z0-9-_]/g, '-');
    rel = `${slug}-policy.md`;
  } else {
    rel = rel.replace(/\\/g, '/');
    if (rel.startsWith('.fugue/policies/')) {
      rel = rel.slice('.fugue/policies/'.length);
    } else if (rel.startsWith('policies/')) {
      rel = rel.slice('policies/'.length);
    } else if (rel.startsWith('.fugue/')) {
      rel = rel.slice('.fugue/'.length);
    }
    if (!rel.endsWith('.md')) {
      rel = `${rel}.md`;
    }
  }

  const resolved = path.resolve(policiesRoot, rel);
  if (!resolved.startsWith(policiesRoot + path.sep) && resolved !== policiesRoot) {
    throw new Error(`Invalid policy target_path outside .fugue/policies/: ${targetPath}`);
  }
  return resolved;
}

export interface RulePatchApplyResult {
  patch: RulePatchData;
  updated_policies: string[];
  updated_reqs: string[];
}

export interface RulePatchInput {
  id?: string;
  created_at?: string;
  triggered_by_task: string;
  triggered_by_req: string;
  symptom: {
    expected_intent: string;
    actual_output: string;
  };
  root_cause_stage: RootCauseStage;
  applied_patches: AppliedRulePatch[];
  verified_by: string;
  [key: string]: unknown;
}

/**
 * Save RULE-PATCH-NNN.yaml to .fugue/changes/ and automatically patch
 * target .fugue/policies/*.md and REQ-*.yaml ai_context.common_mistakes.
 */
export function applyRulePatch(
  fuguePath: string,
  input: RulePatchInput,
): RulePatchApplyResult {
  const patch: RulePatchData = {
    ...input,
    id: input.id ?? nextRulePatchId(fuguePath),
    created_at: input.created_at ?? new Date().toISOString(),
  };

  saveRulePatch(fuguePath, patch);

  const updated_policies: string[] = [];
  const updated_reqs: string[] = [];

  for (const item of patch.applied_patches) {
    if (item.target_type === 'POLICY_MD' && item.added_rule?.trim()) {
      const policyFile = resolvePolicyTargetPath(fuguePath, item.target_path, item.domain_area);
      const ruleText = item.added_rule.trim();
      const existingContent = fs.existsSync(policyFile)
        ? fs.readFileSync(policyFile, 'utf-8')
        : `# Policy: ${path.basename(policyFile, '.md')}\n`;

      if (!existingContent.includes(ruleText)) {
        const trimmed = existingContent.replace(/\s+$/, '');
        const bullet = `- **[${patch.id}]** ${ruleText}`;
        const nextContent = `${trimmed}\n${bullet}\n`;
        writeFileAtomic(policyFile, nextContent);
      }
      const relPolicy = path.relative(path.dirname(fuguePath), policyFile);
      if (!updated_policies.includes(relPolicy)) {
        updated_policies.push(relPolicy);
      }
    } else if (item.target_type === 'REQ_AI_CONTEXT') {
      let targetReqId = patch.triggered_by_req;
      if (item.target_path?.trim()) {
        targetReqId = path.basename(item.target_path.trim(), '.yaml');
      }
      const specFile = path.join(fuguePath, 'specs', `${targetReqId}.yaml`);
      if (fs.existsSync(specFile)) {
        const spec = loadYaml<ReqSpec>(specFile);
        if (spec && isValidLoadedRecord(spec, true)) {
          const aiCtx: AiContext = spec.ai_context
            ? {
                summary: spec.ai_context.summary ?? spec.title,
                key_rules: Array.isArray(spec.ai_context.key_rules)
                  ? [...spec.ai_context.key_rules]
                  : [],
                common_mistakes: Array.isArray(spec.ai_context.common_mistakes)
                  ? [...spec.ai_context.common_mistakes]
                  : [],
                ...(spec.ai_context.auto_generated !== undefined
                  ? { auto_generated: spec.ai_context.auto_generated }
                  : {}),
              }
            : {
                summary: spec.title,
                key_rules: [],
                common_mistakes: [],
              };

          if (item.added_common_mistake?.trim()) {
            const mistake = item.added_common_mistake.trim();
            const alreadyHas = aiCtx.common_mistakes.some((m) => m.includes(mistake));
            if (!alreadyHas) {
              const formatted = mistake.startsWith(`[${patch.id}]`)
                ? mistake
                : `[${patch.id}] ${mistake}`;
              aiCtx.common_mistakes.push(formatted);
            }
          }

          if (item.added_rule?.trim()) {
            const keyRule = item.added_rule.trim();
            const alreadyHas = aiCtx.key_rules.some((r) => r.includes(keyRule));
            if (!alreadyHas) {
              const formatted = keyRule.startsWith(`[${patch.id}]`)
                ? keyRule
                : `[${patch.id}] ${keyRule}`;
              aiCtx.key_rules.push(formatted);
            }
          }

          spec.ai_context = aiCtx;
          spec.detail_level = Math.max(spec.detail_level ?? 1, 2);
          saveSpec(fuguePath, spec, patch.verified_by || 'rule-patch', `Applied ${patch.id}`);
          if (!updated_reqs.includes(spec.id)) {
            updated_reqs.push(spec.id);
          }
        }
      }
    }
  }

  return {
    patch,
    updated_policies,
    updated_reqs,
  };
}

// --- First-Class Residual Unknowns Ledger (.fugue/unknowns/UNK-NNN.yaml) ---

export function getUnknownsDir(fuguePath: string): string {
  return path.join(fuguePath, 'unknowns');
}

export function nextUnknownId(fuguePath: string): string {
  const unknownsDir = getUnknownsDir(fuguePath);
  if (!fs.existsSync(unknownsDir)) return 'UNK-001';

  const nums = fs
    .readdirSync(unknownsDir)
    .filter((f) => f.startsWith('UNK-') && f.endsWith('.yaml'))
    .map((f) => parseInt(f.replace('UNK-', '').replace('.yaml', ''), 10))
    .filter((n) => Number.isFinite(n));

  if (nums.length === 0) return 'UNK-001';
  const maxNum = Math.max(...nums);
  return `UNK-${String(maxNum + 1).padStart(3, '0')}`;
}

export function saveUnknown(fuguePath: string, unk: UnknownData): void {
  assertUnknownData(unk);
  const unknownsDir = getUnknownsDir(fuguePath);
  fs.mkdirSync(unknownsDir, { recursive: true });
  const now = new Date().toISOString();
  const existing = loadUnknown(fuguePath, unk.id);
  const record: UnknownData = {
    ...unk,
    created_at: unk.created_at ?? existing?.created_at ?? now,
    updated_at: unk.updated_at ?? now,
  };
  assertUnknownData(record);
  saveYaml(path.join(unknownsDir, `${record.id}.yaml`), record);
  Object.assign(unk, record);
}

export function loadUnknown(fuguePath: string, unkId: string): UnknownData | null {
  const filePath = path.join(getUnknownsDir(fuguePath), `${unkId}.yaml`);
  try {
    const raw = loadYaml<UnknownData>(filePath);
    if (!isValidLoadedRecord(raw, false)) return null;
    if (typeof raw.question !== 'string' || raw.question.trim().length === 0) return null;
    return raw;
  } catch {
    return null;
  }
}

export function loadUnknownsWithDiagnostics(fuguePath: string): {
  unknowns: UnknownData[];
  corrupted_unknowns: CorruptedYamlDiagnostic[];
} {
  const unknownsDir = getUnknownsDir(fuguePath);
  if (!fs.existsSync(unknownsDir)) {
    return { unknowns: [], corrupted_unknowns: [] };
  }

  const files = fs
    .readdirSync(unknownsDir)
    .filter((f) => f.startsWith('UNK-') && f.endsWith('.yaml'))
    .sort();

  const unknowns: UnknownData[] = [];
  const corrupted_unknowns: CorruptedYamlDiagnostic[] = [];

  for (const file of files) {
    const fullPath = path.join(unknownsDir, file);
    try {
      const raw = loadYaml<UnknownData>(fullPath);
      if (
        !isValidLoadedRecord(raw, false) ||
        typeof raw.question !== 'string' ||
        raw.question.trim().length === 0
      ) {
        corrupted_unknowns.push({
          file,
          path: fullPath,
          error: 'Invalid UNK YAML structure (expected mapping with non-empty id and question)',
        });
        continue;
      }
      unknowns.push(raw);
    } catch (err: unknown) {
      corrupted_unknowns.push({
        file,
        path: fullPath,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return { unknowns, corrupted_unknowns };
}

export function loadUnknowns(fuguePath: string): UnknownData[] {
  return loadUnknownsWithDiagnostics(fuguePath).unknowns;
}

// --- Symbol-Aware Code Reference Verification (Hotfix 3) ---

export interface CodeRefsAuditEvaluation {
  hasCode: boolean;
  valid: boolean;
  missingFiles: string[];
  missingSymbols: string[];
  detail: string;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function symbolExistsInContent(content: string, symbol: string): boolean {
  if (!symbol) return true;
  if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(symbol)) {
    const re = new RegExp(`(?<![A-Za-z0-9_$])${escapeRegExp(symbol)}(?![A-Za-z0-9_$])`);
    return re.test(content);
  }
  if (/^[A-Za-z_$][A-Za-z0-9_$.]*$/.test(symbol)) {
    if (content.includes(symbol)) return true;
    const parts = symbol.split('.').filter(Boolean);
    return parts.every((part) => {
      const re = new RegExp(`(?<![A-Za-z0-9_$])${escapeRegExp(part)}(?![A-Za-z0-9_$])`);
      return re.test(content);
    });
  }
  return content.includes(symbol);
}

/**
 * Evaluate code_refs supporting both plain file paths ("src/a.ts")
 * and symbol-qualified references ("src/a.ts#myFunction").
 */
export function evaluateCodeRefs(
  root: string,
  codeRefs: string[],
  fileCache: Map<string, string | null> = new Map(),
): CodeRefsAuditEvaluation {
  if (!Array.isArray(codeRefs) || codeRefs.length === 0) {
    return {
      hasCode: false,
      valid: false,
      missingFiles: [],
      missingSymbols: [],
      detail: 'not implemented',
    };
  }

  const missingFiles: string[] = [];
  const missingSymbols: string[] = [];
  let anyPlainFileExists = false;
  let anySymbolRefMatched = false;
  let explicitSymbolRefMissingFile = false;

  for (const rawRef of codeRefs) {
    if (typeof rawRef !== 'string' || !rawRef.trim()) continue;
    const hashIdx = rawRef.indexOf('#');
    const relFile = (hashIdx >= 0 ? rawRef.slice(0, hashIdx) : rawRef).trim();
    const symbol = hashIdx >= 0 ? rawRef.slice(hashIdx + 1).trim() : '';

    if (!relFile) {
      missingFiles.push(rawRef);
      continue;
    }

    const fullPath = path.resolve(root, relFile);
    if (!fileCache.has(fullPath)) {
      try {
        if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
          fileCache.set(fullPath, fs.readFileSync(fullPath, 'utf-8'));
        } else {
          fileCache.set(fullPath, null);
        }
      } catch {
        fileCache.set(fullPath, null);
      }
    }

    const content = fileCache.get(fullPath) ?? null;
    if (content === null) {
      missingFiles.push(rawRef);
      if (symbol.length > 0) {
        explicitSymbolRefMissingFile = true;
      }
    } else if (symbol.length === 0) {
      anyPlainFileExists = true;
    } else {
      if (symbolExistsInContent(content, symbol)) {
        anySymbolRefMatched = true;
      } else {
        missingSymbols.push(rawRef);
      }
    }
  }

  if (missingSymbols.length > 0) {
    return {
      hasCode: true,
      valid: false,
      missingFiles,
      missingSymbols,
      detail: `code symbol missing: ${missingSymbols.join(', ')}`,
    };
  }

  if (explicitSymbolRefMissingFile) {
    return {
      hasCode: true,
      valid: false,
      missingFiles,
      missingSymbols,
      detail: `code file missing: ${missingFiles.join(', ')}`,
    };
  }

  if (anyPlainFileExists || anySymbolRefMatched) {
    return {
      hasCode: true,
      valid: true,
      missingFiles,
      missingSymbols,
      detail: 'ok',
    };
  }

  return {
    hasCode: true,
    valid: false,
    missingFiles,
    missingSymbols,
    detail: 'code file missing',
  };
}

/**
 * Evaluate v3.1 verification_policy case_kind completeness and blocking high/critical unknowns.
 * Returns empty array for legacy v2/v3 specs without verification_policy or blocking unknowns.
 */
export function evaluateReqV31Warnings(req: ReqSpec, unknowns: UnknownData[]): string[] {
  const warnings: string[] = [];

  if (
    Array.isArray(req.verification_policy?.required_case_kinds) &&
    req.verification_policy.required_case_kinds.length > 0 &&
    Array.isArray(req.clauses)
  ) {
    const presentKinds = new Set<string>();
    for (const clause of req.clauses) {
      if (Array.isArray(clause.items)) {
        for (const item of clause.items) {
          if (typeof item.case_kind === 'string' && item.case_kind.trim().length > 0) {
            presentKinds.add(item.case_kind.trim());
          }
        }
      }
    }
    const missingKinds = req.verification_policy.required_case_kinds.filter(
      (k) => !presentKinds.has(k),
    );
    if (missingKinds.length > 0) {
      warnings.push(`missing required case_kinds: ${missingKinds.join(', ')}`);
    }
  }

  const blockingHighUnknowns = unknowns.filter(
    (u) =>
      u.status !== 'resolved' &&
      (u.severity === 'critical' || u.severity === 'high') &&
      Array.isArray(u.blocking_reqs) &&
      u.blocking_reqs.includes(req.id),
  );
  if (blockingHighUnknowns.length > 0) {
    warnings.push(
      `blocked by unresolved unknown(s): ${blockingHighUnknowns
        .map((u) => `${u.id}[${u.severity}]`)
        .join(', ')}`,
    );
  }

  return warnings;
}
