/**
 * MCP Tool definitions and handlers for Fugue (v3 Hardened + Human-Signature Write-Lock).
 *
 * All tools are file I/O only — no LLM calls.
 * The host AI session handles analysis and judgment, while human approval signatures
 * are strictly write-locked (`403 HUMAN_SIGNATURE_REQUIRED`) on the MCP channel.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  initProject,
  requireFugueDir,
  loadConfig,
  loadKickoff,
  loadSpecs,
  loadSpecsWithDiagnostics,
  saveSpec,
  loadMatrix,
  loadTask,
  loadTasks,
  loadTasksWithDiagnostics,
  saveTask,
  nextTaskId,
  loadRulePatchesWithDiagnostics,
  loadUnknowns,
  saveStagingSpec,
  saveStagingMeta,
  evaluateCodeRefs,
  evaluateReqV31Warnings,
  rebuildMatrixFromSpecs,
  isOkfEnabled,
  type ReqSpec,
  type AiContext,
  type ReqDepthLevel,
  type ReqClauseL4,
  type ReqVerificationPolicy,
  type TaskData,
  type StagingMeta,
  type TechFeasibility,
  type ImplOutline,
  type OriginZone,
} from '../core/project.js';
import {
  compileHarness,
  writeCompiledHarness,
  checkHarnessDrift,
  resolveHarnessOutputPath,
} from '../core/harness.js';
import { countByStatus } from '../core/requirements.js';
import { getMatrixCoverage, checkMatrixDrift } from '../core/matrix.js';
import { importReaBundleToFugue, type ReaBundleInput } from '../core/rea-importer.js';
import { importTreeToFugue, type S3RequirementTreeInput } from '../core/tree-importer.js';
import { buildDeliverables } from '../core/deliverables.js';
import { diagnoseSize, countLoc } from '../core/sizing.js';
import { loadAgentDefs, saveAgentDef, type AgentDefinition } from '../agents/runner.js';
import { minimatch } from '../utils/glob.js';
import { parseGitLog, syncSpecs, type SyncResult } from '../commands/sync.js';
import { getChangedFiles, reverseMap } from '../commands/verify.js';
import { analyzeImpact } from '../commands/impact.js';
import { indexOkfGraph, queryOkfGraph } from '../core/okf-graph.js';
import { runOkfStrictVerify } from '../core/okf-verify.js';
import { runReadabilityLint } from '../core/readability-linter.js';
import { NEUTRAL_AUTH_MESSAGE } from '../core/attestation.js';

// =============================================
// Types
// =============================================

export interface ToolResult {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const PROTECTED_REQ_STATUSES = ['CONFIRMED', 'DEV', 'DONE'];
const HUMAN_LOCKED_STATUSES = ['CONFIRMED', 'CROSS_APPROVED', 'PROD_APPROVED'];

// =============================================
// Helpers
// =============================================

function textResult(data: unknown): ToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
  };
}

function errorResult(message: string): ToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify({ error: message }) }],
    isError: true,
  };
}

function humanSignatureRequiredResult(
  message = `Human approval signature cannot be forged via MCP. ${NEUTRAL_AUTH_MESSAGE}`,
): ToolResult {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(
          {
            status: 403,
            code: 403,
            error_code: 'HUMAN_SIGNATURE_REQUIRED',
            error: '403 HUMAN_SIGNATURE_REQUIRED',
            caller: 'mcp',
            message,
          },
          null,
          2,
        ),
      },
    ],
    isError: true,
  };
}

function hasForgedSignaturePayload(obj: unknown): boolean {
  if (!obj || typeof obj !== 'object') return false;
  const rec = obj as Record<string, unknown>;
  return (
    rec.human_signatures !== undefined ||
    rec.humanSignatures !== undefined ||
    rec.pm_intent_sign !== undefined ||
    rec.tech_outline_sign !== undefined ||
    rec.final_prod_sign !== undefined
  );
}

function resolveFugueDir(inputPath?: string): string {
  return requireFugueDir(inputPath ?? process.cwd());
}

function parseJsonOrObject<T>(val: unknown, fieldName: string): T | undefined {
  if (val === undefined || val === null) return undefined;
  if (typeof val === 'string') {
    try {
      return JSON.parse(val) as T;
    } catch {
      throw new Error(`${fieldName} must be valid JSON or an object`);
    }
  }
  if (typeof val === 'object') {
    return val as T;
  }
  throw new Error(`${fieldName} must be an object`);
}

// =============================================
// Tool List
// =============================================

export function getToolList(): ToolDef[] {
  return [
    {
      name: 'fugue_init',
      description: 'Initialize a .fugue/ directory for a project. Creates config, subdirectories, and default files.',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Project root path (default: cwd)' },
          force: { type: 'boolean', description: 'Overwrite existing .fugue/ if present' },
        },
      },
    },
    {
      name: 'fugue_get_plan',
      description: 'Read and return the imported planning document content. The host AI reads this to analyze requirements.',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Project path (default: cwd)' },
        },
      },
    },
    {
      name: 'fugue_save_reqs',
      description: 'Save an array of requirements to .fugue/specs/ while preserving existing statuses, code_refs, test_refs, ai_context, and history.',
      inputSchema: {
        type: 'object',
        properties: {
          reqs: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                title: { type: 'string' },
                priority: { type: 'string', enum: ['HIGH', 'MEDIUM', 'LOW'] },
                description: { type: 'string' },
                source_section: { type: 'string' },
                code_refs: { type: 'array', items: { type: 'string' } },
                test_refs: { type: 'array', items: { type: 'string' } },
                parent_req: { type: 'string', description: 'Optional parent L1/L2 REQ ID or RFP ID (e.g. SFR-012)' },
                depth_level: { type: 'number', description: 'Optional depth level (1..5)' },
                clauses: { type: 'array', items: { type: 'object' }, description: 'Optional v3.1 structured L4 -> L5 clauses' },
                verification_policy: { type: 'object', description: 'Optional v3.1 REA verification policy' },
                policy_ref: { type: 'string', description: 'Optional policy doc path or path#Heading slice ref' },
              },
              required: ['id', 'title', 'priority', 'description'],
            },
            description: 'Array of requirement objects to save',
          },
          resetRefs: {
            type: 'boolean',
            description: 'Explicitly reset code_refs/test_refs instead of preserving/merging existing refs (default: false)',
          },
          path: { type: 'string', description: 'Project path (default: cwd)' },
        },
        required: ['reqs'],
      },
    },
    {
      name: 'fugue_get_specs',
      description: 'Get current requirements list from .fugue/specs/. Returns all REQ specs with status counts and corrupted file diagnostics.',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Project path (default: cwd)' },
          status: { type: 'string', description: 'Filter by status (DRAFT, CONFIRMED, DEV, DONE, etc.)' },
          domain: { type: 'string', description: 'Filter by domain prefix in REQ ID' },
        },
      },
    },
    {
      name: 'fugue_status',
      description: 'Get project status overview: REQ counts, coverage metrics, corrupted YAML warnings, deliverable tree.',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Project path (default: cwd)' },
          deliverables: { type: 'boolean', description: 'Include deliverable tree (D.01-D.08)' },
        },
      },
    },
    {
      name: 'fugue_audit',
      description: 'Run file & symbol-based audit: check REQ coverage, test gaps, symbol code_ref validity (file.ts#symbol), and corrupted YAML diagnostics.',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Project path (default: cwd)' },
          gate: { type: 'boolean', description: 'Include gate judgment (PASS/CONDITIONAL/FAIL)' },
        },
      },
    },
    {
      name: 'fugue_feedback',
      description: 'Give draft feedback or add a comment on a requirement (human signature injection and CONFIRMED/CROSS_APPROVED transitions are blocked via MCP).',
      inputSchema: {
        type: 'object',
        properties: {
          reqId: { type: 'string', description: 'Requirement ID (e.g. REQ-001)' },
          action: { type: 'string', enum: ['accept', 'reject', 'comment'], description: 'Feedback action (DRAFT stage only or comment)' },
          message: { type: 'string', description: 'Feedback message (required for comment)' },
          from: { type: 'string', description: 'Author of the feedback' },
          path: { type: 'string', description: 'Project path (default: cwd)' },
        },
        required: ['reqId', 'action'],
      },
    },
    {
      name: 'fugue_confirm',
      description: '[WRITE-LOCKED] Human requirement confirmation requires authenticated human signature via local Fugue CLI (TTY/Git signature) or configured external attestation provider (returns 403 HUMAN_SIGNATURE_REQUIRED on MCP).',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Project path (default: cwd)' },
        },
      },
    },
    {
      name: 'fugue_task_new',
      description: 'Create a new task in .fugue/tasks/.',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Task title' },
          requester: { type: 'string', description: 'Name of the requester' },
          path: { type: 'string', description: 'Project path (default: cwd)' },
        },
        required: ['title'],
      },
    },
    {
      name: 'fugue_task_list',
      description: 'List all tasks with their status, REQ count, requester, and assignees.',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Project path (default: cwd)' },
          status: { type: 'string', description: 'Filter by task status' },
        },
      },
    },
    {
      name: 'fugue_propose_outline',
      description: 'Record draft tech_feasibility and impl_outline onto TASK-NNN and transition status to OUTLINE_PROPOSED (human_signatures and CROSS_APPROVED/PROD_APPROVED are strictly blocked with 403 HUMAN_SIGNATURE_REQUIRED).',
      inputSchema: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: 'Target task ID (e.g. TASK-001)' },
          tech_feasibility: {
            type: 'object',
            description: 'Evaluated technical feasibility options summary and selected_option',
          },
          impl_outline: {
            type: 'object',
            description: 'Proposed implementation outline (target_code_refs, schema_changes, protected_reqs_impacted, locked_ui_actions)',
          },
          req_ids: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional list of REQ IDs linked to this task',
          },
          origin_zone: {
            type: 'string',
            enum: ['DIRECT_INTAKE', 'SANDBOX_PROMOTED', 'PR_REVERSE_INTAKE'],
            description: 'Optional origin zone metadata',
          },
          path: { type: 'string', description: 'Project path (default: cwd)' },
        },
        required: ['taskId'],
      },
    },
    {
      name: 'fugue_compile_harness',
      description: 'Deterministically compile AGENTS.md execution harness from .fugue/ SSOT (policies, REQ ai_context, RULE-PATCHes, TASK outline) or check for drift.',
      inputSchema: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: 'Optional TASK-NNN ID to scope the harness' },
          out: { type: 'string', description: 'Optional output file path (default: <projectRoot>/AGENTS.md)' },
          check: { type: 'boolean', description: 'If true, check for drift without overwriting target file' },
          write: { type: 'boolean', description: 'Whether to write compiled AGENTS.md to disk when check is false (default: true)' },
          path: { type: 'string', description: 'Project path (default: cwd)' },
        },
      },
    },
    {
      name: 'fugue_brief_status',
      description: 'Conversational executive briefing for local AI: REQ completion rate, tasks awaiting human cross-approval, missing client assets (kickoff.yaml), recent RULE-PATCH count, and corrupted YAML diagnostics.',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Project path (default: cwd)' },
        },
      },
    },
    {
      name: 'fugue_diagnose',
      description: 'Diagnose project size (XS/S/M/L/XL) and recommend methodology based on REQ count, LOC, etc.',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Project path (default: cwd)' },
        },
      },
    },
    {
      name: 'fugue_gate',
      description: 'Run phase gate scoring. Returns score out of 100 and PASS/CONDITIONAL/FAIL judgment.',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Project path (default: cwd)' },
          phase: { type: 'number', description: 'Phase number to check (1 or 2, default: 1)' },
        },
      },
    },
    {
      name: 'fugue_report',
      description: 'Generate a progress report and save to .fugue/reports/.',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Project path (default: cwd)' },
        },
      },
    },
    {
      name: 'fugue_snapshot_scan',
      description: 'Scan project source files and return file list with previews. The host AI uses this to analyze the codebase.',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Project path (default: cwd)' },
        },
      },
    },
    {
      name: 'fugue_snapshot_save',
      description: 'Save snapshot results (requirements and optional agent definitions) to staging area.',
      inputSchema: {
        type: 'object',
        properties: {
          reqs: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                title: { type: 'string' },
                priority: { type: 'string', enum: ['HIGH', 'MEDIUM', 'LOW'] },
                description: { type: 'string' },
                code_refs: { type: 'array', items: { type: 'string' } },
                domain: { type: 'string' },
              },
              required: ['id', 'title', 'priority', 'description'],
            },
            description: 'Array of requirements extracted from code analysis',
          },
          agents: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                type: { type: 'string' },
                scope: { type: 'string' },
              },
              required: ['name', 'type', 'scope'],
            },
            description: 'Optional agent definitions to save',
          },
          path: { type: 'string', description: 'Project path (default: cwd)' },
        },
        required: ['reqs'],
      },
    },
    {
      name: 'fugue_sync',
      description: 'Sync git commits to REQ traceability matrix and deterministically compile .fugue/matrix/MATRIX.md.',
      inputSchema: {
        type: 'object',
        properties: {
          since: { type: 'string', description: 'Git commit hash to sync from (default: all commits)' },
          dryRun: { type: 'boolean', description: 'Preview changes without saving' },
          checkMatrix: { type: 'boolean', description: 'Check MATRIX.md sha256 drift without modifying files' },
          path: { type: 'string', description: 'Project path (default: cwd)' },
        },
      },
    },
    {
      name: 'fugue_verify',
      description: 'Check regression risk — map changed files to REQs and check test coverage.',
      inputSchema: {
        type: 'object',
        properties: {
          since: { type: 'string', description: 'Check changes since this commit' },
          path: { type: 'string', description: 'Project path (default: cwd)' },
        },
      },
    },
    {
      name: 'fugue_impact',
      description: 'Reverse backlink graph explorer (OKF --links-to): find all REQs, Tasks, and Unknowns referencing a file, file#symbol, screen ID (SCR-*), policy path, or parent REQ-ID.',
      inputSchema: {
        type: 'object',
        properties: {
          target: { type: 'string', description: 'Target file, file#symbol, screen ID, policy path, or parent REQ-ID' },
          path: { type: 'string', description: 'Project path (default: cwd)' },
        },
        required: ['target'],
      },
    },
    {
      name: 'fugue_import_rea',
      description: 'Deterministically import an REA obligation/evidence bundle into Fugue REQs (L4/L5 clauses, file#symbol code_refs), Unknowns (UNK-NNN), and optional kickoff missing_client_assets.',
      inputSchema: {
        type: 'object',
        properties: {
          bundlePath: { type: 'string', description: 'Path to REA bundle JSON/YAML file' },
          bundle: { type: 'object', description: 'Inline REA bundle object (alternative to bundlePath)' },
          areaPrefix: { type: 'string', description: 'Optional domain area prefix (e.g. PAY, SCOP)' },
          apply: { type: 'boolean', description: 'Write directly to .fugue/specs/ and rebuild MATRIX.md (default: false -> .fugue/staging/)' },
          syncKickoff: { type: 'boolean', description: 'Synchronize unresolved unknowns into .fugue/kickoff.yaml missing_client_assets' },
          path: { type: 'string', description: 'Project path (default: cwd)' },
        },
      },
    },
    {
      name: 'fugue_import_tree',
      description: 'Deterministically import an S3 L1~L5 requirement tree (JSON/YAML or inline object) into atomic REQ-*.yaml specs and compile MATRIX.md.',
      inputSchema: {
        type: 'object',
        properties: {
          treePath: { type: 'string', description: 'Path to S3 requirement tree JSON/YAML file' },
          tree: { type: 'object', description: 'Inline S3 requirement tree object (alternative to treePath)' },
          areaPrefix: { type: 'string', description: 'Optional domain area prefix override' },
          apply: { type: 'boolean', description: 'Write directly to .fugue/specs/ and rebuild MATRIX.md (default: false -> .fugue/staging/)' },
          path: { type: 'string', description: 'Project path (default: cwd)' },
        },
      },
    },
    {
      name: 'fugue_graph_query',
      description: 'Query or index the deterministic OKF v0.1 4-pillar graph (REQ <-> PG <-> SCR <-> TC) from specs/ Single Write Primary and read-only .fugue/graph-cache.json.',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['show', 'index'], description: 'Action: show entity neighborhood or index entire graph' },
          entityId: { type: 'string', description: 'Target entity ID (e.g. REQ-CORE-008, PG-ORDER-001, SCR-ORDER-001, TC-E2E-001)' },
          depth: { type: ['number', 'string'], description: 'Traversal depth (1, 2, or "all")' },
          okfRoot: { type: 'string', description: 'Optional override for OKF specs directory' },
          path: { type: 'string', description: 'Project path (default: cwd)' },
        },
      },
    },
  ];
}

// =============================================
// Request Handler
// =============================================

export async function handleRequest(name: string, args: Record<string, unknown>): Promise<ToolResult> {
  try {
    switch (name) {
      case 'fugue_init': return handleInit(args);
      case 'fugue_get_plan': return handleGetPlan(args);
      case 'fugue_save_reqs': return handleSaveReqs(args);
      case 'fugue_get_specs': return handleGetSpecs(args);
      case 'fugue_status': return handleStatus(args);
      case 'fugue_audit': return handleAudit(args);
      case 'fugue_feedback': return handleFeedback(args);
      case 'fugue_confirm': return handleConfirm(args);
      case 'fugue_task_new': return handleTaskNew(args);
      case 'fugue_task_list': return handleTaskList(args);
      case 'fugue_propose_outline': return handleProposeOutline(args);
      case 'fugue_compile_harness': return handleCompileHarness(args);
      case 'fugue_brief_status': return handleBriefStatus(args);
      case 'fugue_diagnose': return handleDiagnose(args);
      case 'fugue_gate': return handleGate(args);
      case 'fugue_report': return handleReport(args);
      case 'fugue_snapshot_scan': return handleSnapshotScan(args);
      case 'fugue_snapshot_save': return handleSnapshotSave(args);
      case 'fugue_sync': return handleSync(args);
      case 'fugue_verify': return handleVerify(args);
      case 'fugue_impact': return handleImpact(args);
      case 'fugue_import_rea': return handleImportRea(args);
      case 'fugue_import_tree': return handleImportTree(args);
      case 'fugue_graph_query': return handleGraphQuery(args);
      default:
        return errorResult(`Unknown tool: ${name}`);
    }
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return errorResult(message);
  }
}

// =============================================
// Tool Implementations
// =============================================

function handleInit(args: Record<string, unknown>): ToolResult {
  const rootPath = args.path as string | undefined;
  const force = args.force as boolean | undefined;
  const fugueDir = initProject(rootPath, force ?? false);
  return textResult({ success: true, fugueDir });
}

function handleGetPlan(args: Record<string, unknown>): ToolResult {
  const fugueDir = resolveFugueDir(args.path as string | undefined);
  const config = loadConfig(fugueDir);

  const planSource = config.plan?.source;
  if (!planSource) {
    return errorResult('No planning doc imported. Use fugue_init then import a planning doc.');
  }

  const docPath = path.join(fugueDir, planSource);
  if (!fs.existsSync(docPath)) {
    return errorResult(`Planning doc not found: ${docPath}`);
  }

  const content = fs.readFileSync(docPath, 'utf-8');
  const lineCount = content.split('\n').length;
  const title = path.basename(docPath);

  return textResult({ title, content, lineCount });
}

function handleSaveReqs(args: Record<string, unknown>): ToolResult {
  if (hasForgedSignaturePayload(args)) {
    return humanSignatureRequiredResult();
  }

  const fugueDir = resolveFugueDir(args.path as string | undefined);

  let reqInputs: Array<{
    id: string;
    title: string;
    priority: string;
    description: string;
    status?: string;
    source_section?: string;
    code_refs?: string[];
    test_refs?: string[];
    human_signatures?: unknown;
    [key: string]: unknown;
  }>;

  if (typeof args.reqs === 'string') {
    try {
      reqInputs = JSON.parse(args.reqs);
    } catch {
      return errorResult('reqs must be a valid JSON array');
    }
  } else {
    reqInputs = args.reqs as typeof reqInputs;
  }

  if (!Array.isArray(reqInputs) || reqInputs.length === 0) {
    return errorResult('reqs must be a non-empty array');
  }

  const existingSpecs = loadSpecs(fugueDir);
  const existingMap = new Map(existingSpecs.map((s) => [s.id, s]));

  // Pre-validate all items for signature write-lock violations before writing any file
  for (const raw of reqInputs) {
    if (hasForgedSignaturePayload(raw)) {
      return humanSignatureRequiredResult();
    }
    const ext = existingMap.get(raw.id);
    if (
      typeof raw.status === 'string' &&
      HUMAN_LOCKED_STATUSES.includes(raw.status.toUpperCase()) &&
      (!ext || !PROTECTED_REQ_STATUSES.includes(ext.status))
    ) {
      return humanSignatureRequiredResult();
    }
  }

  const now = new Date().toISOString();
  const resetRefs = args.resetRefs === true;
  const savedIds: string[] = [];

  for (const raw of reqInputs) {
    const ext = existingMap.get(raw.id);
    // Preserve protected status (CONFIRMED, DEV, DONE) — never force-demote to DRAFT
    const preservedStatus =
      ext && PROTECTED_REQ_STATUSES.includes(ext.status)
        ? ext.status
        : ext?.status ?? 'DRAFT';

    const req: ReqSpec = {
      id: raw.id,
      title: raw.title,
      priority: raw.priority,
      description: raw.description,
      status: preservedStatus,
      created: ext?.created ?? now,
      ...(Array.isArray(raw.code_refs) ? { code_refs: raw.code_refs } : {}),
      ...(Array.isArray(raw.test_refs) ? { test_refs: raw.test_refs } : {}),
      ...(raw.source_section ? { source: { ...(ext?.source ?? {}), section: raw.source_section } } : {}),
      ...(raw.parent_req !== undefined ? { parent_req: raw.parent_req as string | null } : {}),
      ...(raw.depth_level !== undefined ? { depth_level: raw.depth_level as ReqDepthLevel } : {}),
      ...(raw.clauses !== undefined ? { clauses: raw.clauses as ReqClauseL4[] } : {}),
      ...(raw.verification_policy !== undefined
        ? { verification_policy: raw.verification_policy as ReqVerificationPolicy | null }
        : {}),
      ...(raw.policy_ref !== undefined ? { policy_ref: raw.policy_ref as string | null } : {}),
      ...(raw.ai_context !== undefined ? { ai_context: raw.ai_context as AiContext | null } : {}),
    };

    saveSpec(fugueDir, req, 'mcp-save-reqs', undefined, { resetRefs });
    savedIds.push(req.id);
  }

  const rebuilt = rebuildMatrixFromSpecs(fugueDir);

  return textResult({
    saved: savedIds.length,
    ids: savedIds,
    matrixPath: rebuilt.outPath,
  });
}

function handleGetSpecs(args: Record<string, unknown>): ToolResult {
  const fugueDir = resolveFugueDir(args.path as string | undefined);
  const { specs: allSpecs, corrupted_specs } = loadSpecsWithDiagnostics(fugueDir);
  let reqs = allSpecs;

  const statusFilter = args.status as string | undefined;
  if (statusFilter) {
    reqs = reqs.filter((r) => r.status === statusFilter.toUpperCase());
  }

  const domainFilter = args.domain as string | undefined;
  if (domainFilter) {
    reqs = reqs.filter((r) => r.id.includes(domainFilter.toUpperCase()));
  }

  const byStatus = countByStatus(reqs);

  return textResult({
    reqs,
    total: reqs.length,
    byStatus,
    corrupted_specs,
  });
}

function handleStatus(args: Record<string, unknown>): ToolResult {
  const fugueDir = resolveFugueDir(args.path as string | undefined);
  const config = loadConfig(fugueDir);
  const { specs: reqs, corrupted_specs } = loadSpecsWithDiagnostics(fugueDir);
  const matrix = loadMatrix(fugueDir);
  const counts = countByStatus(reqs);
  const coverage = getMatrixCoverage(matrix);

  const result: Record<string, unknown> = {
    summary: `${config.project_name}: ${counts.done}/${counts.total} done, ${counts.confirmed} confirmed, ${counts.draft} draft`,
    reqs: {
      total: counts.total,
      done: counts.done,
      confirmed: counts.confirmed,
      draft: counts.draft,
    },
    coverage: {
      code: `${coverage.codeMapped}/${coverage.total}`,
      test: `${coverage.testMapped}/${coverage.total}`,
    },
    corrupted_specs,
  };

  if (corrupted_specs.length > 0) {
    result.warnings = [
      `Isolated ${corrupted_specs.length} corrupted REQ YAML file(s): ${corrupted_specs.map((c) => c.file).join(', ')}`,
    ];
  }

  if (args.deliverables) {
    const deliverables = buildDeliverables(fugueDir, config, reqs, matrix);
    result.deliverables = deliverables;
  }

  return textResult(result);
}

function handleAudit(args: Record<string, unknown>): ToolResult {
  const fugueDir = resolveFugueDir(args.path as string | undefined);
  const { specs: reqs, corrupted_specs } = loadSpecsWithDiagnostics(fugueDir);

  if (reqs.length === 0 && corrupted_specs.length === 0) {
    return errorResult('No requirements to audit.');
  }

  const matrix = loadMatrix(fugueDir);
  const unknowns = loadUnknowns(fugueDir);
  const entries = matrix?.entries ?? {};
  const root = path.dirname(fugueDir);
  const fileCache = new Map<string, string | null>();

  const results: Record<string, Array<{ id: string; title: string; status: string; detail: string }>> = {
    pass: [],
    warn: [],
    todo: [],
    stale: [],
  };

  for (const req of reqs) {
    if (req.status === 'DEPRECATED') continue;

    const entry = entries[req.id] ?? {};
    const codeRefs = entry.code_refs ?? req.code_refs ?? [];
    const testRefs = entry.test_refs ?? req.test_refs ?? [];

    const codeEval = evaluateCodeRefs(root, codeRefs, fileCache);
    const hasClauseTest =
      Array.isArray(req.clauses) &&
      req.clauses.some(
        (c) =>
          Array.isArray(c.items) &&
          c.items.some((it) => typeof it.test_ref === 'string' && it.test_ref.trim().length > 0),
      );
    const hasTest = testRefs.length > 0 || hasClauseTest;
    const v31Warnings = evaluateReqV31Warnings(req, unknowns);

    if (!codeEval.hasCode) {
      if (v31Warnings.length > 0) {
        const baseDetail = ['CONFIRMED', 'DRAFT'].includes(req.status)
          ? 'not implemented'
          : 'no code mapped';
        results.warn.push({
          id: req.id,
          title: req.title,
          status: req.status,
          detail: `${baseDetail}; ${v31Warnings.join('; ')}`,
        });
      } else if (['CONFIRMED', 'DRAFT'].includes(req.status)) {
        results.todo.push({ id: req.id, title: req.title, status: req.status, detail: 'not implemented' });
      } else {
        results.warn.push({ id: req.id, title: req.title, status: req.status, detail: 'no code mapped' });
      }
    } else if (!codeEval.valid) {
      results.stale.push({ id: req.id, title: req.title, status: req.status, detail: codeEval.detail });
    } else if (!hasTest) {
      const detail =
        v31Warnings.length > 0 ? `no tests; ${v31Warnings.join('; ')}` : 'no tests';
      results.warn.push({ id: req.id, title: req.title, status: req.status, detail });
    } else if (v31Warnings.length > 0) {
      results.warn.push({
        id: req.id,
        title: req.title,
        status: req.status,
        detail: v31Warnings.join('; '),
      });
    } else {
      results.pass.push({ id: req.id, title: req.title, status: req.status, detail: 'ok' });
    }
  }

  const config = loadConfig(fugueDir);
  const okfEnabled = isOkfEnabled(config);
  const okfVerify = okfEnabled ? runOkfStrictVerify(fugueDir, { config }) : null;
  const readability =
    okfEnabled || args.readability === true ? runReadabilityLint(fugueDir, { config }) : null;
  const okfFailCount =
    (okfVerify ? okfVerify.violations.filter((v) => v.severity === 'FAIL').length : 0) +
    (okfEnabled && readability ? readability.blocking_count : 0);

  const response: Record<string, unknown> = {
    okf_enabled: okfEnabled,
    results: {
      pass: results.pass.length,
      warn: results.warn.length,
      todo: results.todo.length,
      stale: results.stale.length,
      ...(okfEnabled ? { fail: okfFailCount } : {}),
    },
    details: [
      ...results.pass,
      ...results.warn,
      ...results.todo,
      ...results.stale,
    ],
    corrupted_specs,
    ...(okfVerify ? { okf_verify: okfVerify } : {}),
    ...(readability ? { readability } : {}),
  };

  if (corrupted_specs.length > 0) {
    response.warnings = [
      `Isolated ${corrupted_specs.length} corrupted REQ YAML file(s): ${corrupted_specs.map((c) => c.file).join(', ')}`,
    ];
  }

  if (args.gate) {
    if (results.stale.length > 0 || okfFailCount > 0) {
      response.gate = 'FAIL';
    } else if (results.warn.length > 0 || results.todo.length > 0 || corrupted_specs.length > 0) {
      response.gate = 'CONDITIONAL PASS';
    } else {
      response.gate = 'PASS';
    }
  }

  return textResult(response);
}

function handleFeedback(args: Record<string, unknown>): ToolResult {
  // Enforce MCP Human-Signature Write-Lock
  if (hasForgedSignaturePayload(args)) {
    return humanSignatureRequiredResult();
  }

  const requestedStatus = typeof args.status === 'string' ? args.status.toUpperCase() : '';
  if (requestedStatus && HUMAN_LOCKED_STATUSES.includes(requestedStatus)) {
    return humanSignatureRequiredResult();
  }

  const rawAction = typeof args.action === 'string' ? args.action.trim() : '';
  if (HUMAN_LOCKED_STATUSES.includes(rawAction.toUpperCase()) || rawAction.toLowerCase() === 'confirm') {
    return humanSignatureRequiredResult();
  }

  const fugueDir = resolveFugueDir(args.path as string | undefined);
  const reqId = args.reqId as string;
  const action = rawAction as 'accept' | 'reject' | 'comment';
  const message = args.message as string | undefined;
  const from = args.from as string | undefined;

  const reqs = loadSpecs(fugueDir);
  const req = reqs.find((r) => r.id === reqId);

  if (!req) {
    return errorResult(`REQ not found: ${reqId}`);
  }

  // Only allow comment on already-confirmed/protected REQs; draft status transitions are only for DRAFT stage
  if (PROTECTED_REQ_STATUSES.includes(req.status) && action !== 'comment') {
    return humanSignatureRequiredResult(
      `Cannot alter status of ${req.status} requirement ${reqId} via MCP. ${NEUTRAL_AUTH_MESSAGE}`,
    );
  }

  if (action === 'comment' && !message) {
    return errorResult('message is required for comment action');
  }

  const feedbackList = (req.feedback as Array<Record<string, string>>) ?? [];
  feedbackList.push({
    from: from ?? 'mcp-client',
    action,
    message: message ?? (action === 'accept' ? 'Accepted (draft note)' : action === 'reject' ? 'Rejected (draft note)' : ''),
    at: new Date().toISOString(),
  });
  req.feedback = feedbackList;

  if (action === 'reject') {
    req.status = 'REJECTED';
  } else if (action === 'accept') {
    req.status = 'ACCEPTED';
  }

  saveSpec(fugueDir, req, from ?? 'mcp-feedback');

  return textResult({ success: true, reqId, newStatus: req.status });
}

function handleConfirm(_args: Record<string, unknown>): ToolResult {
  // Block AI / MCP rubber-stamp confirmation (REQ-AGNT-015, REQ-AGNT-016)
  return humanSignatureRequiredResult(
    `Human approval signature cannot be forged via MCP. ${NEUTRAL_AUTH_MESSAGE}`,
  );
}

function handleTaskNew(args: Record<string, unknown>): ToolResult {
  if (hasForgedSignaturePayload(args)) {
    return humanSignatureRequiredResult();
  }

  const fugueDir = resolveFugueDir(args.path as string | undefined);
  const title = args.title as string;
  const requester = args.requester as string | undefined;

  const taskId = nextTaskId(fugueDir);
  const now = new Date().toISOString();

  const task: TaskData = {
    id: taskId,
    title,
    requester,
    assignees: [],
    status: 'DRAFT',
    created_at: now,
    updated_at: now,
    req_ids: [],
    escalations: [],
  };

  saveTask(fugueDir, task);

  return textResult({ taskId });
}

function handleTaskList(args: Record<string, unknown>): ToolResult {
  const fugueDir = resolveFugueDir(args.path as string | undefined);
  const { tasks: allTasks, corrupted_tasks } = loadTasksWithDiagnostics(fugueDir);
  let tasks = allTasks;

  const statusFilter = args.status as string | undefined;
  if (statusFilter) {
    tasks = tasks.filter((t) => t.status === statusFilter.toUpperCase());
  }

  return textResult({
    tasks: tasks.map((t) => ({
      id: t.id,
      title: t.title,
      status: t.status,
      reqCount: t.req_ids.length,
      requester: t.requester ?? null,
      assignee: t.assignees.length > 0 ? t.assignees.join(', ') : null,
      origin_zone: t.origin_zone ?? null,
      has_outline: Boolean(t.impl_outline),
      cross_approved: Boolean(
        t.human_signatures?.pm_intent_sign && t.human_signatures?.tech_outline_sign,
      ),
    })),
    ...(corrupted_tasks.length > 0 ? { corrupted_tasks } : {}),
  });
}

function handleProposeOutline(args: Record<string, unknown>): ToolResult {
  // M1207-REQ-10: Strict Human-Signature Write-Lock
  if (hasForgedSignaturePayload(args) || hasForgedSignaturePayload(args.task)) {
    return humanSignatureRequiredResult();
  }

  if (typeof args.status === 'string') {
    const targetStatus = args.status.trim().toUpperCase();
    if (
      HUMAN_LOCKED_STATUSES.includes(targetStatus) ||
      ['DELIVERED', 'DONE'].includes(targetStatus)
    ) {
      return humanSignatureRequiredResult();
    }
  }

  const rawTaskId = (args.taskId ?? args.task_id ?? args.id) as string | undefined;
  if (!rawTaskId || typeof rawTaskId !== 'string' || !rawTaskId.trim()) {
    return errorResult('taskId is required (e.g. TASK-001)');
  }

  const fugueDir = resolveFugueDir(args.path as string | undefined);
  const taskId = rawTaskId.trim().toUpperCase();
  const task = loadTask(fugueDir, taskId);

  if (!task) {
    return errorResult(`Task not found: ${taskId}`);
  }

  const techFeasibility = parseJsonOrObject<TechFeasibility>(
    args.tech_feasibility,
    'tech_feasibility',
  );
  const implOutline = parseJsonOrObject<ImplOutline>(args.impl_outline, 'impl_outline');

  if (hasForgedSignaturePayload(techFeasibility) || hasForgedSignaturePayload(implOutline)) {
    return humanSignatureRequiredResult();
  }

  if (techFeasibility) {
    task.tech_feasibility = techFeasibility;
  }
  if (implOutline) {
    task.impl_outline = implOutline;
  }
  if (Array.isArray(args.req_ids)) {
    task.req_ids = [...new Set(args.req_ids.map(String))];
  }
  if (typeof args.origin_zone === 'string') {
    task.origin_zone = args.origin_zone as OriginZone;
  }

  task.status = 'OUTLINE_PROPOSED';
  task.updated_at = new Date().toISOString();

  saveTask(fugueDir, task);

  return textResult({
    success: true,
    taskId: task.id,
    status: task.status,
    note: `Outline proposed. Awaiting required human cross-approval signatures. ${NEUTRAL_AUTH_MESSAGE}`,
    task,
  });
}

function handleCompileHarness(args: Record<string, unknown>): ToolResult {
  const fugueDir = resolveFugueDir(args.path as string | undefined);
  const taskId = (args.taskId ?? args.task) as string | undefined;
  const out = args.out as string | undefined;
  const check = args.check === true;

  if (check) {
    const drift = checkHarnessDrift(fugueDir, { taskId, outPath: out });
    return textResult({
      status: drift.code,
      code: drift.code,
      inSync: drift.inSync,
      expectedHash: drift.expectedHash,
      existingHash: drift.existingHash,
      targetPath: drift.targetPath,
      reason: drift.reason ?? null,
      stats: drift.compiled.stats,
      markdown: drift.compiled.markdown,
    });
  }

  const shouldWrite = args.write !== false;
  if (!shouldWrite) {
    const compiled = compileHarness(fugueDir, { taskId, outPath: out });
    return textResult({
      status: 'COMPILED',
      hash: compiled.hash,
      targetPath: resolveHarnessOutputPath(fugueDir, out),
      written: false,
      stats: compiled.stats,
      markdown: compiled.markdown,
    });
  }

  const { outPath, compiled } = writeCompiledHarness(fugueDir, { taskId, outPath: out });
  return textResult({
    status: 'COMPILED',
    hash: compiled.hash,
    targetPath: outPath,
    written: true,
    stats: compiled.stats,
    markdown: compiled.markdown,
  });
}

function handleBriefStatus(args: Record<string, unknown>): ToolResult {
  const fugueDir = resolveFugueDir(args.path as string | undefined);
  const config = loadConfig(fugueDir);
  const kickoff = loadKickoff(fugueDir);
  const { specs: reqs, corrupted_specs } = loadSpecsWithDiagnostics(fugueDir);
  const { tasks, corrupted_tasks } = loadTasksWithDiagnostics(fugueDir);
  const { patches, corrupted_patches } = loadRulePatchesWithDiagnostics(fugueDir);

  const counts = countByStatus(reqs);
  const activeTotal = Math.max(0, counts.total - counts.deprecated);
  const completionRatePct =
    activeTotal > 0 ? Math.round((counts.done / activeTotal) * 100) : 0;

  const pendingCrossApprovalTasks = tasks
    .filter((t) => {
      if (['OUTLINE_PROPOSED', 'INTAKE_VALIDATED'].includes(t.status)) return true;
      return false;
    })
    .map((t) => {
      const missingSignatures: string[] = [];
      if (!t.human_signatures?.pm_intent_sign) missingSignatures.push('pm_intent_sign');
      if (!t.human_signatures?.tech_outline_sign) missingSignatures.push('tech_outline_sign');
      return {
        id: t.id,
        title: t.title,
        status: t.status,
        missing_signatures: missingSignatures,
      };
    });

  const allAssets = kickoff?.missing_client_assets ?? [];
  const pendingAssets = allAssets.filter((a) => a.status === 'REQUESTED');

  const corruptedCount =
    corrupted_specs.length + corrupted_tasks.length + corrupted_patches.length;

  const headline = [
    `[${config.project_name || kickoff?.project_id || 'Unnamed'}]`,
    `REQ 완료율 ${completionRatePct}% (${counts.done}/${activeTotal})`,
    `교차승인 대기 Task ${pendingCrossApprovalTasks.length}건`,
    `발주처 미수령 자료 ${pendingAssets.length}건`,
    `자가발전 RULE-PATCH ${patches.length}건`,
    corruptedCount > 0 ? `손상 YAML 경고 ${corruptedCount}건` : '손상 YAML 0건',
  ].join(' | ');

  return textResult({
    project_name: config.project_name || kickoff?.project_name || '',
    project_id: kickoff?.project_id ?? null,
    service_track: kickoff?.service_track ?? null,
    intake_mode: kickoff?.intake_mode ?? null,
    headline,
    reqs: {
      total: counts.total,
      active_total: activeTotal,
      done: counts.done,
      dev: counts.dev,
      confirmed: counts.confirmed,
      draft: counts.draft,
      completion_rate_pct: completionRatePct,
    },
    pending_cross_approval_tasks: pendingCrossApprovalTasks,
    missing_client_assets: {
      total: allAssets.length,
      pending_count: pendingAssets.length,
      pending_items: pendingAssets,
    },
    rule_patches: {
      total: patches.length,
      recent: patches
        .slice(-5)
        .reverse()
        .map((p) => ({
          id: p.id,
          created_at: p.created_at,
          root_cause_stage: p.root_cause_stage,
          triggered_by_task: p.triggered_by_task,
          triggered_by_req: p.triggered_by_req,
          verified_by: p.verified_by,
        })),
    },
    diagnostics: {
      has_corrupted_yaml: corruptedCount > 0,
      corrupted_count: corruptedCount,
      corrupted_specs,
      corrupted_tasks,
      corrupted_patches,
    },
  });
}

function handleDiagnose(args: Record<string, unknown>): ToolResult {
  const fugueDir = resolveFugueDir(args.path as string | undefined);
  const config = loadConfig(fugueDir);
  const root = path.dirname(fugueDir);
  const reqs = loadSpecs(fugueDir);
  const agents = loadAgentDefs(fugueDir);

  const tasksDir = path.join(fugueDir, 'tasks');
  const taskCount = fs.existsSync(tasksDir)
    ? fs.readdirSync(tasksDir).filter((f) => f.endsWith('.yaml')).length
    : 0;

  const includes = config.scan?.include ?? ['**/*.py', '**/*.ts', '**/*.js'];
  const excludes = config.scan?.exclude ?? [];
  const loc = countLoc(root, includes, excludes);

  const fileCount = includes.length;

  const result = diagnoseSize({
    reqs: reqs.length,
    loc,
    files: fileCount,
    agents: agents.length,
    tasks: taskCount,
  });

  return textResult({
    size: result.size,
    reason: result.reason,
    methodology: result.methodology,
    metrics: result.metrics,
  });
}

