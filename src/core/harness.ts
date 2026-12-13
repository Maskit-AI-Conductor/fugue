/**
 * Deterministic one-way AGENTS.md Harness Compiler from .fugue/ SSOT.
 *
 * Inputs:
 *  1) .fugue/config.yaml & .fugue/kickoff.yaml
 *  2) .fugue/tasks/TASK-NNN.yaml (when --task specified)
 *  3) .fugue/policies/**\/*.md
 *  4) .fugue/specs/REQ-*.yaml (ai_context.summary, key_rules, common_mistakes)
 *  5) .fugue/changes/RULE-PATCH-*.yaml (self-evolved permanent rule patches)
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import { writeFileAtomic } from '../utils/yaml.js';
import {
  loadConfig,
  loadKickoff,
  loadTask,
  loadSpecs,
  loadRulePatches,
  loadUnknowns,
  type ReqSpec,
  type TaskData,
} from './project.js';
import { extractReqArea } from './matrix.js';

export const HARNESS_HASH_HEADER_REGEX = /^<!--\s*fugue-harness-sha256:\s*([0-9a-f]{64})\s*-->\n/;
export const MAX_POLICY_SECTION_CHARS = 4000;

export interface CompileHarnessOptions {
  taskId?: string;
  outPath?: string;
}

export interface CompiledPolicyEntry {
  relPath: string;
  fullPath: string;
  content: string;
  areas?: string[];
}

export interface CompiledHarness {
  hash: string;
  header: string;
  body: string;
  markdown: string;
  stats: {
    project_name: string;
    task_id: string | null;
    policies_count: number;
    reqs_count: number;
    rule_patches_count: number;
    missing_assets_pending: number;
    blocking_unknowns_count?: number;
  };
}

export interface HarnessDriftCheckResult {
  inSync: boolean;
  code: 'HARNESS_IN_SYNC' | 'HARNESS_DRIFT_DETECTED';
  expectedHash: string;
  existingHash: string | null;
  targetPath: string;
  reason?: string;
  compiled: CompiledHarness;
}

function compareLex(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function parsePolicyFrontmatterAreas(markdown: string): string[] | undefined {
  if (!markdown.startsWith('---\n')) return undefined;
  const endMatch = markdown.indexOf('\n---', 4);
  if (endMatch < 0) return undefined;
  const afterDelimiter = markdown.slice(endMatch + 4);
  if (afterDelimiter.length > 0 && !afterDelimiter.startsWith('\n')) return undefined;

  const yamlText = markdown.slice(4, endMatch);
  try {
    const parsed = yaml.load(yamlText);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return undefined;
    }
    const rawAreas = (parsed as Record<string, unknown>).areas;
    if (!Array.isArray(rawAreas)) return undefined;
    const areas = rawAreas
      .filter((a): a is string => typeof a === 'string' && a.trim().length > 0)
      .map((a) => a.trim().toUpperCase());
    return areas.length > 0 ? areas : undefined;
  } catch {
    return undefined;
  }
}

function slugifyHeading(text: string): string {
  return text
    .toLowerCase()
    .replace(/[`*_~]/g, '')
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s+/g, '-');
}

/**
 * Extract a single Markdown heading section (`# <heading>` .. right before next same/higher heading),
 * ignoring `#` lines inside fenced code blocks, and enforce a safe max character budget.
 */
