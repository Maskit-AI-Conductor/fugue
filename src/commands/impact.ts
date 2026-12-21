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
  loadConfig,
  loadSpecs,
  loadTasks,
  loadUnknowns,
  isOkfEnabled,
  type ReqSpec,
  type TaskData,
  type UnknownData,
  type GovernanceGatePolicy,
  type GovernanceTrackPolicy,
} from '../core/project.js';
import { loadOrRebuildOkfGraph, type OkfGraphNode } from '../core/okf-graph.js';
import { printError, printInfo, printSuccess } from '../utils/display.js';

export interface ImpactedReqEntry {
  id: string;
  title: string;
  summary_human?: string;
  status: string;
  priority: string;
  parent_req?: string | null;
  matched_by: string[];
}

export interface ImpactedProgramEntry {
  id: string;
  title: string;
  summary_human?: string;
  kind?: string;
  tables: string[];
  code_refs: string[];
  matched_by: string[];
}

export interface ImpactedScreenEntry {
  id: string;
  title: string;
  summary_human?: string;
  matched_by: string[];
}

export interface ImpactedTestcaseEntry {
  id: string;
  title: string;
  summary_human?: string;
  tc_category?: string;
  test_refs: string[];
  matched_by: string[];
}

export interface ImpactedPolicyEntry {
  id: string;
  title: string;
  rules: string[];
  source_path: string;
  matched_by: string[];
}

export interface ImpactedInvariantEntry {
  id: string;
  rule: string;
  owner_req?: string;
  matched_by: string[];
}

export interface ImpactedLockedUiActionEntry {
  screen_id: string;
  action: string;
  reason?: string;
  task_id?: string;
  source_id?: string;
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
  targets?: string[];
  summary: {
    reqs_count: number;
    programs_count?: number;
    screens_count?: number;
    testcases_count?: number;
    policies_count?: number;
    invariants_count?: number;
    locked_ui_actions_count?: number;
    tasks_count: number;
    unknowns_count: number;
    unresolved_unknowns_count: number;
  };
  reqs: ImpactedReqEntry[];
  programs?: ImpactedProgramEntry[];
  screens?: ImpactedScreenEntry[];
  testcases?: ImpactedTestcaseEntry[];
  policies?: ImpactedPolicyEntry[];
  invariants?: ImpactedInvariantEntry[];
  locked_ui_actions?: ImpactedLockedUiActionEntry[];
  tasks: ImpactedTaskEntry[];
  unknowns: ImpactedUnknownEntry[];
  governance?: {
    gates: GovernanceGatePolicy[];
    tracks: Record<string, GovernanceTrackPolicy>;
  };
  warnings?: string[];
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

  const config = loadConfig(fuguePath);
  const okfEnabled = isOkfEnabled(config);