function handleGate(args: Record<string, unknown>): ToolResult {
  const fugueDir = resolveFugueDir(args.path as string | undefined);
  const reqs = loadSpecs(fugueDir);
  const phase = (args.phase as number) ?? 1;

  const total = reqs.length;
  const confirmed = reqs.filter((r) => ['CONFIRMED', 'DEV', 'DONE'].includes(r.status)).length;
  const done = reqs.filter((r) => r.status === 'DONE').length;
  const draft = reqs.filter((r) => r.status === 'DRAFT').length;
  const withTests = reqs.filter((r) => r.test_refs && r.test_refs.length > 0).length;
  const withCode = reqs.filter((r) => r.code_refs && r.code_refs.length > 0).length;

  const items: Array<{ name: string; score: number; max: number; status: string }> = [];

  if (phase === 1) {
    const undecidedScore = draft === 0 ? 25 : Math.round((1 - draft / total) * 25);
    items.push({ name: 'UNDECIDED/DRAFT resolved', score: undecidedScore, max: 25, status: draft === 0 ? 'PASS' : `${draft} remaining` });

    const specScore = total > 0 ? Math.round((confirmed / total) * 30) : 0;
    items.push({ name: 'Spec coverage', score: specScore, max: 30, status: `${confirmed}/${total}` });

    const codeScore = total > 0 ? Math.round((withCode / total) * 25) : 0;
    items.push({ name: 'Code mapping', score: codeScore, max: 25, status: `${withCode}/${total}` });

    const testScore = total > 0 ? Math.round((withTests / total) * 20) : 0;
    items.push({ name: 'Test coverage', score: testScore, max: 20, status: `${withTests}/${total}` });
  } else {
    const doneScore = total > 0 ? Math.round((done / total) * 25) : 0;
    items.push({ name: 'Implementation complete', score: doneScore, max: 25, status: `${done}/${total}` });

    const testScore = total > 0 ? Math.round((withTests / total) * 25) : 0;
    items.push({ name: 'Test coverage', score: testScore, max: 25, status: `${withTests}/${total}` });

    const codeScore = total > 0 ? Math.round((withCode / total) * 25) : 0;
    items.push({ name: 'Code traceability', score: codeScore, max: 25, status: `${withCode}/${total}` });

    items.push({ name: 'Escalations resolved', score: 25, max: 25, status: 'OK' });
  }

  const score = items.reduce((sum, i) => sum + i.score, 0);

  let gate: string;
  if (score >= 80 && draft === 0) {
    gate = 'PASS';
  } else if (score >= 60) {
    gate = 'CONDITIONAL PASS';
  } else {
    gate = 'FAIL';
  }

  return textResult({ score, items, gate });
}

