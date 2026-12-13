/**
 * Traceability matrix utilities & deterministic one-way MATRIX.md compiler.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from '../utils/yaml.js';
import {
  loadConfig,
  loadKickoff,
  loadSpecs,
  loadMatrix,
  saveMatrix,
  loadUnknowns,
  isOkfEnabled,
  type TraceMatrix,
  type ReqSpec,
  type UnknownData,
} from './project.js';

export const MATRIX_HASH_HEADER_REGEX = /^<!--\s*fugue-matrix-sha256:\s*([0-9a-f]{64})\s*-->\n/;

export interface CompiledMatrix {
  hash: string;
  header: string;
  body: string;
  markdown: string;
  stats: {
    project_name: string;
    active_reqs: number;
    done_reqs: number;
    l4_clauses: number;
    l5_clauses: number;
    code_mapped_reqs: number;
    symbol_mapped_reqs: number;
    symbol_mapped_pct: number;
    test_mapped_reqs: number;
    unresolved_unknowns: number;
    total_unknowns: number;
    domains_count: number;
  };
}

export interface MatrixDriftCheckResult {
  inSync: boolean;
  code: 'MATRIX_IN_SYNC' | 'MATRIX_DRIFT_DETECTED';
  expectedHash: string;
  existingHash: string | null;
  targetPath: string;
  reason?: string;
  compiled: CompiledMatrix;
}

function compareLex(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Extract domain area prefix from a REQ ID (e.g. "REQ-SCOP-001" -> "SCOP", "REQ-001" -> "GEN").
 */
export function extractReqArea(reqId: string): string {
  const match = reqId.trim().match(/^REQ-([A-Za-z0-9]+)-\d+$/);
  if (match) {
    return match[1].toUpperCase();
  }
  return 'GEN';
}

/**
 * Check whether a code reference uses symbol-level precision ("path/to/file.ts#mySymbol").
 */
export function isSymbolCodeRef(ref: string): boolean {
  const idx = ref.indexOf('#');
  return idx > 0 && idx < ref.trim().length - 1;
}

/**
 * Escape arbitrary text so it cannot break a GFM Markdown table cell.
 */
export function escapeMdTableCell(raw: string): string {
  return raw
    .replace(/\r\n/g, ' ')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\|/g, '\\|')
    .trim();
}

function formatCodeSpanCell(raw: string): string {
  const cleaned = raw
    .replace(/\r\n/g, ' ')
    .replace(/[\r\n]+/g, ' ')
    .replace(/`/g, "'")
    .replace(/\|/g, '\\|')
    .trim();
  return `\`${cleaned}\``;
}

export function createEmptyMatrix(reqs: ReqSpec[]): TraceMatrix {
  const entries: TraceMatrix['entries'] = {};
  const sorted = [...reqs].sort((a, b) => compareLex(a.id, b.id));
  for (const req of sorted) {
    if (req.status === 'DEPRECATED') continue;
    entries[req.id] = {
      code_refs: req.code_refs ?? [],
      test_refs: req.test_refs ?? [],
    };
  }
  return {
    version: 1,
    created: new Date().toISOString(),
    entries,
  };
}

export function getMatrixCoverage(matrix: TraceMatrix | null): {
  codeMapped: number;
  testMapped: number;
  total: number;
} {
  if (!matrix || !matrix.entries) {
    return { codeMapped: 0, testMapped: 0, total: 0 };
  }

  const entries = Object.values(matrix.entries);
  return {
    codeMapped: entries.filter((e) => e.code_refs?.length > 0).length,
    testMapped: entries.filter((e) => e.test_refs?.length > 0).length,
    total: entries.length,
  };
}

export function resolveMatrixMarkdownPath(fuguePath: string, outPath?: string): string {
  if (!outPath) {
    return path.join(fuguePath, 'matrix', 'MATRIX.md');
  }
  const projectRoot = path.dirname(fuguePath);
  return path.isAbsolute(outPath) ? outPath : path.resolve(projectRoot, outPath);
}

function countReqClauses(req: ReqSpec): { l4: number; l5: number; clauseTestRefs: string[] } {
  if (!Array.isArray(req.clauses) || req.clauses.length === 0) {
    return { l4: 0, l5: 0, clauseTestRefs: [] };
  }
  let l5 = 0;
  const clauseTestRefs: string[] = [];
  for (const clause of req.clauses) {
    if (Array.isArray(clause.items)) {
      l5 += clause.items.length;
      for (const item of clause.items) {
        if (typeof item.test_ref === 'string' && item.test_ref.trim().length > 0) {
          clauseTestRefs.push(item.test_ref.trim());
        }
      }
    }
  }
  return { l4: req.clauses.length, l5, clauseTestRefs };
}

/**
 * Format an internal entity link enforcing `[ID: 한글 기능명](target)` (REQ-DCMP-006).
 * Never emits bare `[ID](target)` links.
 */
export function formatLabeledEntityLink(id: string, title: string, target: string): string {
  const cleanId = id.trim();
  const cleanTitle = (title || '').trim().replace(/[\r\n]+/g, ' ').replace(/\]/g, ')');
  const displayTitle = cleanTitle && cleanTitle !== cleanId ? cleanTitle : `${cleanId} 항목`;
  return `[${cleanId}: ${displayTitle}](${target})`;
}