  if (!okfEnabled) {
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

  // OKF 4-Pillar reverse impact traversal (REQ <-> PG <-> SCR <-> TC <-> POL) (REQ-TRAC-020)
  const graph = loadOrRebuildOkfGraph(fuguePath);
  const adj = new Map<string, Set<string>>();
  for (const edge of graph.edges) {
    if (!adj.has(edge.from)) adj.set(edge.from, new Set());
    if (!adj.has(edge.to)) adj.set(edge.to, new Set());
    adj.get(edge.from)!.add(edge.to);
    adj.get(edge.to)!.add(edge.from);
  }

  const targetList = query
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const effectiveTargets = targetList.length > 0 ? targetList : [query];
  const warnings: string[] = [];

  const matchedNodes = new Map<string, string[]>();
  function markNode(nodeId: string, reason: string): void {
    if (!matchedNodes.has(nodeId)) matchedNodes.set(nodeId, []);
    const list = matchedNodes.get(nodeId)!;
    if (!list.includes(reason)) list.push(reason);
  }

  const seedQueue: Array<{ id: string; via: string }> = [];

  for (const t of effectiveTargets) {
    const tUpper = t.toUpperCase();
    let targetMatchedAny = false;

    // 1) Direct OKF entity ID match
    if (graph.nodes[tUpper]) {
      markNode(tUpper, `direct:${tUpper}`);
      seedQueue.push({ id: tUpper, via: tUpper });
      targetMatchedAny = true;
    }

    // 2) table:<name> match against PG-* tables
    const tablePrefix = t.toLowerCase().startsWith('table:') ? t.slice(6).trim().toLowerCase() : null;
    for (const node of Object.values(graph.nodes)) {
      if (tablePrefix) {
        if (node.tables.some((tbl) => tbl.toLowerCase() === tablePrefix)) {
          markNode(node.id, `table:${tablePrefix}`);
          seedQueue.push({ id: node.id, via: `table:${tablePrefix}` });
          targetMatchedAny = true;
        }
      } else {
        for (const ref of node.code_refs) {
          if (matchesImpactRef(ref, t)) {
            markNode(node.id, `code_refs:${ref}`);
            seedQueue.push({ id: node.id, via: node.id });
            targetMatchedAny = true;
          }
        }
        for (const ref of node.test_refs) {
          if (matchesImpactRef(ref, t)) {
            markNode(node.id, `test_refs:${ref}`);
            seedQueue.push({ id: node.id, via: node.id });
            targetMatchedAny = true;
          }
        }
        for (const ep of node.endpoints_or_symbols) {
          if (matchesImpactRef(ep, t)) {
            markNode(node.id, `endpoints_or_symbols:${ep}`);
            seedQueue.push({ id: node.id, via: node.id });
            targetMatchedAny = true;
          }
        }
      }
    }

    // Also include legacy impacted REQs that exist in OKF graph
    for (const r of impactedReqs) {
      if (graph.nodes[r.id]) {
        markNode(r.id, r.matched_by[0] ?? 'legacy-req');
        seedQueue.push({ id: r.id, via: r.id });
        targetMatchedAny = true;
      }
    }

    if (!targetMatchedAny && impactedReqs.length === 0 && impactedTasks.length === 0) {
      warnings.push(`Target "${t}" did not match any OKF entity, table, or code reference.`);
    }
  }

  // BFS across 4-pillar graph (direct + transitive neighbors)
  const bfsVisited = new Set<string>(seedQueue.map((s) => s.id));
  while (seedQueue.length > 0) {
    const cur = seedQueue.shift()!;
    const neighbors = [...(adj.get(cur.id) ?? [])].sort(compareLex);
    for (const nextId of neighbors) {
      markNode(nextId, `graph:${cur.id}`);
      if (!bfsVisited.has(nextId)) {
        bfsVisited.add(nextId);
        seedQueue.push({ id: nextId, via: cur.id });
      }
    }
  }

  // Merge OKF REQ nodes into impactedReqs (deduplicated, sorted)
  const mergedReqMap = new Map<string, ImpactedReqEntry>();
  for (const r of impactedReqs) {
    mergedReqMap.set(r.id, r);
  }
  const programs: ImpactedProgramEntry[] = [];
  const screens: ImpactedScreenEntry[] = [];
  const testcases: ImpactedTestcaseEntry[] = [];
  const policies: ImpactedPolicyEntry[] = [];
  const invariants: ImpactedInvariantEntry[] = [];
  const lockedUiActions: ImpactedLockedUiActionEntry[] = [];

  for (const nodeId of [...matchedNodes.keys()].sort(compareLex)) {
    const node: OkfGraphNode | undefined = graph.nodes[nodeId];
    if (!node) continue;
    const reasons = matchedNodes.get(nodeId)!;

    if (node.pillar === 'REQ') {
      const existing = mergedReqMap.get(node.id);
      if (existing) {
        existing.summary_human = existing.summary_human ?? node.summary_human;
        for (const r of reasons) {
          if (!existing.matched_by.includes(r)) existing.matched_by.push(r);
        }
      } else {
        mergedReqMap.set(node.id, {
          id: node.id,
          title: node.title,
          summary_human: node.summary_human,
          status: node.status,
          priority: node.priority ?? 'MEDIUM',
          matched_by: reasons,
        });
      }
    } else if (node.pillar === 'PG') {
      programs.push({
        id: node.id,
        title: node.title,
        summary_human: node.summary_human,
        ...(node.kind ? { kind: node.kind } : {}),
        tables: node.tables,
        code_refs: node.code_refs,
        matched_by: reasons,
      });
    } else if (node.pillar === 'SCR') {
      screens.push({
        id: node.id,
        title: node.title,
        summary_human: node.summary_human,
        matched_by: reasons,
      });
    } else if (node.pillar === 'TC') {
      testcases.push({
        id: node.id,
        title: node.title,
        summary_human: node.summary_human,
        ...(node.tc_category ? { tc_category: node.tc_category } : {}),
        test_refs: node.test_refs,
        matched_by: reasons,
      });
    } else if (node.pillar === 'POL') {
      policies.push({
        id: node.id,
        title: node.title,
        rules: node.rules,
        source_path: node.file,
        matched_by: reasons,
      });
    }

    for (const inv of node.invariants) {
      invariants.push({
        id: inv.id,
        rule: inv.rule,
        owner_req: inv.owner_req,
        matched_by: [node.id],
      });
    }
    for (const lui of node.locked_ui_actions) {
      lockedUiActions.push({
        screen_id: lui.screen_id,
        action: lui.action,
        ...(lui.reason ? { reason: lui.reason } : {}),
        source_id: node.id,
      });
    }
  }

  // Also include locked_ui_actions from impacted tasks
  for (const task of tasks) {
    for (const ui of task.impl_outline?.locked_ui_actions ?? []) {
      const scrId = ui.screen_id.trim().toUpperCase();
      if (scrId === queryUpper || matchedNodes.has(scrId)) {
        for (const act of ui.actions ?? []) {
          lockedUiActions.push({
            screen_id: ui.screen_id,
            action: act,
            task_id: task.id,
          });
        }
      }
    }
  }

  const finalReqs = [...mergedReqMap.values()].sort((a, b) => compareLex(a.id, b.id));

  return {
    target: query,
    targets: effectiveTargets,
    summary: {
      reqs_count: finalReqs.length,
      programs_count: programs.length,
      screens_count: screens.length,
      testcases_count: testcases.length,
      policies_count: policies.length,
      invariants_count: invariants.length,
      locked_ui_actions_count: lockedUiActions.length,
      tasks_count: impactedTasks.length,
      unknowns_count: impactedUnknowns.length,
      unresolved_unknowns_count: impactedUnknowns.filter((u) => u.status !== 'resolved').length,
    },
    reqs: finalReqs,
    programs,
    screens,
    testcases,
    policies,
    invariants,
    locked_ui_actions: lockedUiActions,
    tasks: impactedTasks,
    unknowns: impactedUnknowns,
    governance: {
      gates: config.governance?.gates ?? [],
      tracks: config.governance?.tracks ?? {},
    },
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

export const impactCommand = new Command('impact')
  .description(
    'Reverse backlink graph: find all REQs, Programs, Screens, Testcases, Policies, Tasks, and Unknowns impacted by target(s)',
  )
  .argument('<targets...>', 'Target file, file#symbol, REQ/PG/SCR/TC ID, table:<name>, or policy path')
  .option('--kind <kind>', 'Target kind hint (scr|pg|table|file|req|auto)', 'auto')
  .option('--include-policies', 'Include associated policies and invariants')
  .option('--json', 'Output impact result as structured JSON')
  .action(async (targets: string[], opts: { kind?: string; includePolicies?: boolean; json?: boolean }) => {
    try {
      const fuguePath = requireFugueDir();
      const normalizedTarget = targets
        .map((t) => (opts.kind === 'table' && !t.startsWith('table:') ? `table:${t}` : t))
        .join(',');
      const result = analyzeImpact(fuguePath, normalizedTarget);

      if (opts.json) {
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        return;
      }

      console.log();
      printInfo(`Reverse Impact Analysis for target: ${chalk.cyan.bold(result.target)}`);
      console.log(`  ${chalk.dim('─'.repeat(60))}`);

      if (
        result.reqs.length === 0 &&
        (result.programs?.length ?? 0) === 0 &&
        (result.screens?.length ?? 0) === 0 &&
        (result.testcases?.length ?? 0) === 0 &&
        result.tasks.length === 0 &&
        result.unknowns.length === 0
      ) {
        printSuccess('No referencing REQs, Programs, Screens, Tasks, or Unknowns found.');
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

      if (result.programs && result.programs.length > 0) {
        console.log(`  ${chalk.bold(`Impacted Programs (${result.programs.length})`)}`);
        for (const p of result.programs) {
          console.log(`    ${chalk.green(p.id)} ${p.title} ${chalk.dim(`← ${p.matched_by.join(', ')}`)}`);
        }
        console.log();
      }
      if (result.screens && result.screens.length > 0) {
        console.log(`  ${chalk.bold(`Impacted Screens (${result.screens.length})`)}`);
        for (const s of result.screens) {
          console.log(`    ${chalk.blue(s.id)} ${s.title} ${chalk.dim(`← ${s.matched_by.join(', ')}`)}`);
        }
        console.log();
      }
      if (result.testcases && result.testcases.length > 0) {
        console.log(`  ${chalk.bold(`Impacted Testcases (${result.testcases.length})`)}`);
        for (const tc of result.testcases) {
          console.log(`    ${chalk.magenta(tc.id)} ${tc.title} ${chalk.dim(`← ${tc.matched_by.join(', ')}`)}`);
        }
        console.log();
      }
      if (result.policies && result.policies.length > 0) {
        console.log(`  ${chalk.bold(`Associated Policies (${result.policies.length})`)}`);
        for (const pol of result.policies) {
          console.log(`    ${chalk.yellow(pol.id)} ${pol.title} (${pol.rules.length} rules)`);
        }
        console.log();
      }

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