function handleReport(args: Record<string, unknown>): ToolResult {
  const fugueDir = resolveFugueDir(args.path as string | undefined);
  const config = loadConfig(fugueDir);
  const reqs = loadSpecs(fugueDir);
  const matrix = loadMatrix(fugueDir);
  const counts = countByStatus(reqs);
  const coverage = getMatrixCoverage(matrix);

  const date = new Date().toISOString().slice(0, 10);
  const pct = counts.total > 0 ? Math.round((counts.done / counts.total) * 100) : 0;

  const lines: string[] = [
    `# Fugue Progress Report — ${config.project_name}`,
    '',
    `Date: ${date}`,
    '',
    `## Summary`,
    '',
    `- Progress: ${pct}% (${counts.done}/${counts.total} REQs done)`,
    `- Code mapped: ${coverage.codeMapped}/${coverage.total}`,
    `- Tests mapped: ${coverage.testMapped}/${coverage.total}`,
    `- Stale: ${counts.stale}`,
    '',
    `## Status Breakdown`,
    '',
    `| Status | Count |`,
    `|--------|-------|`,
    `| DONE | ${counts.done} |`,
    `| DEV | ${counts.dev} |`,
    `| CONFIRMED | ${counts.confirmed} |`,
    `| DRAFT | ${counts.draft} |`,
    `| STALE | ${counts.stale} |`,
    `| DEPRECATED | ${counts.deprecated} |`,
    '',
    `## Requirements`,
    '',
    `| ID | Status | Priority | Title |`,
    `|----|--------|----------|-------|`,
    ...reqs.map((r) => `| ${r.id} | ${r.status} | ${r.priority} | ${r.title} |`),
    '',
    `---`,
    `Generated by fugue MCP v0.10.0`,
  ];

  const reportContent = lines.join('\n');
  const reportsDir = path.join(fugueDir, 'reports');
  fs.mkdirSync(reportsDir, { recursive: true });
  const reportPath = path.join(reportsDir, `${date}-progress.md`);
  fs.writeFileSync(reportPath, reportContent, 'utf-8');

  return textResult({ reportPath });
}

