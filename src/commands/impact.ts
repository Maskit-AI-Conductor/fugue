/**
 * fugue impact <target> — OKF `--links-to` reverse traceability graph explorer.
 *
 * Traces reverse dependencies from a file path, file#symbol, screen ID (SCR-*),
 * policy path/anchor, or parent REQ-ID / RFP ID to all referencing:
 *   - reqs     (code_refs, target_code_refs, test_refs, policy_ref, parent_req, source.file, clauses[].screen_id)
 *   - tasks    (req_ids / spec_refs, impl_outline.target_code_refs, impl_outline.locked_ui_actions[].screen_id)
 *   - unknowns (blocking_reqs)
 */

import path from 'node:path';
import { Command } from 'commander';
import chalk from 'chalk';
import {
  requireFugueDir,
  loadSpecs,
  loadTasks,
  loadUnknowns,
  type ReqSpec,
  type TaskData,
  type UnknownData,
} from '../core/project.js';
import { printError, printInfo, printSuccess } from '../utils/display.js';

export interface ImpactedReqEntry {
  id: string;
  title: string;
  status: string;
  priority: string;
  parent_req?: string | null;
  matched_by: string[];
}

export interface ImpactedTaskEntry {
  id: string;
  title: string;
  status: string;
  req_ids: string[];
  matched_by: string[];
}

export interface ImpactedUnknownEntry {
  id: string;
  severity: string;
  status: string;
  domain: string;
  question: string;
  blocking_reqs: string[];
  matched_by: string[];
}

export interface ImpactAnalysisResult {
  target: string;
  summary: {
    reqs_count: number;
    tasks_count: number;
    unknowns_count: number;
    unresolved_unknowns_count: number;
  };
  reqs: ImpactedReqEntry[];
  tasks: ImpactedTaskEntry[];
  unknowns: ImpactedUnknownEntry[];
}