export function extractMarkdownSection(
  markdownContent: string,
  headingAnchor: string,
  maxChars = MAX_POLICY_SECTION_CHARS,
): string | null {
  const query = headingAnchor.trim();
  if (!query) return null;

  const queryLower = query.toLowerCase();
  const querySlug = slugifyHeading(query);
  const lines = markdownContent.replace(/\r\n/g, '\n').split('\n');

  let inFence = false;
  let fenceMarker = '';
  let startIdx = -1;
  let targetLevel = 0;
  let endIdx = lines.length;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const markerChar = fenceMatch[1][0];
      if (!inFence) {
        inFence = true;
        fenceMarker = markerChar;
      } else if (markerChar === fenceMarker) {
        inFence = false;
        fenceMarker = '';
      }
      continue;
    }
    if (inFence) continue;

    const headingMatch = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (!headingMatch) continue;

    const level = headingMatch[1].length;
    const rawText = headingMatch[2].trim();
    const cleanText = rawText.replace(/[`*_~]/g, '').trim();
    const cleanLower = cleanText.toLowerCase();

    if (startIdx < 0) {
      const matched =
        rawText === query ||
        rawText.toLowerCase() === queryLower ||
        cleanLower === queryLower ||
        (querySlug.length > 0 && slugifyHeading(cleanText) === querySlug) ||
        cleanLower.endsWith(`. ${queryLower}`);
      if (matched) {
        startIdx = i;
        targetLevel = level;
      }
    } else if (level <= targetLevel) {
      endIdx = i;
      break;
    }
  }

  if (startIdx < 0) return null;

  let sliced = lines.slice(startIdx, endIdx).join('\n').trim();
  if (sliced.length > maxChars) {
    sliced = `${sliced.slice(0, maxChars).trimEnd()}\n...(truncated to ${maxChars} chars budget)`;
  }
  return sliced;
}

function resolvePolicyRefSectionSlice(
  policyRef: string | null | undefined,
  projectRoot: string,
  fuguePath: string,
): string | null {
  if (typeof policyRef !== 'string') return null;
  const hashIdx = policyRef.indexOf('#');
  if (hashIdx <= 0 || hashIdx >= policyRef.length - 1) return null;

  const relFile = policyRef.slice(0, hashIdx).trim();
  const anchor = policyRef.slice(hashIdx + 1).trim();
  if (!relFile || !anchor) return null;

  const candidates = [
    path.resolve(projectRoot, relFile),
    path.resolve(fuguePath, relFile),
    path.resolve(fuguePath, 'policies', relFile),
  ];

  const normalizedRoot = path.resolve(projectRoot);
  for (const cand of candidates) {
    if (cand !== normalizedRoot && !cand.startsWith(normalizedRoot + path.sep)) {
      continue;
    }
    try {
      if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
        const content = fs.readFileSync(cand, 'utf-8');
        const section = extractMarkdownSection(content, anchor);
        if (section) return section;
      }
    } catch {
      // ignore unreadable candidate
    }
  }
  return null;
}

/**
 * Recursively collect all .md files under .fugue/policies/ in deterministic POSIX path order.
 * If filterAreas is provided (task-scoped compilation), policies with `areas:` frontmatter
 * are included only when intersecting filterAreas; policies without `areas:` are always included.
 */
export function collectPolicyFiles(
  fuguePath: string,
  filterAreas?: Set<string>,
): CompiledPolicyEntry[] {
  const policiesRoot = path.join(fuguePath, 'policies');
  if (!fs.existsSync(policiesRoot)) return [];

  const collected: CompiledPolicyEntry[] = [];

  function walk(currentDir: string): void {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        const relPath = path
          .relative(fuguePath, fullPath)
          .split(path.sep)
          .join('/');
        const raw = fs.readFileSync(fullPath, 'utf-8').replace(/\r\n/g, '\n').trim();
        const areas = parsePolicyFrontmatterAreas(raw);
        if (filterAreas && areas && areas.length > 0) {
          const intersects = areas.some((a) => filterAreas.has(a));
          if (!intersects) continue;
        }
        collected.push({
          relPath,
          fullPath,
          content: raw,
          ...(areas ? { areas } : {}),
        });
      }
    }
  }

  walk(policiesRoot);
  collected.sort((a, b) => compareLex(a.relPath, b.relPath));
  return collected;
}

function formatSignatureStatus(
  label: string,
  sig:
    | {
        signed_by: string;
        role?: string;
        auth_channel: string;
        signed_at: string;
        verified_checklist: string[];
        comment?: string;
      }
    | null
    | undefined,
): string {
  if (!sig) {
    return `- **${label}**: UNSIGNED (Locked — authenticate via local Fugue CLI or configured external attestation provider)`;
  }
  const rolePart = sig.role ? ` (${sig.role})` : '';
  const checklistPart =
    sig.verified_checklist && sig.verified_checklist.length > 0
      ? ` | Verified: [${sig.verified_checklist.join(', ')}]`
      : '';
  const commentPart = sig.comment ? ` | Note: "${sig.comment}"` : '';
  return `- **${label}**: SIGNED by ${sig.signed_by}${rolePart} via \`${sig.auth_channel}\`${checklistPart}${commentPart}`;
}

function renderTaskSection(
  sectionNum: number,
  task: TaskData,
  missingReqIds: string[],
): string[] {
  const taskReqIds =
    Array.isArray(task.req_ids) && task.req_ids.length > 0
      ? task.req_ids
      : Array.isArray(task.spec_refs)
        ? task.spec_refs
        : [];
  const assignees = Array.isArray(task.assignees) ? task.assignees : [];
  const dependsOnTasks = Array.isArray(task.depends_on_tasks) ? task.depends_on_tasks : [];

  const lines: string[] = [];
  lines.push(`## ${sectionNum}. Active Task Scope & Cross-Approval Gate (${task.id})`);
  lines.push('');
  lines.push(`- **Task ID**: \`${task.id}\``);
  const externalId =
    task.external_req_id ?? task.external_ticket_id ?? task.external_ref?.id;
  if (externalId) {
    lines.push(`- **External Request ID**: \`${externalId}\``);
  }
  lines.push(`- **Title**: ${task.title}`);
  lines.push(`- **Status**: \`${task.status}\``);
  lines.push(`- **Origin Zone**: \`${task.origin_zone ?? 'DIRECT_INTAKE'}\``);
  if (task.requester) {
    lines.push(`- **Requester**: ${task.requester}`);
  }
  if (assignees.length > 0) {
    lines.push(`- **Assignees**: ${assignees.join(', ')}`);
  }
  lines.push(
    `- **Target REQs**: ${taskReqIds.length > 0 ? taskReqIds.map((id) => `\`${id}\``).join(', ') : '_(none)_'}`,
  );
  if (missingReqIds.length > 0) {
    lines.push(
      `- **Unresolved REQ References**: ${missingReqIds.map((id) => `\`${id}\``).join(', ')}`,
    );
  }
  if (dependsOnTasks.length > 0) {
    lines.push(
      `- **Depends On Tasks**: ${dependsOnTasks.map((id) => `\`${id}\``).join(', ')}`,
    );
  }

  lines.push('');
  lines.push('### Human Cross-Approval Signatures');
  lines.push(formatSignatureStatus('PM / Business Intent', task.human_signatures?.pm_intent_sign));
  lines.push(
    formatSignatureStatus('Human Tech Lead Outline', task.human_signatures?.tech_outline_sign),
  );
  if (task.human_signatures?.final_prod_sign) {
    lines.push(
      formatSignatureStatus('Final Production Release', task.human_signatures.final_prod_sign),
    );
  }

  if (task.tech_feasibility) {
    lines.push('');
    lines.push('### Selected Technical Feasibility Option');
    lines.push(`- **Selected Option**: \`${task.tech_feasibility.selected_option}\``);
    for (const opt of task.tech_feasibility.options_summary ?? []) {
      const marker = opt.id === task.tech_feasibility.selected_option ? ' (SELECTED)' : '';
      lines.push(`  - \`${opt.id}\`${marker} [Risk: ${opt.risk}]: ${opt.label}`);
    }
  }

  if (task.impl_outline) {
    const targetCodeRefs = Array.isArray(task.impl_outline.target_code_refs)
      ? task.impl_outline.target_code_refs
      : [];
    const schemaChanges = Array.isArray(task.impl_outline.schema_changes)
      ? task.impl_outline.schema_changes
      : [];
    const protectedReqsImpacted = Array.isArray(task.impl_outline.protected_reqs_impacted)
      ? task.impl_outline.protected_reqs_impacted
      : [];
    const lockedUiActions = Array.isArray(task.impl_outline.locked_ui_actions)
      ? task.impl_outline.locked_ui_actions
      : [];

    lines.push('');
    lines.push('### Approved Implementation Outline (Strict Scope Boundary)');
    if (task.impl_outline.summary) {
      lines.push(`- **Summary**: ${task.impl_outline.summary}`);
    }
    lines.push(
      `- **Allowed Target Code Refs**: ${
        targetCodeRefs.length > 0
          ? targetCodeRefs.map((r) => `\`${r}\``).join(', ')
          : '_(none specified)_'
      }`,
    );
    lines.push(
      `- **Approved Schema Changes**: ${
        schemaChanges.length > 0
          ? schemaChanges.join('; ')
          : '_(none — schema mutation forbidden)_'
      }`,
    );
    lines.push(
      `- **Protected REQs Impacted (Zero Regression Required)**: ${
        protectedReqsImpacted.length > 0
          ? protectedReqsImpacted.map((r) => `\`${r}\``).join(', ')
          : '_(none)_'
      }`,
    );
    if (lockedUiActions.length > 0) {
      lines.push('- **Locked UI Actions (Unapproved Mutation Forbidden)**:');
      for (const ui of lockedUiActions) {
        const nameLabel = ui.screen_name ? ` (${ui.screen_name})` : '';
        const uiActions = Array.isArray(ui.actions) ? ui.actions : [];
        lines.push(`  - \`${ui.screen_id}\`${nameLabel}: ${uiActions.join(', ')}`);
      }
    }
  }

  return lines;
}