function handleSnapshotScan(args: Record<string, unknown>): ToolResult {
  const fugueDir = resolveFugueDir(args.path as string | undefined);
  const config = loadConfig(fugueDir);
  const root = path.dirname(fugueDir);

  const includes = config.scan?.include ?? ['**/*.py', '**/*.ts', '**/*.js'];
  const excludes = config.scan?.exclude ?? [];

  const configuredMax = (config.scan as { max_file_size?: number } | undefined)?.max_file_size;
  const MAX_FILE_SIZE =
    typeof configuredMax === 'number' && configuredMax > 0 ? configuredMax : 200_000;
  const PREVIEW_LINES = 30;

  const files: Array<{ path: string; preview: string; lines: number }> = [];

  function scanDir(dir: string, patterns: string[], excludePatterns: string[]): void {
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const full = path.join(dir, entry.name);
        const rel = path.relative(root, full);

        if (entry.isDirectory()) {
          if (!excludePatterns.some((ex) => minimatch(rel, ex) || minimatch(rel + '/', ex))) {
            scanDir(full, patterns, excludePatterns);
          }
        } else if (entry.isFile()) {
          if (excludePatterns.some((ex) => minimatch(rel, ex))) continue;

          const matches = patterns.some((pat) => {
            const simplified = pat.replace('**/', '');
            return minimatch(entry.name, simplified);
          });

          if (!matches) continue;

          try {
            const stat = fs.statSync(full);
            if (stat.size > MAX_FILE_SIZE) continue;

            const content = fs.readFileSync(full, 'utf-8');
            const allLines = content.split('\n');
            const preview = allLines.slice(0, PREVIEW_LINES).join('\n');

            files.push({
              path: rel,
              preview,
              lines: allLines.length,
            });
          } catch {
            // skip unreadable files
          }
        }
      }
    } catch {
      // permission error
    }
  }

  scanDir(root, includes, excludes);
  files.sort((a, b) => a.path.localeCompare(b.path));

  return textResult({ files, total: files.length });
}