function compareLex(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Match a candidate reference (file path, file#symbol, policy#Heading, directory prefix)
 * against a target query with symbol-level precision when `#` is present in query.
 */
export function matchesImpactRef(candidate: string, targetQuery: string): boolean {
  const cand = candidate.replace(/\\/g, '/').trim();
  const q = targetQuery.replace(/\\/g, '/').trim();
  if (!cand || !q) return false;

  if (cand === q || cand.toLowerCase() === q.toLowerCase()) {
    return true;
  }

  const qHashIdx = q.indexOf('#');
  if (qHashIdx >= 0) {
    const cHashIdx = cand.indexOf('#');
    if (cHashIdx < 0) return false;

    const qFile = q.slice(0, qHashIdx).trim();
    const qSym = q.slice(qHashIdx + 1).trim();
    const cFile = cand.slice(0, cHashIdx).trim();
    const cSym = cand.slice(cHashIdx + 1).trim();

    if (!qSym || !cSym) return false;
    const symMatch =
      cSym === qSym ||
      cSym.toLowerCase() === qSym.toLowerCase() ||
      cSym.startsWith(`${qSym}.`);
    if (!symMatch) return false;

    if (!qFile) return true;
    return (
      cFile === qFile ||
      cFile.toLowerCase() === qFile.toLowerCase() ||
      cFile.endsWith(`/${qFile}`) ||
      path.posix.basename(cFile) === qFile
    );
  }

  const cHashIdx = cand.indexOf('#');
  const cBase = (cHashIdx >= 0 ? cand.slice(0, cHashIdx) : cand).trim();

  if (cBase === q || cBase.toLowerCase() === q.toLowerCase()) {
    return true;
  }

  if (q.endsWith('/')) {
    const dirPrefix = q.replace(/^\/+/, '');
    return (
      cBase.startsWith(dirPrefix) ||
      cBase.includes(`/${dirPrefix}`)
    );
  }

  if (cBase.endsWith(`/${q}`)) {
    return true;
  }

  if (cBase.startsWith(`${q}/`) || cBase.includes(`/${q}/`)) {
    return true;
  }

  return false;
}

/**
 * Run deterministic reverse backlink impact analysis across specs, tasks, and unknowns.
 */
export function analyzeImpact(fuguePath: string, target: string): ImpactAnalysisResult {
  const query = target.trim();
  const queryUpper = query.toUpperCase();

  const specs = loadSpecs(fuguePath)
    .filter((s) => s.status !== 'DEPRECATED')
    .sort((a, b) => compareLex(a.id, b.id));
  const tasks = loadTasks(fuguePath).sort((a, b) => compareLex(a.id, b.id));
  const unknowns = loadUnknowns(fuguePath).sort((a, b) => compareLex(a.id, b.id));

  const reqReasons = new Map<string, string[]>();
  const specMap = new Map<string, ReqSpec>(specs.map((s) => [s.id, s]));

  function addReqReason(reqId: string, reason: string): void {
    if (!reqReasons.has(reqId)) {
      reqReasons.set(reqId, []);
    }
    const list = reqReasons.get(reqId)!;
    if (!list.includes(reason)) {
      list.push(reason);
    }
  }

  // 1. Direct REQ field matches
  for (const spec of specs) {
    for (const ref of spec.code_refs ?? []) {
      if (matchesImpactRef(ref, query)) {
        addReqReason(spec.id, `code_refs:${ref}`);
      }
    }

    const targetCodeRefs = Array.isArray(spec.target_code_refs)
      ? (spec.target_code_refs as unknown[]).filter((r): r is string => typeof r === 'string')
      : [];
    for (const ref of targetCodeRefs) {
      if (matchesImpactRef(ref, query)) {
        addReqReason(spec.id, `target_code_refs:${ref}`);
      }
    }

    for (const ref of spec.test_refs ?? []) {
      if (matchesImpactRef(ref, query)) {
        addReqReason(spec.id, `test_refs:${ref}`);
      }
    }

    if (typeof spec.policy_ref === 'string' && matchesImpactRef(spec.policy_ref, query)) {
      addReqReason(spec.id, `policy_ref:${spec.policy_ref}`);
    }

    if (
      typeof spec.parent_req === 'string' &&
      spec.parent_req.trim().toUpperCase() === queryUpper
    ) {
      addReqReason(spec.id, `parent_req:${spec.parent_req}`);
    }

    if (typeof spec.source?.file === 'string' && matchesImpactRef(spec.source.file, query)) {
      addReqReason(spec.id, `source.file:${spec.source.file}`);
    }

    if (Array.isArray(spec.clauses)) {
      for (const clause of spec.clauses) {
        if (
          typeof clause.screen_id === 'string' &&
          clause.screen_id.trim().toUpperCase() === queryUpper
        ) {
          addReqReason(spec.id, `clauses[${clause.id}].screen_id:${clause.screen_id}`);
        }
        if (Array.isArray(clause.items)) {
          for (const item of clause.items) {
            if (typeof item.test_ref === 'string' && matchesImpactRef(item.test_ref, query)) {
              addReqReason(
                spec.id,
                `clauses[${clause.id}.${item.id}].test_ref:${item.test_ref}`,
              );
            }
            if (typeof item.evidence_id === 'string' && item.evidence_id.trim() === query) {
              addReqReason(
                spec.id,
                `clauses[${clause.id}.${item.id}].evidence_id:${item.evidence_id}`,
              );
            }
          }
        }
      }
    }
  }

  // 2. Transitive parent_req child propagation (e.g. L1 -> L2 -> L3)
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const spec of specs) {
      if (reqReasons.has(spec.id)) continue;
      if (typeof spec.parent_req === 'string' && reqReasons.has(spec.parent_req.trim())) {
        addReqReason(spec.id, `parent_req:${spec.parent_req} (transitive)`);
        expanded = true;
      }
    }
  }

  const impactedReqs: ImpactedReqEntry[] = [...reqReasons.entries()]
    .sort(([a], [b]) => compareLex(a, b))
    .map(([id, matched_by]) => {
      const s = specMap.get(id)!;
      return {
        id: s.id,
        title: s.title,
        status: s.status,
        priority: s.priority,
        ...(s.parent_req ? { parent_req: s.parent_req } : {}),
        matched_by,
      };
    });

  // Set of REQ IDs to trace into Tasks and Unknowns (includes target itself if target is a REQ ID)
  const impactedReqIdUpperSet = new Set<string>(impactedReqs.map((r) => r.id.toUpperCase()));

  // 3. Task matches (direct target match OR referencing an impacted REQ)
  const impactedTasks: ImpactedTaskEntry[] = [];
  for (const task of tasks) {
    const reasons: string[] = [];
    const linkedReqs = [
      ...new Set([...(task.req_ids ?? []), ...(task.spec_refs ?? [])]),
    ];

    for (const rid of linkedReqs) {
      const ridUpper = rid.trim().toUpperCase();
      if (ridUpper === queryUpper) {
        reasons.push(`req_ids:${rid}`);
      } else if (impactedReqIdUpperSet.has(ridUpper)) {
        reasons.push(`req_ids:${rid} (via impacted REQ)`);
      }
    }

    for (const ref of task.impl_outline?.target_code_refs ?? []) {
      if (matchesImpactRef(ref, query)) {
        reasons.push(`impl_outline.target_code_refs:${ref}`);
      }
    }

    for (const ui of task.impl_outline?.locked_ui_actions ?? []) {
      if (ui.screen_id.trim().toUpperCase() === queryUpper) {
        reasons.push(`impl_outline.locked_ui_actions:${ui.screen_id}`);
      }
    }

    if (reasons.length > 0) {
      impactedTasks.push({
        id: task.id,
        title: task.title,
        status: task.status,
        req_ids: linkedReqs,
        matched_by: reasons,
      });
    }
  }

  // 4. Unknown matches (blocking target REQ ID directly OR blocking any impacted REQ)
  const impactedUnknowns: ImpactedUnknownEntry[] = [];
  for (const unk of unknowns) {
    const reasons: string[] = [];
    for (const rid of unk.blocking_reqs ?? []) {
      const ridUpper = rid.trim().toUpperCase();
      if (ridUpper === queryUpper) {
        reasons.push(`blocking_reqs:${rid}`);
      } else if (impactedReqIdUpperSet.has(ridUpper)) {
        reasons.push(`blocking_reqs:${rid} (via impacted REQ)`);
      }
    }

    if (reasons.length > 0) {
      impactedUnknowns.push({
        id: unk.id,
        severity: unk.severity,
        status: unk.status,
        domain: unk.domain,
        question: unk.question,
        blocking_reqs: unk.blocking_reqs,
        matched_by: reasons,
      });
    }
  }

  return {
    target: query,
    summary: {
      reqs_count: impactedReqs.length,
      tasks_count: impactedTasks.length,
      unknowns_count: impactedUnknowns.length,
      unresolved_unknowns_count: impactedUnknowns.filter((u) => u.status !== 'resolved').length,
    },
    reqs: impactedReqs,
    tasks: impactedTasks,
    unknowns: impactedUnknowns,
  };
}