/**
 * Compile Dual-Layer OKF v0.1 Chapter-grouped Markdown (REQ-DCMP-006, REQ-PDET-013):
 * - Business journey chapters with 3-4 line narrative flow summary
 * - Pure ASCII H3 entity anchors (`### REQ-XXX-001`) + next-line `**한글 제목**`
 * - Layer 1: plain "무슨 기능인가" narrative + `[ID: 한글 기능명]` labeled links
 * - Layer 2: vendor-neutral standard GFM + HTML5 `<details>` block isolating machine metadata
 */
export function compileDualLayerMatrixMarkdown(fuguePath: string): CompiledMatrix {
  const projectRoot = path.dirname(fuguePath);
  const config = loadConfig(fuguePath);
  const kickoff = loadKickoff(fuguePath);
  const projectName =
    config.project_name || kickoff?.project_name || path.basename(projectRoot);
  const configuredAreas = config.generation?.req_naming?.areas ?? {};

  const allSpecs = loadSpecs(fuguePath).sort((a, b) => compareLex(a.id, b.id));
  const activeSpecs = allSpecs.filter((s) => s.status !== 'DEPRECATED');
  const matrix = loadMatrix(fuguePath);
  const entries = matrix?.entries ?? {};
  const allUnknowns: UnknownData[] = loadUnknowns(fuguePath).sort((a, b) =>
    compareLex(a.id, b.id),
  );
  const unresolvedUnknowns = allUnknowns.filter((u) => u.status !== 'resolved');

  const rows = activeSpecs.map((req) => {
    const area = extractReqArea(req.id);
    const entry = entries[req.id];
    const { l4, l5, clauseTestRefs } = countReqClauses(req);
    const codeRefs = [
      ...new Set(
        (entry?.code_refs ?? req.code_refs ?? []).filter(
          (r) => typeof r === 'string' && r.trim().length > 0,
        ),
      ),
    ];
    const testRefs = [
      ...new Set(
        [...(entry?.test_refs ?? req.test_refs ?? []), ...clauseTestRefs].filter(
          (r) => typeof r === 'string' && r.trim().length > 0,
        ),
      ),
    ];
    return {
      req,
      area,
      codeRefs,
      testRefs,
      l4,
      l5,
      hasCode: codeRefs.length > 0,
      hasSymbol: codeRefs.some(isSymbolCodeRef),
      hasTest: testRefs.length > 0,
    };
  });

  const activeReqs = rows.length;
  const doneReqs = rows.filter((r) => r.req.status === 'DONE').length;
  const totalL4 = rows.reduce((s, r) => s + r.l4, 0);
  const totalL5 = rows.reduce((s, r) => s + r.l5, 0);
  const codeMappedReqs = rows.filter((r) => r.hasCode).length;
  const symbolMappedReqs = rows.filter((r) => r.hasSymbol).length;
  const symbolMappedPct = activeReqs > 0 ? Math.round((symbolMappedReqs / activeReqs) * 100) : 0;
  const testMappedReqs = rows.filter((r) => r.hasTest).length;

  const domainMap = new Map<string, typeof rows>();
  for (const row of rows) {
    if (!domainMap.has(row.area)) domainMap.set(row.area, []);
    domainMap.get(row.area)!.push(row);
  }
  const sortedDomains = [...domainMap.keys()].sort(compareLex);

  function getAreaLabel(area: string): string {
    const custom = configuredAreas[area];
    if (typeof custom === 'string' && custom.trim().length > 0) return custom.trim();
    return area === 'GEN' ? '일반 업무 흐름' : `${area} 업무 영역`;
  }

  const lines: string[] = [];
  lines.push(`# Traceability Matrix — ${projectName}`);
  lines.push('');
  lines.push('> **AUTO-GENERATED FROM `.fugue/` SSOT (Dual-Layer OKF v0.1) — DO NOT EDIT MANUALLY.**');
  lines.push('> 사람과 에이전트가 함께 읽는 업무 여정 기반 2층 추적성 매트릭스입니다.');
  lines.push('');

  // Chapter map table (compact summary)
  lines.push('## 1. 한눈에 보는 업무 여정 지도');
  lines.push('');
  lines.push(
    '> **이 장의 업무 흐름**: 프로젝트의 전체 요구사항을 업무 여정(Chapter) 단위로 묶어 한눈에 파악할 수 있도록 정리했습니다. 각 장을 클릭하면 비개발자도 이해할 수 있는 기능 설명과 연결된 화면·프로그램·테스트 문서를 바로 따라갈 수 있습니다.',
  );
  lines.push('');
  if (sortedDomains.length === 0) {
    lines.push('_등록된 활성 요구사항이 없습니다._');
    lines.push('');
  } else {
    lines.push('| Chapter | 업무 영역 | 활성 REQ | 완료 | 코드 매핑 | 테스트 매핑 |');
    lines.push('| --- | --- | --- | --- | --- | --- |');
    sortedDomains.forEach((area, idx) => {
      const domRows = domainMap.get(area)!;
      const domDone = domRows.filter((r) => r.req.status === 'DONE').length;
      const domCode = domRows.filter((r) => r.hasCode).length;
      const domTest = domRows.filter((r) => r.hasTest).length;
      lines.push(
        `| Chapter ${idx + 1} | ${escapeMdTableCell(getAreaLabel(area))} (\`${area}\`) | ${domRows.length} | ${domDone} | ${domCode}/${domRows.length} | ${domTest}/${domRows.length} |`,
      );
    });
    lines.push('');
  }

  // Chapters with pure ASCII H3 anchors + Dual-Layer <details>
  sortedDomains.forEach((area, idx) => {
    const domRows = domainMap.get(area)!;
    const areaLabel = getAreaLabel(area);
    lines.push(`## Chapter ${idx + 1}. ${areaLabel}`);
    lines.push('');
    lines.push(
      `> **이 장의 업무 흐름**: 이 장은 ${areaLabel} 영역의 총 ${domRows.length}개 핵심 기능 요구사항을 다룹니다. 각 요구사항은 사용자 관점의 업무 목적과 기대 동작을 먼저 설명하고, 하단의 접이식 정밀 계약 블록에 코드 심볼·테스트 참조·세부 절 정보를 분리 보관합니다.`,
    );
    lines.push('');

    for (const row of domRows) {
      const { req, codeRefs, testRefs, l4, l5 } = row;
      const rawNarrative =
        typeof req.summary_human === 'string' && req.summary_human.trim()
          ? req.summary_human.trim()
          : (req.description ?? '')
              .replace(/\r\n/g, '\n')
              .replace(/^무슨 기능인가[^:]*:\s*/i, '')
              .split(/\n\nAcceptance:/i)[0]
              .replace(/\n+/g, ' ')
              .trim();
      const humanSummary =
        rawNarrative && /[.!?다요]$/.test(rawNarrative)
          ? rawNarrative
          : `${rawNarrative || req.title} 기능을 제공하여 사용자가 안정적으로 업무를 처리할 수 있게 합니다. 관련 변경 시 추적성 게이트와 회귀 검증 기준으로 활용됩니다.`;

      // Pure ASCII H3 + next-line bold title (REQ-PDET-013)
      lines.push(`### ${req.id}`);
      lines.push(`**${req.title}**`);
      lines.push('');
      lines.push(`- **무슨 기능인가**: ${humanSummary}`);
      lines.push(
        `- **연결 문서**: 정본 ${formatLabeledEntityLink(req.id, req.title, `../specs/${encodeURIComponent(req.id)}.yaml`)} · 상태 \`${req.status}\` · 우선순위 \`${req.priority}\``,
      );
      lines.push('');
      lines.push('<details>');
      lines.push('<summary>에이전트·개발자 정밀 추적 메타데이터 (Code Refs · Tests · Clauses)</summary>');
      lines.push('');
      lines.push(`- **status**: \`${req.status}\``);
      lines.push(`- **priority**: \`${req.priority}\``);
      lines.push(
        `- **depth_clauses**: \`${req.depth_level ? `L${req.depth_level}` : `D${req.detail_level ?? 1}`} (${l4} L4 / ${l5} L5)\``,
      );
      if (req.parent_req) {
        lines.push(`- **parent_req**: \`${req.parent_req}\``);
      }
      lines.push(
        `- **code_refs**: ${codeRefs.length > 0 ? codeRefs.map((r) => `\`${r}\``).join(', ') : '[]'}`,
      );
      lines.push(
        `- **test_refs**: ${testRefs.length > 0 ? testRefs.map((r) => `\`${r}\``).join(', ') : '[]'}`,
      );
      lines.push('');
      lines.push('</details>');
      lines.push('');
    }
  });

  const body = lines.join('\n').replace(/\r\n/g, '\n').replace(/\s+$/, '') + '\n';
  const hash = crypto.createHash('sha256').update(body, 'utf8').digest('hex');
  const header = `<!-- fugue-matrix-sha256: ${hash} -->`;
  const markdown = `${header}\n${body}`;

  return {
    hash,
    header,
    body,
    markdown,
    stats: {
      project_name: projectName,
      active_reqs: activeReqs,
      done_reqs: doneReqs,
      l4_clauses: totalL4,
      l5_clauses: totalL5,
      code_mapped_reqs: codeMappedReqs,
      symbol_mapped_reqs: symbolMappedReqs,
      symbol_mapped_pct: symbolMappedPct,
      test_mapped_reqs: testMappedReqs,
      unresolved_unknowns: unresolvedUnknowns.length,
      total_unknowns: allUnknowns.length,
      domains_count: sortedDomains.length,
    },
  };
}

/**
 * Deterministically compile .fugue/matrix/MATRIX.md from .fugue/ SSOT.
 * Uses Dual-Layer OKF v0.1 format when `okf.enabled: true` (or `opts.dualLayer: true`);
 * preserves v0.10.0 format for legacy workspaces (Opt-in compatibility).
 */
export function compileMatrixMarkdown(
  fuguePath: string,
  opts?: { dualLayer?: boolean },
): CompiledMatrix {
  const config = loadConfig(fuguePath);
  if (opts?.dualLayer === true || isOkfEnabled(config)) {
    return compileDualLayerMatrixMarkdown(fuguePath);
  }
  const projectRoot = path.dirname(fuguePath);
  const kickoff = loadKickoff(fuguePath);
  const projectName =
    config.project_name || kickoff?.project_name || path.basename(projectRoot);
  const configuredAreas = config.generation?.req_naming?.areas ?? {};

  const allSpecs = loadSpecs(fuguePath).sort((a, b) => compareLex(a.id, b.id));
  const activeSpecs = allSpecs.filter((s) => s.status !== 'DEPRECATED');
  const matrix = loadMatrix(fuguePath);
  const entries = matrix?.entries ?? {};

  const allUnknowns: UnknownData[] = loadUnknowns(fuguePath).sort((a, b) =>
    compareLex(a.id, b.id),
  );
  const unresolvedUnknowns = allUnknowns.filter((u) => u.status !== 'resolved');

  interface EnrichedReqRow {
    req: ReqSpec;
    area: string;
    codeRefs: string[];
    testRefs: string[];
    l4: number;
    l5: number;
    hasCode: boolean;
    hasSymbol: boolean;
    hasTest: boolean;
  }

  const rows: EnrichedReqRow[] = activeSpecs.map((req) => {
    const area = extractReqArea(req.id);
    const entry = entries[req.id];
    const { l4, l5, clauseTestRefs } = countReqClauses(req);
    const rawCodeRefs = entry?.code_refs ?? req.code_refs ?? [];
    const rawTestRefs = entry?.test_refs ?? req.test_refs ?? [];
    const codeRefs = [...new Set(rawCodeRefs.filter((r) => typeof r === 'string' && r.trim().length > 0))];
    const testRefs = [
      ...new Set(
        [...rawTestRefs, ...clauseTestRefs].filter(
          (r) => typeof r === 'string' && r.trim().length > 0,
        ),
      ),
    ];

    return {
      req,
      area,
      codeRefs,
      testRefs,
      l4,
      l5,
      hasCode: codeRefs.length > 0,
      hasSymbol: codeRefs.some(isSymbolCodeRef),
      hasTest: testRefs.length > 0,
    };
  });

  const activeReqs = rows.length;
  const doneReqs = rows.filter((r) => r.req.status === 'DONE').length;
  const donePct = activeReqs > 0 ? Math.round((doneReqs / activeReqs) * 100) : 0;
  const totalL4 = rows.reduce((sum, r) => sum + r.l4, 0);
  const totalL5 = rows.reduce((sum, r) => sum + r.l5, 0);
  const codeMappedReqs = rows.filter((r) => r.hasCode).length;
  const symbolMappedReqs = rows.filter((r) => r.hasSymbol).length;
  const symbolMappedPct =
    activeReqs > 0 ? Math.round((symbolMappedReqs / activeReqs) * 100) : 0;
  const testMappedReqs = rows.filter((r) => r.hasTest).length;

  // Group rows by domain area in deterministic lexicographical order
  const domainMap = new Map<string, EnrichedReqRow[]>();
  for (const row of rows) {
    if (!domainMap.has(row.area)) {
      domainMap.set(row.area, []);
    }
    domainMap.get(row.area)!.push(row);
  }
  const sortedDomains = [...domainMap.keys()].sort(compareLex);

  function getAreaLabel(area: string): string {
    const custom = configuredAreas[area];
    if (typeof custom === 'string' && custom.trim().length > 0) {
      return custom.trim();
    }
    return area === 'GEN' ? 'General' : `${area} Domain`;
  }

  function countDomainOpenUnknowns(area: string): number {
    return unresolvedUnknowns.filter((u) => {
      if (u.domain.trim().toUpperCase() === area) return true;
      return (u.blocking_reqs ?? []).some((rid) => extractReqArea(rid) === area);
    }).length;
  }

  const lines: string[] = [];
  lines.push(`# Traceability Matrix — ${projectName}`);
  lines.push('');
  lines.push(
    '> **AUTO-GENERATED FROM `.fugue/` SSOT — DO NOT EDIT THIS FILE MANUALLY.**',
  );
  lines.push(
    '> Recompile via `fugue sync` and verify via `fugue sync --check-matrix`.',
  );
  lines.push('');

  // Section 1: Executive Coverage Summary
  lines.push('## 1. Executive Coverage Summary');
  lines.push('');
  lines.push('| Metric | Value |');
  lines.push('| --- | --- |');
  lines.push(`| Active REQs | ${activeReqs} |`);
  lines.push(`| DONE REQs | ${doneReqs} (${donePct}%) |`);
  lines.push(`| L4 Clauses | ${totalL4} |`);
  lines.push(`| L5 Acceptance Criteria | ${totalL5} |`);
  lines.push(`| Code-Mapped REQs | ${codeMappedReqs} / ${activeReqs} |`);
  lines.push(
    `| Symbol-Mapped REQs (\`file#symbol\`) | ${symbolMappedReqs} / ${activeReqs} (${symbolMappedPct}%) |`,
  );
  lines.push(`| Test-Mapped REQs | ${testMappedReqs} / ${activeReqs} |`);
  lines.push(`| Unresolved Unknowns | ${unresolvedUnknowns.length} |`);
  lines.push('');

  // Section 2: Domain Summary
  lines.push('## 2. Domain Summary');
  lines.push('');
  if (sortedDomains.length === 0) {
    lines.push('_No active requirements in `.fugue/specs/`._');
    lines.push('');
  } else {
    lines.push(
      '| Domain | Description | REQs | L4 / L5 Clauses | Symbol Refs | Test Mapped | Open Unknowns |',
    );
    lines.push('| --- | --- | --- | --- | --- | --- | --- |');
    for (const area of sortedDomains) {
      const domRows = domainMap.get(area)!;
      const domL4 = domRows.reduce((s, r) => s + r.l4, 0);
      const domL5 = domRows.reduce((s, r) => s + r.l5, 0);
      const domSym = domRows.filter((r) => r.hasSymbol).length;
      const domTest = domRows.filter((r) => r.hasTest).length;
      const domOpenUnk = countDomainOpenUnknowns(area);
      lines.push(
        `| \`${escapeMdTableCell(area)}\` | ${escapeMdTableCell(getAreaLabel(area))} | ${domRows.length} | ${domL4} / ${domL5} | ${domSym} / ${domRows.length} | ${domTest} / ${domRows.length} | ${domOpenUnk} |`,
      );
    }
    lines.push('');
  }

  // Section 3: Requirement Traceability by Domain
  lines.push('## 3. Requirement Traceability by Domain');
  lines.push('');
  if (sortedDomains.length === 0) {
    lines.push('_No requirements to display._');
    lines.push('');
  } else {
    for (const area of sortedDomains) {
      const domRows = domainMap.get(area)!;
      lines.push(`### ${area} — ${getAreaLabel(area)}`);
      lines.push('');
      lines.push(
        '| REQ ID | Title | Status | Priority | Depth / Clauses | Code Refs | Test Refs |',
      );
      lines.push('| --- | --- | --- | --- | --- | --- | --- |');

      for (const row of domRows) {
        const { req, codeRefs, testRefs, l4, l5 } = row;
        const reqLink = `[${escapeMdTableCell(req.id)}](../specs/${encodeURIComponent(req.id)}.yaml)`;
        const titleCell = escapeMdTableCell(req.title);
        const statusCell = formatCodeSpanCell(req.status);
        const priorityCell = formatCodeSpanCell(req.priority);
        const depthLabel = req.depth_level
          ? `L${req.depth_level}`
          : `D${req.detail_level ?? 1}`;
        const parentSuffix = req.parent_req
          ? ` (↑${escapeMdTableCell(String(req.parent_req))})`
          : '';
        const clausesCell = `${depthLabel}${parentSuffix} · ${l4} L4 / ${l5} L5`;
        const codeCell =
          codeRefs.length > 0 ? codeRefs.map(formatCodeSpanCell).join('<br>') : '—';
        const testCell =
          testRefs.length > 0 ? testRefs.map(formatCodeSpanCell).join('<br>') : '—';

        lines.push(
          `| ${reqLink} | ${titleCell} | ${statusCell} | ${priorityCell} | ${clausesCell} | ${codeCell} | ${testCell} |`,
        );
      }
      lines.push('');
    }
  }

  // Section 4 (conditional): Residual Unknowns Ledger
  if (allUnknowns.length > 0) {
    lines.push('## 4. Residual Unknowns Ledger');
    lines.push('');
    lines.push('| UNK ID | Severity | Status | Domain | Blocking REQs | Question |');
    lines.push('| --- | --- | --- | --- | --- | --- |');
    for (const unk of allUnknowns) {
      const unkLink = `[${escapeMdTableCell(unk.id)}](../unknowns/${encodeURIComponent(unk.id)}.yaml)`;
      const sevCell = formatCodeSpanCell(unk.severity);
      const stCell = formatCodeSpanCell(unk.status);
      const domCell = formatCodeSpanCell(unk.domain);
      const blockingCell =
        Array.isArray(unk.blocking_reqs) && unk.blocking_reqs.length > 0
          ? unk.blocking_reqs.map(formatCodeSpanCell).join('<br>')
          : '—';
      const qCell = escapeMdTableCell(unk.question);
      lines.push(
        `| ${unkLink} | ${sevCell} | ${stCell} | ${domCell} | ${blockingCell} | ${qCell} |`,
      );
    }
    lines.push('');
  }

  const body = lines.join('\n').replace(/\r\n/g, '\n').replace(/\s+$/, '') + '\n';
  const hash = crypto.createHash('sha256').update(body, 'utf8').digest('hex');
  const header = `<!-- fugue-matrix-sha256: ${hash} -->`;
  const markdown = `${header}\n${body}`;

  return {
    hash,
    header,
    body,
    markdown,
    stats: {
      project_name: projectName,
      active_reqs: activeReqs,
      done_reqs: doneReqs,
      l4_clauses: totalL4,
      l5_clauses: totalL5,
      code_mapped_reqs: codeMappedReqs,
      symbol_mapped_reqs: symbolMappedReqs,
      symbol_mapped_pct: symbolMappedPct,
      test_mapped_reqs: testMappedReqs,
      unresolved_unknowns: unresolvedUnknowns.length,
      total_unknowns: allUnknowns.length,
      domains_count: sortedDomains.length,
    },
  };
}

/**
 * Compile and atomically write .fugue/matrix/MATRIX.md (or custom target path).
 */
export function writeCompiledMatrixMarkdown(
  fuguePath: string,
  outPath?: string,
): { outPath: string; compiled: CompiledMatrix } {
  const resolvedOut = resolveMatrixMarkdownPath(fuguePath, outPath);
  const compiled = compileMatrixMarkdown(fuguePath);
  writeFileAtomic(resolvedOut, compiled.markdown);
  return { outPath: resolvedOut, compiled };
}

/**
 * Verify whether MATRIX.md matches the latest deterministic .fugue/ SSOT compilation.
 */
export function checkMatrixDrift(
  fuguePath: string,
  targetPath?: string,
): MatrixDriftCheckResult {
  const resolvedTarget = resolveMatrixMarkdownPath(fuguePath, targetPath);
  const compiled = compileMatrixMarkdown(fuguePath);

  if (!fs.existsSync(resolvedTarget)) {
    return {
      inSync: false,
      code: 'MATRIX_DRIFT_DETECTED',
      expectedHash: compiled.hash,
      existingHash: null,
      targetPath: resolvedTarget,
      reason: `MATRIX.md file missing at ${resolvedTarget}`,
      compiled,
    };
  }

  const rawExisting = fs.readFileSync(resolvedTarget, 'utf-8').replace(/\r\n/g, '\n');
  const headerMatch = rawExisting.match(MATRIX_HASH_HEADER_REGEX);
  const existingHash = headerMatch ? headerMatch[1] : null;

  if (!existingHash || !headerMatch) {
    return {
      inSync: false,
      code: 'MATRIX_DRIFT_DETECTED',
      expectedHash: compiled.hash,
      existingHash: null,
      targetPath: resolvedTarget,
      reason: 'Missing or corrupted fugue-matrix-sha256 header comment on line 1',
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
      code: 'MATRIX_DRIFT_DETECTED',
      expectedHash: compiled.hash,
      existingHash,
      targetPath: resolvedTarget,
      reason: 'Manual edit detected: MATRIX.md content diverges from embedded sha256 header',
      compiled,
    };
  }

  if (existingHash !== compiled.hash || rawExisting !== compiled.markdown) {
    return {
      inSync: false,
      code: 'MATRIX_DRIFT_DETECTED',
      expectedHash: compiled.hash,
      existingHash,
      targetPath: resolvedTarget,
      reason: '.fugue/ SSOT changed since MATRIX.md was last compiled',
      compiled,
    };
  }

  return {
    inSync: true,
    code: 'MATRIX_IN_SYNC',
    expectedHash: compiled.hash,
    existingHash,
    targetPath: resolvedTarget,
    compiled,
  };
}

/**
 * Rebuild matrix.yaml and MATRIX.md atomically from current .fugue/specs/ SSOT.
 */
export function rebuildMatrixFromSpecs(fuguePath: string): {
  matrix: TraceMatrix;
  outPath: string;
  compiled: CompiledMatrix;
} {
  const specs = loadSpecs(fuguePath);
  const existingMatrix = loadMatrix(fuguePath);
  const matrix = createEmptyMatrix(specs);
  if (existingMatrix?.created) {
    matrix.created = existingMatrix.created;
  }
  saveMatrix(fuguePath, matrix);
  const { outPath, compiled } = writeCompiledMatrixMarkdown(fuguePath);
  return { matrix, outPath, compiled };
}