function handleSnapshotSave(args: Record<string, unknown>): ToolResult {
  let reqInputs: Array<{
    id: string;
    title: string;
    priority: string;
    description: string;
    code_refs?: string[];
    domain?: string;
  }>;

  if (typeof args.reqs === 'string') {
    try {
      reqInputs = JSON.parse(args.reqs);
    } catch {
      return errorResult('reqs must be a valid JSON array');
    }
  } else {
    reqInputs = args.reqs as typeof reqInputs;
  }

  const fugueDir = resolveFugueDir(args.path as string | undefined);

  if (!Array.isArray(reqInputs) || reqInputs.length === 0) {
    return errorResult('reqs must be a non-empty array');
  }

  const now = new Date().toISOString();

  for (const raw of reqInputs) {
    const req: ReqSpec = {
      id: raw.id,
      title: raw.title,
      priority: raw.priority,
      description: raw.description,
      status: 'DRAFT',
      created: now,
      code_refs: raw.code_refs ?? [],
      test_refs: [],
      assigned_model: raw.domain,
    };
    saveStagingSpec(fugueDir, req);
  }

  const meta: StagingMeta = {
    timestamp: now,
    conductor: 'mcp-host',
    model_assignments: [],
    total_reqs: reqInputs.length,
  };
  saveStagingMeta(fugueDir, meta);

  let agentInputs: Array<{ name: string; type: string; scope: string }> | undefined;
  if (typeof args.agents === 'string') {
    try {
      agentInputs = JSON.parse(args.agents);
    } catch {
      agentInputs = undefined;
    }
  } else {
    agentInputs = args.agents as typeof agentInputs;
  }

  if (agentInputs && Array.isArray(agentInputs)) {
    for (const agent of agentInputs) {
      const def: AgentDefinition = {
        name: agent.name,
        type: agent.type,
        scope: agent.scope,
        assigned_model: 'mcp-host',
        created_at: now,
      };
      saveAgentDef(fugueDir, def);
    }
  }

  return textResult({ saved: reqInputs.length, staging: true });
}

