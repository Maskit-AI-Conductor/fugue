#!/usr/bin/env node

/**
 * Fugue MCP Server — using official @modelcontextprotocol/sdk.
 * Exposes fugue commands as tools for AI coding assistants.
 *
 * Does NOT call any LLM. All analysis is done by the host AI session.
 * This server only handles file I/O (read/write .fugue/ directory).
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { handleRequest } from './tools.js';

const server = new McpServer({
  name: 'fugue',
  version: '0.11.0',
});

// Helper: call handleRequest and return SDK-compatible result
async function call(name: string, args: Record<string, unknown>) {
  const result = await handleRequest(name, args);
  return {
    content: result.content as Array<{ type: 'text'; text: string }>,
    isError: result.isError,
  };
}

// Register all 23 tools with zod schemas (1:1 parity with getToolList() in tools.ts)
server.tool(
  'fugue_init',
  'Initialize .fugue/ in a project directory',
  { path: z.string().optional(), force: z.boolean().optional() },
  async (args) => call('fugue_init', args),
);

server.tool(
  'fugue_get_plan',
  'Get the imported planning document content',
  { path: z.string().optional() },
  async (args) => call('fugue_get_plan', args),
);

server.tool(
  'fugue_save_reqs',
  'Save requirements to .fugue/specs/ while preserving statuses, refs, v3.1 clauses, and history',
  {
    reqs: z
      .union([z.string(), z.array(z.record(z.string(), z.unknown()))])
      .describe('JSON array string or array of requirement objects'),
    resetRefs: z.boolean().optional(),
    path: z.string().optional(),
  },
  async (args) => call('fugue_save_reqs', args),
);

server.tool(
  'fugue_get_specs',
  'Get current requirements list',
  {
    path: z.string().optional(),
    status: z.string().optional(),
    domain: z.string().optional(),
  },
  async (args) => call('fugue_get_specs', args),
);

server.tool(
  'fugue_status',
  'Get project status summary',
  { path: z.string().optional(), deliverables: z.boolean().optional() },
  async (args) => call('fugue_status', args),
);

server.tool(
  'fugue_audit',
  'Run file & symbol-based audit and get results',
  { path: z.string().optional(), gate: z.boolean().optional() },
  async (args) => call('fugue_audit', args),
);

server.tool(
  'fugue_feedback',
  'Add draft feedback or comment to a REQ',
  {
    reqId: z.string(),
    action: z.enum(['accept', 'reject', 'comment']),
    message: z.string().optional(),
    from: z.string().optional(),
    path: z.string().optional(),
  },
  async (args) => call('fugue_feedback', args),
);

server.tool(
  'fugue_confirm',
  '[WRITE-LOCKED] Human requirement confirmation requires authenticated human signature via local Fugue CLI (TTY/Git signature) or configured external attestation provider',
  { path: z.string().optional() },
  async (args) => call('fugue_confirm', args),
);

server.tool(
  'fugue_task_new',
  'Create a new task in .fugue/tasks/',
  {
    title: z.string(),
    requester: z.string().optional(),
    path: z.string().optional(),
  },
  async (args) => call('fugue_task_new', args),
);

server.tool(
  'fugue_task_list',
  'List all tasks with status, REQ count, requester, and cross-approval status',
  { path: z.string().optional(), status: z.string().optional() },
  async (args) => call('fugue_task_list', args),
);

server.tool(
  'fugue_propose_outline',
  'Record draft tech_feasibility and impl_outline onto TASK-NNN and transition status to OUTLINE_PROPOSED',
  {
    taskId: z.string(),
    tech_feasibility: z.union([z.string(), z.record(z.string(), z.unknown())]).optional(),
    impl_outline: z.union([z.string(), z.record(z.string(), z.unknown())]).optional(),
    req_ids: z.array(z.string()).optional(),
    origin_zone: z
      .enum(['DIRECT_INTAKE', 'SANDBOX_PROMOTED', 'PR_REVERSE_INTAKE'])
      .optional(),
    path: z.string().optional(),
  },
  async (args) => call('fugue_propose_outline', args),
);

server.tool(
  'fugue_compile_harness',
  'Deterministically compile AGENTS.md execution harness from .fugue/ SSOT or check for drift',
  {
    taskId: z.string().optional(),
    out: z.string().optional(),
    check: z.boolean().optional(),
    write: z.boolean().optional(),
    path: z.string().optional(),
  },
  async (args) => call('fugue_compile_harness', args),
);

server.tool(
  'fugue_brief_status',
  'Conversational executive briefing: REQ completion rate, pending cross-approval tasks, missing client assets, RULE-PATCHes, and YAML diagnostics',
  { path: z.string().optional() },
  async (args) => call('fugue_brief_status', args),
);

server.tool(
  'fugue_diagnose',
  'Diagnose project size and methodology',
  { path: z.string().optional() },
  async (args) => call('fugue_diagnose', args),
);

server.tool(
  'fugue_gate',
  'Phase gate scoring',
  { path: z.string().optional(), phase: z.number().optional() },
  async (args) => call('fugue_gate', args),
);

server.tool(
  'fugue_report',
  'Generate progress report in .fugue/reports/',
  { path: z.string().optional() },
  async (args) => call('fugue_report', args),
);

server.tool(
  'fugue_snapshot_scan',
  'Scan project files for snapshot',
  { path: z.string().optional() },
  async (args) => call('fugue_snapshot_scan', args),
);

server.tool(
  'fugue_snapshot_save',
  'Save snapshot results to staging',
  {
    reqs: z
      .union([z.string(), z.array(z.record(z.string(), z.unknown()))])
      .describe('JSON array string or array of requirements'),
    agents: z
      .union([z.string(), z.array(z.record(z.string(), z.unknown()))])
      .optional()
      .describe('JSON array string or array of agent definitions'),
    path: z.string().optional(),
  },
  async (args) => call('fugue_snapshot_save', args),
);

server.tool(
  'fugue_sync',
  'Sync git commits to traceability matrix and deterministically compile MATRIX.md',
  {
    since: z.string().optional(),
    dryRun: z.boolean().optional(),
    checkMatrix: z.boolean().optional(),
    path: z.string().optional(),
  },
  async (args) => call('fugue_sync', args),
);

server.tool(
  'fugue_verify',
  'Check regression risk — map changed files to REQs and check test coverage',
  { since: z.string().optional(), path: z.string().optional() },
  async (args) => call('fugue_verify', args),
);

server.tool(
  'fugue_impact',
  'Reverse backlink graph explorer for file, file#symbol, screen ID, policy path, or parent REQ-ID',
  { target: z.string(), path: z.string().optional() },
  async (args) => call('fugue_impact', args),
);

server.tool(
  'fugue_import_rea',
  'Deterministically import REA obligation/evidence bundle into Fugue REQs and Unknowns',
  {
    bundlePath: z.string().optional(),
    bundle: z.union([z.string(), z.record(z.string(), z.unknown())]).optional(),
    areaPrefix: z.string().optional(),
    apply: z.boolean().optional(),
    syncKickoff: z.boolean().optional(),
    path: z.string().optional(),
  },
  async (args) => call('fugue_import_rea', args),
);

server.tool(
  'fugue_import_tree',
  'Deterministically import S3 L1~L5 requirement tree into atomic REQ-*.yaml specs and MATRIX.md',
  {
    treePath: z.string().optional(),
    tree: z.union([z.string(), z.record(z.string(), z.unknown())]).optional(),
    areaPrefix: z.string().optional(),
    apply: z.boolean().optional(),
    path: z.string().optional(),
  },
  async (args) => call('fugue_import_tree', args),
);

server.tool(
  'fugue_graph_query',
  'Query or index the deterministic OKF v0.1 4-pillar graph (REQ <-> PG <-> SCR <-> TC) from specs/ Single Write Primary',
  {
    action: z.enum(['show', 'index']).optional(),
    entityId: z.string().optional(),
    depth: z.union([z.number(), z.string()]).optional(),
    okfRoot: z.string().optional(),
    path: z.string().optional(),
  },
  async (args) => call('fugue_graph_query', args),
);

// Start
const transport = new StdioServerTransport();
await server.connect(transport);