function renderReqBlock(
  req: ReqSpec,
  projectRoot?: string,
  fuguePath?: string,
): string[] {
  const lines: string[] = [];
  lines.push(`### ${req.id}: ${req.title} [\`${req.status}\` | \`${req.priority}\`]`);

  if (req.parent_req) {
    const depthSuffix = req.depth_level ? ` (Depth: \`L${req.depth_level}\`)` : '';
    lines.push(`- **Parent Requirement**: \`${req.parent_req}\`${depthSuffix}`);
  }

  if (req.ai_context) {
    lines.push(`- **Summary**: ${req.ai_context.summary || req.title}`);
    if (Array.isArray(req.ai_context.key_rules) && req.ai_context.key_rules.length > 0) {
      lines.push('- **Key Rules**:');
      for (const rule of req.ai_context.key_rules) {
        lines.push(`  - ${rule}`);
      }
    }
    if (
      Array.isArray(req.ai_context.common_mistakes) &&
      req.ai_context.common_mistakes.length > 0
    ) {
      lines.push('- **Common Mistakes (FORBIDDEN)**:');
      for (const mistake of req.ai_context.common_mistakes) {
        lines.push(`  - ${mistake}`);
      }
    }
  } else {
    const firstParagraph = (req.description ?? '')
      .replace(/\r\n/g, '\n')
      .split('\n\n')[0]
      ?.replace(/\n+/g, ' ')
      .trim();
    if (firstParagraph) {
      lines.push(`- **Summary**: ${firstParagraph}`);
    }
  }

  if (Array.isArray(req.clauses) && req.clauses.length > 0) {
    lines.push('- **Structured Clauses (L4 → L5)**:');
    for (const clause of req.clauses) {
      const screenLabel = clause.screen_id ? ` [Screen: \`${clause.screen_id}\`]` : '';
      const lockedLabel =
        Array.isArray(clause.locked_actions) && clause.locked_actions.length > 0
          ? ` (Locked UI: ${clause.locked_actions.join(', ')})`
          : '';
      lines.push(`  - **[${clause.id}]** ${clause.title}${screenLabel}${lockedLabel}`);
      if (Array.isArray(clause.items)) {
        for (const item of clause.items) {
          const tags: string[] = [];
          if (item.case_kind) tags.push(item.case_kind);
          if (item.proof_type) tags.push(`proof:${item.proof_type}`);
          if (item.test_ref) tags.push(`test:${item.test_ref}`);
          const tagPart = tags.length > 0 ? ` [\`${tags.join(' | ')}\`]` : '';
          lines.push(`    - \`${item.id}\`${tagPart}: ${item.rule}`);
        }
      }
    }
  }

  if (Array.isArray(req.code_refs) && req.code_refs.length > 0) {
    lines.push(`- **Code Refs**: ${req.code_refs.map((r) => `\`${r}\``).join(', ')}`);
  }

  if (projectRoot && fuguePath && req.policy_ref) {
    const slicedSection = resolvePolicyRefSectionSlice(req.policy_ref, projectRoot, fuguePath);
    if (slicedSection) {
      lines.push(`- **Referenced Policy Section (\`${req.policy_ref}\`)**:`);
      for (const sLine of slicedSection.split('\n')) {
        lines.push(sLine.length > 0 ? `  > ${sLine}` : '  >');
      }
    }
  }

  return lines;
}