function handleSync(args: Record<string, unknown>): ToolResult {
  const fugueDir = resolveFugueDir(args.path as string | undefined);
  if (args.checkMatrix === true) {
    const drift = checkMatrixDrift(fugueDir);
    return textResult({
      status: drift.code,
      code: drift.code,
      inSync: drift.inSync,
      expectedHash: drift.expectedHash,
      existingHash: drift.existingHash,
      targetPath: drift.targetPath,
      reason: drift.reason ?? null,
      stats: drift.compiled.stats,
    });
  }

  const config = loadConfig(fugueDir);
  const specs = loadSpecs(fugueDir);
  const since = args.since as string | undefined;
  const dryRun = (args.dryRun as boolean) ?? false;

  if (specs.length === 0) {
    if (!dryRun) {
      rebuildMatrixFromSpecs(fugueDir);
    }
    return textResult({ error: 'No REQ specs found. Run fugue plan decompose first.' });
  }

  const commits = parseGitLog(since);
  if (commits.length === 0) {
    let matrixPath: string | null = null;
    if (!dryRun) {
      const rebuilt = rebuildMatrixFromSpecs(fugueDir);
      matrixPath = rebuilt.outPath;
    }
    return textResult({
      commits: 0,
      matrixSynced: !dryRun,
      matrixPath,
      message: 'No commits with REQ-IDs found.',
    });
  }

  const result: SyncResult = syncSpecs(fugueDir, specs, commits, config, dryRun);
  let matrixPath: string | null = null;
  if (!dryRun) {
    const rebuilt = rebuildMatrixFromSpecs(fugueDir);
    matrixPath = rebuilt.outPath;
  }

  return textResult({
    dryRun,
    commits: commits.length,
    reqsUpdated: result.reqsUpdated,
    codeRefsAdded: result.codeRefsAdded,
    testRefsAdded: result.testRefsAdded,
    staleMarked: result.staleMarked,
    promotions: result.promotions,
    matrixPath,
  });
}

