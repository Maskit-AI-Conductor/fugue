/**
 * OKF Strict Verification & Fake-Completion / Boilerplate TC Detector
 * (REQ-VRFY-004, REQ-VRFY-005).
 *
 * Opt-in guarded: hard gate enforced ONLY when `.fugue/config.yaml` has `okf.enabled: true`.
 * 100% deterministic, zero-LLM.
 */

import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import {
  loadConfig,
  loadSpecs,
  getCodeRefExcludeGlobs,
  evaluateCodeRefs,
  symbolExistsInContent,
  type FugueConfig,
  type ReqSpec,
} from './project.js';
import { indexOkfGraph, type OkfGraphCache } from './okf-graph.js';
import { isCodeRefExcluded } from './okf-upsert.js';

export type OkfVerifyViolationCode =
  | 'FAKE_DONE_NO_CODE_REF'
  | 'POLLUTED_CODE_REF'
  | 'PHANTOM_TEST_REF'
  | 'BOILERPLATE_TC_TEXT'
  | 'DUPLICATE_BOILERPLATE_TC'
  | 'BROKEN_OKF_LINK'
  | 'MISSING_EDGE_CASE_TC'
  | 'MISSING_E2E_TC'
  | 'STALE_EVIDENCE';

export interface OkfVerifyViolation {
  entity_id: string;
  code: OkfVerifyViolationCode;
  severity: 'FAIL' | 'WARN';
  refs?: string[];
  message: string;
  remediation: string;
}

export interface TestRunEvidenceFile {
  git_head?: string;
  ran_at?: string;
  passed?: number;
  failed?: number;
  skipped_required?: number;
  results?: Array<{
    tc_id?: string;
    file?: string;
    symbol?: string;
    status?: string;
  }>;
}

export interface OkfStrictVerifyReport {
  okf_enabled: boolean;
  passed: boolean;
  gate: 'PASS' | 'FAIL';
  violations: OkfVerifyViolation[];
  summary: {
    total_violations: number;
    by_code: Record<string, number>;
    okf_nodes: number;
    broken_links: number;
    evidence_status: 'VALID' | 'STALE' | 'MISSING' | 'FAILED';
  };
}

const BOILERPLATE_PHRASES = [
  '정상 동작한다',
  '정상적으로 동작한다',
  '권한 유지',
  '권한이 유지된다',
  '빈 값 안내',
  '빈 값일 때 안내한다',
  '오류 없이 동작',
  '정상 처리된다',
];