export const impactCommand = new Command('impact')
  .description(
    'Reverse backlink graph: find all REQs, Tasks, and Unknowns referencing a file, file#symbol, screen ID, policy, or parent REQ',
  )
  .argument('<target>', 'Target file, file#symbol, screen ID (SCR-*), policy path, or parent REQ-ID')
  .option('--json', 'Output impact result as structured JSON')
  .action(async (target: string, opts: { json?: boolean }) => {
    try {
      const fuguePath = requireFugueDir();
      const result = analyzeImpact(fuguePath, target);

      if (opts.json) {
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        return;
      }

      console.log();
      printInfo(`Reverse Impact Analysis for target: ${chalk.cyan.bold(result.target)}`);
      console.log(`  ${chalk.dim('─'.repeat(60))}`);

      if (
        result.reqs.length === 0 &&
        result.tasks.length === 0 &&
        result.unknowns.length === 0
      ) {
        printSuccess('No referencing REQs, Tasks, or Unknowns found.');
        console.log();
        return;
      }

      console.log(`  ${chalk.bold(`Referencing REQs (${result.reqs.length})`)}`);
      if (result.reqs.length === 0) {
        console.log(`    ${chalk.dim('(none)')}`);
      } else {
        for (const r of result.reqs) {
          console.log(
            `    ${chalk.cyan(r.id)} [${r.status} | ${r.priority}] ${r.title} ${chalk.dim(`← ${r.matched_by.join(', ')}`)}`,
          );
        }
      }
      console.log();

      console.log(`  ${chalk.bold(`Impacted Tasks (${result.tasks.length})`)}`);
      if (result.tasks.length === 0) {
        console.log(`    ${chalk.dim('(none)')}`);
      } else {
        for (const t of result.tasks) {
          console.log(
            `    ${chalk.yellow(t.id)} [${t.status}] ${t.title} ${chalk.dim(`← ${t.matched_by.join(', ')}`)}`,
          );
        }
      }
      console.log();

      console.log(`  ${chalk.bold(`Blocking / Related Unknowns (${result.unknowns.length})`)}`);
      if (result.unknowns.length === 0) {
        console.log(`    ${chalk.dim('(none)')}`);
      } else {
        for (const u of result.unknowns) {
          console.log(
            `    ${chalk.magenta(u.id)} [${u.severity} | ${u.status}] ${u.question} ${chalk.dim(`← ${u.matched_by.join(', ')}`)}`,
          );
        }
      }
      console.log();
    } catch (err: unknown) {
      printError(err instanceof Error ? err.message : String(err));
      process.exit(1);
    }
  });