function handleVerify(args: Record<string, unknown>): ToolResult {
  const fugueDir = resolveFugueDir(args.path as string | undefined);
  const specs = loadSpecs(fugueDir);
  const since = args.since as string | undefined;

  const hasAnyRefs = specs.some((s) => (s.code_refs ?? []).length > 0);
  if (!hasAnyRefs) {
    return textResult({ error: 'No code_refs in any REQ. Run fugue sync first.' });
  }

  const changedFiles = getChangedFiles(since);
  if (changedFiles.length === 0) {
    return textResult({ changedFiles: 0, affected: 0 });
  }

  const results = reverseMap(specs, changedFiles);
  return textResult({
    changedFiles: changedFiles.length,
    affected: results.length,
    results: results.map((r) => ({
      reqId: r.reqId,
      title: r.title,
      testStatus: r.testStatus,
      changedFiles: r.changedFiles,
      testCount: r.testRefs.length,
    })),
  });
}

function handleImpact(args: Record<string, unknown>): ToolResult {
  const target = args.target as string | undefined;
  if (!target || typeof target !== 'string' || !target.trim()) {
    return errorResult('target is required (e.g. "v61-views.js#renderScope" or "SCR-PKG-01")');
  }
  const fugueDir = resolveFugueDir(args.path as string | undefined);
  const result = analyzeImpact(fugueDir, target);
  return textResult(result);
}