/**
 * Deterministically compile AGENTS.md harness from .fugue/ SSOT.
 */
export function compileHarness(
  fuguePath: string,
  opts?: CompileHarnessOptions,
): CompiledHarness {
  const projectRoot = path.dirname(fuguePath);
  const config = loadConfig(fuguePath);
  const kickoff = loadKickoff(fuguePath);
  const projectName =
    config.project_name || kickoff?.project_name || path.basename(projectRoot);

  let task: TaskData | null = null;
  if (opts?.taskId) {
    const normalizedTaskId = opts.taskId.trim().toUpperCase();
    task = loadTask(fuguePath, normalizedTaskId);
    if (!task) {
      throw new Error(`Task ${normalizedTaskId} not found in .fugue/tasks/`);
    }
  }

  const allSpecs = loadSpecs(fuguePath).sort((a, b) => compareLex(a.id, b.id));
  const rulePatches = loadRulePatches(fuguePath).sort((a, b) => compareLex(a.id, b.id));
  const allUnknowns = loadUnknowns(fuguePath).sort((a, b) => compareLex(a.id, b.id));

  let targetSpecs: ReqSpec[];
  const missingReqIds: string[] = [];
  let filterAreas: Set<string> | undefined;

  if (task) {
    const specMap = new Map(allSpecs.map((s) => [s.id, s]));
    const seen = new Set<string>();
    targetSpecs = [];
    const rawTaskReqs =
      Array.isArray(task.req_ids) && task.req_ids.length > 0
        ? task.req_ids
        : Array.isArray(task.spec_refs)
          ? task.spec_refs
          : [];
    const sortedTaskReqIds = [...rawTaskReqs].sort(compareLex);
    filterAreas = new Set<string>();
    for (const reqId of sortedTaskReqIds) {
      if (seen.has(reqId)) continue;
      seen.add(reqId);
      filterAreas.add(extractReqArea(reqId));
      const found = specMap.get(reqId);
      if (found) {
        targetSpecs.push(found);
      } else {
        missingReqIds.push(reqId);
      }
    }
  } else {
    targetSpecs = allSpecs.filter((s) => s.status !== 'DEPRECATED');
  }

  const policies = collectPolicyFiles(fuguePath, filterAreas);

  const targetReqIdSet = new Set<string>([
    ...targetSpecs.map((s) => s.id),
    ...missingReqIds,
  ]);
  const blockingUnknowns = allUnknowns.filter(
    (u) =>
      u.status !== 'resolved' &&
      Array.isArray(u.blocking_reqs) &&
      u.blocking_reqs.some((rid) => targetReqIdSet.has(rid)),
  );

  const pendingAssets = (kickoff?.missing_client_assets ?? []).filter(
    (a) => a.status === 'REQUESTED',
  );

  const lines: string[] = [];
  lines.push('# AGENTS.md — FUGUE Compiled Execution Harness');
  lines.push('');
  lines.push(
    '> **AUTO-GENERATED FROM `.fugue/` SSOT — DO NOT EDIT THIS FILE MANUALLY.**',
  );
  lines.push(
    '> Recompile via `fugue compile-harness` and verify via `fugue compile-harness --check`.',
  );
  lines.push('');

  let sec = 1;

  // Section 1: Project Baseline & Kickoff Context
  lines.push(`## ${sec++}. Project Baseline & Kickoff Context`);
  lines.push('');
  lines.push(`- **Project**: ${projectName}`);
  if (kickoff) {
    lines.push(`- **Project ID**: \`${kickoff.project_id}\``);
    lines.push(`- **Service Track**: \`${kickoff.service_track}\``);
    lines.push(`- **Intake Mode**: \`${kickoff.intake_mode}\``);
    lines.push(
      `- **Deliverable Profile**: \`${kickoff.deliverable_profile.standard}\` (${
        kickoff.deliverable_profile.required_deliverables.join(', ') || 'none'
      })`,
    );
    if (pendingAssets.length > 0) {
      lines.push('');
      lines.push('### Pending Client Assets (Blocking Cautions)');
      for (const asset of pendingAssets) {
        const areas =
          asset.blocking_areas.length > 0
            ? ` [Blocking: ${asset.blocking_areas.join(', ')}]`
            : '';
        lines.push(`- \`${asset.id}\`${areas}: ${asset.title} (Owner: ${asset.owner})`);
      }
    }
  }
  lines.push('');

  // Section 2 (optional): Active Task Scope
  if (task) {
    lines.push(...renderTaskSection(sec++, task, missingReqIds));
    lines.push('');
  }

  // Domain Policies
  lines.push(`## ${sec++}. Domain Policies (.fugue/policies/)`);
  lines.push('');
  if (policies.length === 0) {
    lines.push('_No domain policy files present in `.fugue/policies/`._');
    lines.push('');
  } else {
    for (const pol of policies) {
      lines.push(`### Policy File: \`.fugue/${pol.relPath}\``);
      lines.push('');
      lines.push(pol.content);
      lines.push('');
    }
  }

  // Requirement Specifications & AI Context
  lines.push(`## ${sec++}. Requirement Specifications & AI Context`);
  lines.push('');
  if (targetSpecs.length === 0) {
    lines.push('_No active requirements matched for this scope._');
    lines.push('');
  } else {
    for (const req of targetSpecs) {
      lines.push(...renderReqBlock(req, projectRoot, fuguePath));
      lines.push('');
    }
  }

  // Conditional Warning Section: Blocking Residual Unknowns
  if (blockingUnknowns.length > 0) {
    lines.push(`## ${sec++}. Blocking Residual Unknowns — Do Not Assume Without Evidence`);
    lines.push('');
    lines.push(
      '> **FAIL-CLOSED GUARDRAIL**: Do NOT invent business logic or external contracts for the following unresolved unknowns without observed evidence.',
    );
    lines.push('');
    for (const unk of blockingUnknowns) {
      const matchedReqs = unk.blocking_reqs.filter((rid) => targetReqIdSet.has(rid));
      const reqList =
        matchedReqs.length > 0
          ? matchedReqs.map((r) => `\`${r}\``).join(', ')
          : unk.blocking_reqs.map((r) => `\`${r}\``).join(', ');
      lines.push(
        `- **\`${unk.id}\`** [\`${unk.severity}\` | \`${unk.status}\` | Domain: \`${unk.domain}\`] (Blocks: ${reqList}): ${unk.question}`,
      );
    }
    lines.push('');
  }

  // Self-Evolved Permanent Rule Patches
  lines.push(`## ${sec++}. Self-Evolved Permanent Rule Patches (.fugue/changes/)`);
  lines.push('');
  if (rulePatches.length === 0) {
    lines.push('_No permanent rule patches recorded yet._');
    lines.push('');
  } else {
    for (const rp of rulePatches) {
      lines.push(
        `### ${rp.id} — Stage: \`${rp.root_cause_stage}\` (Task: \`${rp.triggered_by_task}\`, REQ: \`${rp.triggered_by_req}\`)`,
      );
      lines.push(`- **Expected Intent**: ${rp.symptom.expected_intent}`);
      lines.push(`- **Prevented Failure**: ${rp.symptom.actual_output}`);
      lines.push(`- **Verified By**: ${rp.verified_by}`);
      lines.push('- **Permanent Guardrails**:');
      for (const ap of rp.applied_patches) {
        const targetInfo = ap.target_path
          ? ` (\`${ap.target_path}\`)`
          : ap.domain_area
            ? ` (Domain: \`${ap.domain_area}\`)`
            : '';
        if (ap.added_rule) {
          lines.push(`  - [${ap.target_type}${targetInfo}] Rule: ${ap.added_rule}`);
        }
        if (ap.added_common_mistake) {
          lines.push(
            `  - [${ap.target_type}${targetInfo}] Forbidden Mistake: ${ap.added_common_mistake}`,
          );
        }
        if (ap.added_mandatory_question) {
          lines.push(
            `  - [${ap.target_type}${targetInfo}] Mandatory Intake Question: ${ap.added_mandatory_question}`,
          );
        }
      }
      lines.push('');
    }
  }

  const body = lines.join('\n').replace(/\r\n/g, '\n').replace(/\s+$/, '') + '\n';
  const hash = crypto.createHash('sha256').update(body, 'utf8').digest('hex');
  const header = `<!-- fugue-harness-sha256: ${hash} -->`;
  const markdown = `${header}\n${body}`;

  return {
    hash,
    header,
    body,
    markdown,
    stats: {
      project_name: projectName,
      task_id: task?.id ?? null,
      policies_count: policies.length,
      reqs_count: targetSpecs.length,
      rule_patches_count: rulePatches.length,
      missing_assets_pending: pendingAssets.length,
      blocking_unknowns_count: blockingUnknowns.length,
    },
  };
}