const CONCRETE_ASSERTION_RE =
  /(?:Given|When|Then|HTTP\s*\d{3}|\b(?:200|201|400|401|403|404|409|422|500)\b|assert|expect\(|==|!=|>=|<=|\d+\s*(?:건|원|ms|초|%|MB|KB))/i;

const EDGE_CATEGORIES = new Set(['edge:auth', 'edge:boundary', 'edge:concurrency']);

function getCurrentGitHead(projectRoot: string): string | null {
  try {
    return execSync('git rev-parse HEAD', {
      cwd: projectRoot,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

export function isBoilerplateText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const hitCount = BOILERPLATE_PHRASES.filter((p) => trimmed.includes(p)).length;
  if (hitCount === 0) return false;
  if (CONCRETE_ASSERTION_RE.test(trimmed)) return false;
  return true;
}

function normalizeTextForDupCheck(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toLowerCase();
}

function checkTestRefExists(
  projectRoot: string,
  rawRef: string,
  fileCache: Map<string, string | null>,
): boolean {
  const trimmed = rawRef.trim();
  if (!trimmed) return false;
  const hashIdx = trimmed.indexOf('#');
  const filePart = (hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed).trim();
  const symPart = hashIdx >= 0 ? trimmed.slice(hashIdx + 1).trim() : '';

  // Pure string label with no path separator and no file extension -> phantom string ref
  if (!filePart.includes('/') && !filePart.includes('.')) {
    return false;
  }

  const absPath = path.resolve(projectRoot, filePart);
  if (!fileCache.has(absPath)) {
    try {
      if (fs.existsSync(absPath) && fs.statSync(absPath).isFile()) {
        fileCache.set(absPath, fs.readFileSync(absPath, 'utf-8'));
      } else {
        fileCache.set(absPath, null);
      }
    } catch {
      fileCache.set(absPath, null);
    }
  }
  const content = fileCache.get(absPath) ?? null;
  if (content === null) return false;
  if (!symPart) return true;
  return symbolExistsInContent(content, symPart);
}

/**
 * Evaluate strict OKF 4-pillar verification rules (REQ-VRFY-004 & REQ-VRFY-005).
 */
export function runOkfStrictVerify(
  fuguePath: string,
  opts?: { config?: FugueConfig; requireEdgeAndE2e?: boolean; requireEvidenceFile?: boolean },
): OkfStrictVerifyReport {
  const projectRoot = path.dirname(fuguePath);
  const config = opts?.config ?? loadConfig(fuguePath);
  const excludeGlobs = getCodeRefExcludeGlobs(config);
  const fileCache = new Map<string, string | null>();
  const violations: OkfVerifyViolation[] = [];

  const graph: OkfGraphCache = indexOkfGraph(fuguePath, { writeCache: false, config });
  const yamlSpecs: ReqSpec[] = loadSpecs(fuguePath);

  // 1. Broken 4-pillar links
  for (const bl of graph.integrity.broken_links) {
    violations.push({
      entity_id: bl.from_id,
      code: 'BROKEN_OKF_LINK',
      severity: 'FAIL',
      refs: [bl.target],
      message: `${bl.from_id} (${bl.source_file}:${bl.line}) has broken link to "${bl.target}": ${bl.reason}`,
      remediation: 'Fix the target file path or pure ASCII H3 anchor and run `fugue graph index`.',
    });
  }

  // Build adjacency map for OKF graph
  const adj = new Map<string, Set<string>>();
  for (const e of graph.edges) {
    if (!adj.has(e.from)) adj.set(e.from, new Set());
    if (!adj.has(e.to)) adj.set(e.to, new Set());
    adj.get(e.from)!.add(e.to);
    adj.get(e.to)!.add(e.from);
  }

  // Unified active REQ records from both OKF specs/ and .fugue/specs/
  interface UnifiedReq {
    id: string;
    status: string;
    code_refs: string[];
    test_refs: string[];
    fromOkf: boolean;
  }
  const unifiedReqs = new Map<string, UnifiedReq>();

  for (const node of Object.values(graph.nodes)) {
    if (node.pillar !== 'REQ' || node.status === 'DEPRECATED') continue;
    unifiedReqs.set(node.id, {
      id: node.id,
      status: node.status,
      code_refs: [...node.code_refs],
      test_refs: [...node.test_refs],
      fromOkf: true,
    });
  }
  for (const spec of yamlSpecs) {
    if (spec.status === 'DEPRECATED') continue;
    const existing = unifiedReqs.get(spec.id);
    if (existing) {
      existing.code_refs = [...new Set([...existing.code_refs, ...(spec.code_refs ?? [])])];
      existing.test_refs = [...new Set([...existing.test_refs, ...(spec.test_refs ?? [])])];
      if (spec.status === 'DONE') existing.status = 'DONE';
    } else {
      unifiedReqs.set(spec.id, {
        id: spec.id,
        status: spec.status,
        code_refs: [...(spec.code_refs ?? [])],
        test_refs: [...(spec.test_refs ?? [])],
        fromOkf: false,
      });
    }
  }

  // 2. Check code_refs pollution & FAKE_DONE_NO_CODE_REF & phantom test_refs
  const boilerplateMap = new Map<string, string[]>();

  for (const req of unifiedReqs.values()) {
    const polluted = req.code_refs.filter((r) => isCodeRefExcluded(r, excludeGlobs));
    if (polluted.length > 0) {
      violations.push({
        entity_id: req.id,
        code: 'POLLUTED_CODE_REF',
        severity: 'FAIL',
        refs: polluted,
        message: `${req.id} includes non-code or excluded code_refs: ${polluted.join(', ')}`,
        remediation: 'Remove non-code/excluded paths from code_refs and map real source file#symbol anchors.',
      });
    }

    const nonExcludedRefs = req.code_refs.filter((r) => !isCodeRefExcluded(r, excludeGlobs));
    const codeEval = evaluateCodeRefs(projectRoot, nonExcludedRefs, fileCache);

    if (req.status === 'DONE' && (!codeEval.hasCode || !codeEval.valid)) {
      violations.push({
        entity_id: req.id,
        code: 'FAKE_DONE_NO_CODE_REF',
        severity: 'FAIL',
        refs: req.code_refs,
        message: `${req.id} is marked DONE but has 0 valid real source code_refs (${codeEval.detail})`,
        remediation: 'Attach existing production source file#symbol code_refs or revert status from DONE.',
      });
    }

    // Check test_refs on REQ directly
    const phantomRefs: string[] = [];
    for (const tr of req.test_refs) {
      if (isBoilerplateText(tr)) {
        violations.push({
          entity_id: req.id,
          code: 'BOILERPLATE_TC_TEXT',
          severity: 'FAIL',
          refs: [tr],
          message: `${req.id} contains boilerplate cliché test_ref without verifiable assertion: "${tr}"`,
          remediation: 'Replace boilerplate text with a real executable test file#testName symbol.',
        });
        const norm = normalizeTextForDupCheck(tr);
        if (!boilerplateMap.has(norm)) boilerplateMap.set(norm, []);
        boilerplateMap.get(norm)!.push(req.id);
      } else if (!checkTestRefExists(projectRoot, tr, fileCache)) {
        phantomRefs.push(tr);
      }
    }
    if (phantomRefs.length > 0) {
      violations.push({
        entity_id: req.id,
        code: 'PHANTOM_TEST_REF',
        severity: 'FAIL',
        refs: phantomRefs,
        message: `${req.id} references non-existent test file/symbol(s): ${phantomRefs.join(', ')}`,
        remediation: 'Ensure each test_ref points to an existing test file and symbol (e.g. tests/foo.test.mjs#caseName).',
      });
    }

    // Check linked OKF TC-* nodes for edge-case & serial E2E coverage (REQ-VRFY-004)
    if (req.fromOkf && req.status !== 'DRAFT' && opts?.requireEdgeAndE2e !== false) {
      const neighbors = [...(adj.get(req.id) ?? [])]
        .map((id) => graph.nodes[id])
        .filter((n): n is NonNullable<typeof n> => Boolean(n));
      const linkedTcs = neighbors.filter((n) => n.pillar === 'TC');
      if (linkedTcs.length > 0) {
        const hasEdge = linkedTcs.some(
          (tc) => tc.tc_category && EDGE_CATEGORIES.has(tc.tc_category),
        );
        const hasE2e = linkedTcs.some(
          (tc) =>
            tc.id.startsWith('TC-E2E-') ||
            tc.tc_category === 'e2e:happy_path_serial',
        );
        if (!hasEdge) {
          violations.push({
            entity_id: req.id,
            code: 'MISSING_EDGE_CASE_TC',
            severity: 'FAIL',
            message: `${req.id} has no linked domain edge-case TC (edge:auth / edge:boundary / edge:concurrency)`,
            remediation: 'Link at least one executable domain edge-case TC-* with tc_category set.',
          });
        }
        if (!hasE2e) {
          violations.push({
            entity_id: req.id,
            code: 'MISSING_E2E_TC',
            severity: 'FAIL',
            message: `${req.id} has no linked serial happy-path E2E TC (TC-E2E-* / e2e:happy_path_serial)`,
            remediation: 'Link an executable serial happy-path E2E test case (TC-E2E-*).',
          });
        }
      }
    }
  }

  // 3. Check all OKF TC-* nodes for boilerplate text & phantom test_refs
  for (const node of Object.values(graph.nodes)) {
    if (node.pillar !== 'TC' || node.status === 'DEPRECATED') continue;

    if (isBoilerplateText(node.summary_human)) {
      violations.push({
        entity_id: node.id,
        code: 'BOILERPLATE_TC_TEXT',
        severity: 'FAIL',
        message: `${node.id} summary contains boilerplate cliché text without concrete Given-When-Then or status assertion`,
        remediation: 'Describe concrete inputs, HTTP status codes / expected values, and executable test symbol.',
      });
      const norm = normalizeTextForDupCheck(node.summary_human);
      if (!boilerplateMap.has(norm)) boilerplateMap.set(norm, []);
      boilerplateMap.get(norm)!.push(node.id);
    }

    const phantom = node.test_refs.filter((tr) => !checkTestRefExists(projectRoot, tr, fileCache));
    if (phantom.length > 0) {
      violations.push({
        entity_id: node.id,
        code: 'PHANTOM_TEST_REF',
        severity: 'FAIL',
        refs: phantom,
        message: `${node.id} references non-existent test file/symbol(s): ${phantom.join(', ')}`,
        remediation: 'Point test_refs to existing test file#symbol entries.',
      });
    }
  }

  // Duplicate boilerplate detection across multiple entities
  for (const [text, ids] of boilerplateMap.entries()) {
    const uniqueIds = [...new Set(ids)];
    if (uniqueIds.length >= 2) {
      violations.push({
        entity_id: uniqueIds.join(','),
        code: 'DUPLICATE_BOILERPLATE_TC',
        severity: 'FAIL',
        refs: uniqueIds,
        message: `Identical boilerplate TC text duplicated across ${uniqueIds.length} entities (${uniqueIds.join(', ')}): "${text.slice(0, 60)}"`,
        remediation: 'Write distinct, domain-specific executable test cases for each requirement.',
      });
    }
  }

  // 4. Test execution evidence freshness check (.fugue/evidence/test-run-latest.json)
  const evidencePath = path.join(fuguePath, 'evidence', 'test-run-latest.json');
  let evidenceStatus: 'VALID' | 'STALE' | 'MISSING' | 'FAILED' = 'MISSING';
  if (fs.existsSync(evidencePath)) {
    try {
      const ev = JSON.parse(fs.readFileSync(evidencePath, 'utf-8')) as TestRunEvidenceFile;
      const currentHead = getCurrentGitHead(projectRoot);
      const passedCount =
        typeof ev.passed === 'number'
          ? ev.passed
          : (ev.results ?? []).filter((r) => r.status === 'passed' || r.status === 'pass').length;
      const failedCount =
        typeof ev.failed === 'number'
          ? ev.failed
          : (ev.results ?? []).filter((r) => r.status === 'failed' || r.status === 'fail').length;
      const skippedReq = typeof ev.skipped_required === 'number' ? ev.skipped_required : 0;

      if (failedCount > 0 || passedCount <= 0 || skippedReq > 0) {
        evidenceStatus = 'FAILED';
        violations.push({
          entity_id: 'TEST-EVIDENCE',
          code: 'STALE_EVIDENCE',
          severity: 'FAIL',
          message: `Test run evidence did not pass (passed=${passedCount}, failed=${failedCount}, skipped_required=${skippedReq})`,
          remediation: 'Re-run test suite and update .fugue/evidence/test-run-latest.json with passing results.',
        });
      } else if (ev.git_head && currentHead && ev.git_head.trim() !== currentHead) {
        evidenceStatus = 'STALE';
        violations.push({
          entity_id: 'TEST-EVIDENCE',
          code: 'STALE_EVIDENCE',
          severity: 'FAIL',
          message: `Test evidence git_head (${ev.git_head}) does not match current HEAD (${currentHead})`,
          remediation: 'Re-run test suite on current HEAD to refresh .fugue/evidence/test-run-latest.json.',
        });
      } else {
        evidenceStatus = 'VALID';
      }
    } catch {
      evidenceStatus = 'STALE';
      violations.push({
        entity_id: 'TEST-EVIDENCE',
        code: 'STALE_EVIDENCE',
        severity: 'FAIL',
        message: 'Corrupted .fugue/evidence/test-run-latest.json',
        remediation: 'Regenerate valid JSON evidence from test runner.',
      });
    }
  } else if (opts?.requireEvidenceFile) {
    violations.push({
      entity_id: 'TEST-EVIDENCE',
      code: 'STALE_EVIDENCE',
      severity: 'FAIL',
      message: 'Missing test execution evidence file (.fugue/evidence/test-run-latest.json)',
      remediation: 'Run test suite and record pass evidence at .fugue/evidence/test-run-latest.json.',
    });
  }

  const byCode: Record<string, number> = {};
  for (const v of violations) {
    byCode[v.code] = (byCode[v.code] ?? 0) + 1;
  }

  const failCount = violations.filter((v) => v.severity === 'FAIL').length;

  return {
    okf_enabled: true,
    passed: failCount === 0,
    gate: failCount === 0 ? 'PASS' : 'FAIL',
    violations,
    summary: {
      total_violations: violations.length,
      by_code: byCode,
      okf_nodes: Object.keys(graph.nodes).length,
      broken_links: graph.integrity.broken_links.length,
      evidence_status: evidenceStatus,
    },
  };
}