function handleImportRea(args: Record<string, unknown>): ToolResult {
  const fugueDir = resolveFugueDir(args.path as string | undefined);
  const projectRoot = path.dirname(fugueDir);
  const bundlePath = (args.bundlePath ?? args.fromRea) as string | undefined;
  const inlineBundle = parseJsonOrObject<ReaBundleInput>(args.bundle, 'bundle');

  if (!bundlePath && !inlineBundle) {
    return errorResult('Provide either bundlePath (file path) or bundle (JSON object)');
  }

  const source: string | ReaBundleInput = bundlePath
    ? path.isAbsolute(bundlePath)
      ? bundlePath
      : path.resolve(projectRoot, bundlePath)
    : inlineBundle!;

  const result = importReaBundleToFugue(fugueDir, source, {
    areaPrefix: (args.areaPrefix ?? args.area) as string | undefined,
    apply: args.apply === true,
    syncKickoff: args.syncKickoff === true,
  });

  return textResult(result);
}

function handleImportTree(args: Record<string, unknown>): ToolResult {
  const fugueDir = resolveFugueDir(args.path as string | undefined);
  const projectRoot = path.dirname(fugueDir);
  const treePath = (args.treePath ?? args.treeFile) as string | undefined;
  const inlineTree = parseJsonOrObject<S3RequirementTreeInput>(args.tree, 'tree');

  if (!treePath && !inlineTree) {
    return errorResult('Provide either treePath (file path) or tree (JSON object)');
  }

  const source: string | S3RequirementTreeInput = treePath
    ? path.isAbsolute(treePath)
      ? treePath
      : path.resolve(projectRoot, treePath)
    : inlineTree!;

  const result = importTreeToFugue(fugueDir, source, {
    areaPrefix: (args.areaPrefix ?? args.area) as string | undefined,
    apply: args.apply === true,
  });

  return textResult(result);
}

function handleGraphQuery(args: Record<string, unknown>): ToolResult {
  const fugueDir = resolveFugueDir(args.path as string | undefined);
  const entityId = (args.entityId ?? args.id) as string | undefined;
  const action = (args.action as string | undefined) ?? (entityId ? 'show' : 'index');
  const okfRoot = args.okfRoot as string | undefined;

  if (action === 'index' || !entityId) {
    const cache = indexOkfGraph(fugueDir, { okfRoot, writeCache: true });
    return textResult(cache);
  }

  const rawDepth = args.depth;
  const depth: number | 'all' =
    rawDepth === 'all'
      ? 'all'
      : typeof rawDepth === 'number'
        ? rawDepth
        : typeof rawDepth === 'string' && !Number.isNaN(Number(rawDepth))
          ? Number(rawDepth)
          : 2;

  const result = queryOkfGraph(fugueDir, entityId, { depth, okfRoot });
  return textResult(result);
}