export function resolveHarnessOutputPath(fuguePath: string, outPath?: string): string {
  const projectRoot = path.dirname(fuguePath);
  if (!outPath) {
    return path.join(projectRoot, 'AGENTS.md');
  }
  return path.isAbsolute(outPath) ? outPath : path.resolve(projectRoot, outPath);
}

/**
 * Compile and atomically write AGENTS.md (or custom --out path).
 */
export function writeCompiledHarness(
  fuguePath: string,
  opts?: CompileHarnessOptions,
): { outPath: string; compiled: CompiledHarness } {
  const outPath = resolveHarnessOutputPath(fuguePath, opts?.outPath);
  const compiled = compileHarness(fuguePath, opts);
  writeFileAtomic(outPath, compiled.markdown);
  return { outPath, compiled };
}

/**
 * Verify whether the target AGENTS.md matches the latest deterministic .fugue/ compilation.
 */
export function checkHarnessDrift(
  fuguePath: string,
  opts?: CompileHarnessOptions,
): HarnessDriftCheckResult {
  const targetPath = resolveHarnessOutputPath(fuguePath, opts?.outPath);
  const compiled = compileHarness(fuguePath, opts);

  if (!fs.existsSync(targetPath)) {
    return {
      inSync: false,
      code: 'HARNESS_DRIFT_DETECTED',
      expectedHash: compiled.hash,
      existingHash: null,
      targetPath,
      reason: `Harness file missing at ${targetPath}`,
      compiled,
    };
  }

  const rawExisting = fs.readFileSync(targetPath, 'utf-8').replace(/\r\n/g, '\n');
  const headerMatch = rawExisting.match(HARNESS_HASH_HEADER_REGEX);
  const existingHash = headerMatch ? headerMatch[1] : null;

  if (!existingHash || !headerMatch) {
    return {
      inSync: false,
      code: 'HARNESS_DRIFT_DETECTED',
      expectedHash: compiled.hash,
      existingHash: null,
      targetPath,
      reason: 'Missing or corrupted fugue-harness-sha256 header comment on line 1',
      compiled,
    };
  }

  const existingBody = rawExisting.slice(headerMatch[0].length);
  const actualDiskBodyHash = crypto
    .createHash('sha256')
    .update(existingBody, 'utf8')
    .digest('hex');

  if (actualDiskBodyHash !== existingHash) {
    return {
      inSync: false,
      code: 'HARNESS_DRIFT_DETECTED',
      expectedHash: compiled.hash,
      existingHash,
      targetPath,
      reason: 'Manual edit detected: file content diverges from embedded sha256 header',
      compiled,
    };
  }

  if (existingHash !== compiled.hash || rawExisting !== compiled.markdown) {
    return {
      inSync: false,
      code: 'HARNESS_DRIFT_DETECTED',
      expectedHash: compiled.hash,
      existingHash,
      targetPath,
      reason: '.fugue/ SSOT changed since harness was last compiled',
      compiled,
    };
  }

  return {
    inSync: true,
    code: 'HARNESS_IN_SYNC',
    expectedHash: compiled.hash,
    existingHash,
    targetPath,
    compiled,
  };
}
