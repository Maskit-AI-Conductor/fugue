/**
 * WP-1 / Fugue v3.1 Granularity (L1~L5), MATRIX.md Compiler, OKF Harness Slicing,
 * Reverse Impact Graph, and REA / S3-Tree Importers Verification Suite (V31-TC-1 ~ V31-TC-5).
 *
 * Run: node --test tests/wp1-v31-granularity-okf-rea.test.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  initProject,
  SUBDIRS,
  CASE_KINDS,
  PROOF_TYPES,
  SchemaValidationError,
  validateReqSpec,
  validateUnknownData,
  saveSpec,
  loadSpecs,
  saveTask,
  saveKickoff,
  loadKickoff,
  nextUnknownId,
  saveUnknown,
  loadUnknown,
  loadUnknowns,
  loadUnknownsWithDiagnostics,
} from '../dist/core/project.js';
import {
  MATRIX_HASH_HEADER_REGEX,
  compileMatrixMarkdown,
  writeCompiledMatrixMarkdown,
  checkMatrixDrift,
} from '../dist/core/matrix.js';
import { compileHarness } from '../dist/core/harness.js';
import { saveYaml } from '../dist/utils/yaml.js';
import { handleRequest, getToolList } from '../dist/mcp/tools.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FUGUE_CLI = path.resolve(__dirname, '../dist/index.js');

function makeTempWorkspace(prefix = 'fugue-v31-') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const fugueDir = initProject(root);
  return { root, fugueDir };
}

function cleanupWorkspace(root) {
  fs.rmSync(root, { recursive: true, force: true });
}

test('V31-TC-1: L1~L5 structured clauses, parent_req, depth_level, and verification_policy validation & lossless preservation across saveSpec / MCP fugue_save_reqs', async () => {
  const { root, fugueDir } = makeTempWorkspace('fugue-v31-tc1-');
  try {
    assert.deepEqual(
      [...CASE_KINDS],
      ['positive', 'negative', 'malformed', 'cancellation', 'teardown'],
    );
    assert.deepEqual([...PROOF_TYPES], ['screen', 'api', 'unit', 'e2e', 'doc']);

    const v31Req = {
      id: 'REQ-SCOP-001',
      title: '과업 범위 ETA 시뮬레이션 및 Dry-run 검증',
      priority: 'HIGH',
      description: '과업 범위 변경 시 영업일 기반 ETA 및 회귀 영향을 계산한다.',
      status: 'CONFIRMED',
      created: '2026-12-08T00:00:00.000Z',
      parent_req: 'SFR-012',
      depth_level: 3,
      code_refs: ['web/mockup/v61-views.js#renderScope'],
      test_refs: ['REQ-SCOP-001-TC-01'],
      clauses: [
        {
          id: 'L4-01',
          title: 'ETA 계산 및 오류 입력 차단',
          screen_id: 'SCR-SCOP-01',
          locked_actions: ['ETA 시뮬레이션 실행', 'Dry-run 리포트 보기'],
          items: [
            {
              id: 'L5-01a',
              rule: '정상 공수 입력 시 공휴일 제외 예상 완료일을 표시한다.',
              case_kind: 'positive',
              proof_type: 'screen',
              test_ref: 'REQ-SCOP-001-TC-01',
              evidence_id: 'ev_1111111111111111111111111111111111111111111111111111111111111111',
            },
            {
              id: 'L5-01b',
              rule: '0 이하 공수 또는 잘못된 날짜 형식 입력 시 계산을 거부한다.',
              case_kind: 'malformed',
              proof_type: 'unit',
              test_ref: 'REQ-SCOP-001-TC-02',
            },
          ],
        },
      ],
      verification_policy: {
        required_case_kinds: ['positive', 'malformed'],
        required_authority: 'renderer',
        confidence: 'observed',
        evidence_ids: ['ev_1111111111111111111111111111111111111111111111111111111111111111'],
      },
    };

    assert.equal(validateReqSpec(v31Req).ok, true);
    saveSpec(fugueDir, v31Req, 'v31-test');

    // Invalid v3.1 schema values must be rejected
    assert.equal(validateReqSpec({ ...v31Req, depth_level: 6 }).ok, false);
    assert.equal(
      validateReqSpec({
        ...v31Req,
        clauses: [{ id: 'L4-01', title: 'Bad', items: [{ id: 'L5-01a', rule: 'x', case_kind: 'bogus' }] }],
      }).ok,
      false,
    );
    assert.throws(
      () =>
        saveSpec(fugueDir, {
          ...v31Req,
          id: 'REQ-SCOP-999',
          verification_policy: { required_authority: 'invalid-authority' },
        }),
      SchemaValidationError,
    );

    // Re-save via saveSpec omitting v3.1 fields -> must preserve 100% losslessly
    saveSpec(
      fugueDir,
      {
        id: 'REQ-SCOP-001',
        title: '과업 범위 ETA 시뮬레이션 및 Dry-run 검증',
        priority: 'HIGH',
        description: '설명 문구 업데이트 1차',
        status: 'CONFIRMED',
        created: '2026-12-08T01:00:00.000Z',
      },
      'editor-a',
    );

    const afterSaveSpec = loadSpecs(fugueDir).find((s) => s.id === 'REQ-SCOP-001');
    assert.ok(afterSaveSpec);
    assert.equal(afterSaveSpec.parent_req, 'SFR-012');
    assert.equal(afterSaveSpec.depth_level, 3);
    assert.equal(afterSaveSpec.clauses?.length, 1);
    assert.equal(afterSaveSpec.clauses?.[0].screen_id, 'SCR-SCOP-01');
    assert.equal(afterSaveSpec.clauses?.[0].items.length, 2);
    assert.equal(afterSaveSpec.clauses?.[0].items[1].case_kind, 'malformed');
    assert.equal(afterSaveSpec.verification_policy?.required_authority, 'renderer');
    assert.equal(afterSaveSpec.verification_policy?.confidence, 'observed');

    // Re-save via MCP fugue_save_reqs omitting v3.1 fields -> must also preserve 100% losslessly
    const mcpRes = await handleRequest('fugue_save_reqs', {
      path: root,
      reqs: [
        {
          id: 'REQ-SCOP-001',
          title: '과업 범위 ETA 시뮬레이션 및 Dry-run 검증',
          priority: 'HIGH',
          description: '설명 문구 업데이트 2차 (MCP)',
        },
      ],
    });
    assert.ok(!mcpRes.isError);

    const afterMcp = loadSpecs(fugueDir).find((s) => s.id === 'REQ-SCOP-001');
    assert.ok(afterMcp);
    assert.equal(afterMcp.parent_req, 'SFR-012');
    assert.equal(afterMcp.depth_level, 3);
    assert.equal(afterMcp.clauses?.[0].items[0].id, 'L5-01a');
    assert.deepEqual(afterMcp.verification_policy?.required_case_kinds, ['positive', 'malformed']);
  } finally {
    cleanupWorkspace(root);
  }
});

test('V31-TC-2: UnknownData (.fugue/unknowns/UNK-NNN.yaml) persistence, fault isolation, and Fail-Closed verified evidence enforcement', () => {
  const { root, fugueDir } = makeTempWorkspace('fugue-v31-tc2-');
  try {
    assert.ok(SUBDIRS.includes('unknowns'), 'SUBDIRS must include unknowns');
    assert.ok(fs.existsSync(path.join(fugueDir, 'unknowns')), '.fugue/unknowns/ must exist');

    assert.equal(nextUnknownId(fugueDir), 'UNK-001');

    const openUnk = {
      id: 'UNK-001',
      source_unknown_id: 'unk_' + 'f'.repeat(64),
      question: '부분 취소 시 PG 수수료 절사 단위가 1원인지 10원인지 미확인',
      status: 'open',
      severity: 'critical',
      domain: 'PAY',
      blocking_reqs: ['REQ-PAY-001'],
      required_authority: 'live-observation',
      recommended_probes: [
        {
          operation: 'capture_browser_scenario',
          rationale: '스테이징 부분환불 웹훅 페이로드 실측 확인',
        },
      ],
    };

    assert.equal(validateUnknownData(openUnk).ok, true);
    saveUnknown(fugueDir, openUnk);
    assert.equal(nextUnknownId(fugueDir), 'UNK-002');

    const loaded = loadUnknown(fugueDir, 'UNK-001');
    assert.ok(loaded);
    assert.equal(loaded.severity, 'critical');
    assert.deepEqual(loaded.blocking_reqs, ['REQ-PAY-001']);

    // Fail-Closed Check 1: status === 'resolved' without resolution object MUST throw
    assert.throws(
      () =>
        saveUnknown(fugueDir, {
          ...openUnk,
          status: 'resolved',
        }),
      SchemaValidationError,
    );

    // Fail-Closed Check 2: disposition === 'verified' with empty evidence_ids: [] MUST throw SchemaValidationError
    assert.throws(
      () =>
        saveUnknown(fugueDir, {
          ...openUnk,
          status: 'resolved',
          resolution: {
            disposition: 'verified',
            rationale: '임의 추측으로 10원 절사라고 가정함',
            evidence_ids: [],
          },
        }),
      SchemaValidationError,
    );

    // Valid resolution with observed evidence_id -> MUST succeed
    const validEvidenceId = 'ev_' + '2'.repeat(64);
    saveUnknown(fugueDir, {
      ...openUnk,
      status: 'resolved',
      resolution: {
        disposition: 'verified',
        rationale: '토스페이먼츠 실측 웹훅 캡처로 10원 단위 절사 확인 완료',
        evidence_ids: [validEvidenceId],
        resolved_at: '2026-12-08T08:00:00.000Z',
      },
    });

    const resolvedLoaded = loadUnknown(fugueDir, 'UNK-001');
    assert.equal(resolvedLoaded?.status, 'resolved');
    assert.deepEqual(resolvedLoaded?.resolution?.evidence_ids, [validEvidenceId]);

    // Corrupted UNK YAML isolation check
    fs.writeFileSync(path.join(fugueDir, 'unknowns', 'UNK-999.yaml'), '::: broken [[[', 'utf-8');
    const diag = loadUnknownsWithDiagnostics(fugueDir);
    assert.equal(diag.unknowns.length, 1);
    assert.equal(diag.corrupted_unknowns.length, 1);
    assert.equal(loadUnknowns(fugueDir).length, 1);
  } finally {
    cleanupWorkspace(root);
  }
});

test('V31-TC-3: Deterministic MATRIX.md compilation (sha256 header, domain/symbol/L4-L5 stats, pipe escaping) & fugue sync --check-matrix drift detection', () => {
  const { root, fugueDir } = makeTempWorkspace('fugue-v31-tc3-');
  try {
    saveSpec(fugueDir, {
      id: 'REQ-SCOP-001',
      title: '범위 계산 | 파이프 문자 포함 제목\n줄바꿈 테스트',
      priority: 'HIGH',
      description: '범위 계산 명세',
      status: 'DONE',
      created: '2026-12-08T00:00:00.000Z',
      depth_level: 3,
      parent_req: 'SFR-012',
      code_refs: ['src/scope/calc.ts#computeEta', 'src/scope/view.ts#renderEta'],
      test_refs: ['REQ-SCOP-001-TC-01', 'REQ-SCOP-001-TC-02'],
      clauses: [
        {
          id: 'L4-01',
          title: 'ETA 계산',
          items: [
            { id: 'L5-01a', rule: '정상 계산', case_kind: 'positive' },
            { id: 'L5-01b', rule: '오류 차단', case_kind: 'negative' },
          ],
        },
      ],
    });

    saveSpec(fugueDir, {
      id: 'REQ-PAY-001',
      title: '결제 환불 처리',
      priority: 'MEDIUM',
      description: '통파일 매핑 예시',
      status: 'CONFIRMED',
      created: '2026-12-08T00:00:00.000Z',
      code_refs: ['src/pay/refund.ts'],
      test_refs: [],
    });

    saveUnknown(fugueDir, {
      id: 'UNK-001',
      question: '환불 수수료 | 예외 기준?',
      status: 'open',
      severity: 'high',
      domain: 'PAY',
      blocking_reqs: ['REQ-PAY-001'],
    });

    // CLI `fugue sync` even with 0 git commits must compile matrix.yaml + MATRIX.md
    const syncRun = spawnSync(process.execPath, [FUGUE_CLI, 'sync'], {
      cwd: root,
      encoding: 'utf-8',
    });
    assert.equal(syncRun.status, 0, `fugue sync failed: ${syncRun.stderr}`);

    const matrixMdPath = path.join(fugueDir, 'matrix', 'MATRIX.md');
    assert.ok(fs.existsSync(matrixMdPath), 'MATRIX.md must be generated by fugue sync');

    const mdContent = fs.readFileSync(matrixMdPath, 'utf-8');
    assert.match(mdContent, MATRIX_HASH_HEADER_REGEX);
    assert.ok(mdContent.includes('## 1. Executive Coverage Summary'));
    assert.ok(mdContent.includes('## 2. Domain Summary'));
    assert.ok(mdContent.includes('## 3. Requirement Traceability by Domain'));
    assert.ok(mdContent.includes('## 4. Residual Unknowns Ledger'));
    assert.ok(mdContent.includes('[REQ-SCOP-001](../specs/REQ-SCOP-001.yaml)'));
    assert.ok(mdContent.includes('src/scope/calc.ts#computeEta`<br>`src/scope/view.ts#renderEta'));
    assert.ok(mdContent.includes('\\| 파이프 문자 포함 제목 줄바꿈 테스트'));

    const compiled = compileMatrixMarkdown(fugueDir);
    assert.equal(compiled.stats.active_reqs, 2);
    assert.equal(compiled.stats.done_reqs, 1);
    assert.equal(compiled.stats.l4_clauses, 1);
    assert.equal(compiled.stats.l5_clauses, 2);
    assert.equal(compiled.stats.code_mapped_reqs, 2);
    assert.equal(compiled.stats.symbol_mapped_reqs, 1);
    assert.equal(compiled.stats.symbol_mapped_pct, 50);
    assert.equal(compiled.stats.test_mapped_reqs, 1);
    assert.equal(compiled.stats.unresolved_unknowns, 1);

    // CLI `fugue sync --check-matrix` -> exit 0 (MATRIX_IN_SYNC)
    const checkOk = spawnSync(process.execPath, [FUGUE_CLI, 'sync', '--check-matrix'], {
      cwd: root,
      encoding: 'utf-8',
    });
    assert.equal(checkOk.status, 0);
    assert.match(checkOk.stdout, /MATRIX_IN_SYNC/);

    // Mutate 1 character in MATRIX.md -> `fugue sync --check-matrix` must exit 1 with MATRIX_DRIFT_DETECTED
    const mutated = mdContent.replace('결제 환불 처리', '결제 환불 처러');
    assert.notEqual(mutated, mdContent);
    fs.writeFileSync(matrixMdPath, mutated, 'utf-8');

    const checkDrift = spawnSync(process.execPath, [FUGUE_CLI, 'sync', '--check-matrix'], {
      cwd: root,
      encoding: 'utf-8',
    });
    assert.equal(checkDrift.status, 1);
    assert.match(checkDrift.stdout + checkDrift.stderr, /MATRIX_DRIFT_DETECTED/);

    // Repair via writeCompiledMatrixMarkdown and verify checkMatrixDrift returns inSync: true
    writeCompiledMatrixMarkdown(fugueDir);
    assert.equal(checkMatrixDrift(fugueDir).inSync, true);
  } finally {
    cleanupWorkspace(root);
  }
});

test('V31-TC-4: OKF policy_ref #Section slicing, frontmatter areas policy filtering, audit warnings, and fugue impact CLI/MCP reverse graph', async () => {
  const { root, fugueDir } = makeTempWorkspace('fugue-v31-tc4-');
  try {
    // 1. Create multi-section OKF document at specs/scope/eta.md
    fs.mkdirSync(path.join(root, 'specs', 'scope'), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'specs', 'scope', 'eta.md'),
      [
        '# ETA Concept Overview',
        '',
        'This intro paragraph MUST NOT appear in the sliced section.',
        '',
        '## Specification',
        '',
        '- Business days exclude KRX holidays.',
        '',
        '```python',
        '# Heading-like comment inside code fence must not terminate section!',
        'eta = calc_business_days(start, effort)',
        '```',
        '',
        '### Formula Edge Cases',
        '',
        '- Zero or negative effort must be rejected.',
        '',
        '## Legacy Appendix (Should Be Excluded)',
        '',
        'SECRET_APPENDIX_NOISE_MARKER_DO_NOT_INCLUDE',
      ].join('\n'),
      'utf-8',
    );

    // 2. Create 3 policies in .fugue/policies/: global (no frontmatter), matching area (SCOP), non-matching area (PAY)
    const policiesDir = path.join(fugueDir, 'policies');
    fs.writeFileSync(
      path.join(policiesDir, '01-global.md'),
      '# Global Policy\n- Always preserve human signatures.',
      'utf-8',
    );
    fs.writeFileSync(
      path.join(policiesDir, '02-scope.md'),
      '---\ntitle: Scope Rules\nareas: [SCOP, APPR]\n---\n# Scope Domain Policy\n- Enforce business-day ETA.',
      'utf-8',
    );
    fs.writeFileSync(
      path.join(policiesDir, '03-pay.md'),
      '---\ntitle: Payment Rules\nareas: [PAY]\n---\n# Payment Domain Policy\n- PAY_ONLY_MARKER_SHOULD_BE_FILTERED_OUT',
      'utf-8',
    );

    // Create actual source file so symbol audit passes code check
    fs.mkdirSync(path.join(root, 'web', 'mockup'), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'web', 'mockup', 'v61-views.js'),
      'export function renderScope() { return 1; }\nexport function renderApproval() { return 2; }\n',
      'utf-8',
    );

    saveSpec(fugueDir, {
      id: 'REQ-SCOP-001',
      title: '과업 범위 ETA 시뮬레이션',
      priority: 'HIGH',
      description: 'ETA 계산 화면',
      status: 'CONFIRMED',
      created: '2026-12-08T00:00:00.000Z',
      parent_req: 'SFR-012',
      depth_level: 3,
      policy_ref: 'specs/scope/eta.md#Specification',
      code_refs: ['web/mockup/v61-views.js#renderScope'],
      test_refs: ['REQ-SCOP-001-TC-01'],
      clauses: [
        {
          id: 'L4-01',
          title: 'ETA 자동 계산',
          screen_id: 'SCR-SCOP-01',
          items: [
            {
              id: 'L5-01a',
              rule: '영업일 기준 완료일 표시',
              case_kind: 'positive',
              proof_type: 'screen',
            },
          ],
        },
      ],
      verification_policy: {
        required_case_kinds: ['positive', 'negative'], // 'negative' intentionally missing to verify audit WARN
        required_authority: 'renderer',
        confidence: 'observed',
      },
    });

    saveSpec(fugueDir, {
      id: 'REQ-APPR-001',
      title: '결재 배지 카운트 표시',
      priority: 'MEDIUM',
      description: '결재 화면',
      status: 'DONE',
      created: '2026-12-08T00:00:00.000Z',
      code_refs: ['web/mockup/v61-views.js#renderApproval'],
      test_refs: ['REQ-APPR-001-TC-01'],
    });

    saveTask(fugueDir, {
      id: 'TASK-001',
      title: '범위 ETA 화면 개선',
      status: 'IN_PROGRESS',
      created_at: '2026-12-08T00:00:00.000Z',
      req_ids: ['REQ-SCOP-001'],
      assignees: [],
      escalations: [],
      impl_outline: {
        generated_by: 'test',
        target_code_refs: ['web/mockup/v61-views.js#renderScope'],
        schema_changes: [],
        protected_reqs_impacted: [],
        locked_ui_actions: [{ screen_id: 'SCR-SCOP-01', actions: ['Dry-run 실행'] }],
      },
    });

    saveUnknown(fugueDir, {
      id: 'UNK-001',
      question: '대체공휴일 API 연동 여부 미확정',
      status: 'open',
      severity: 'high',
      domain: 'SCOP',
      blocking_reqs: ['REQ-SCOP-001'],
    });

    // Compile task-scoped harness for TASK-001
    const compiled = compileHarness(fugueDir, { taskId: 'TASK-001' });
    assert.equal(compiled.stats.policies_count, 2, 'Only global + SCOP policy must be included');
    assert.ok(compiled.markdown.includes('Always preserve human signatures.'));
    assert.ok(compiled.markdown.includes('Enforce business-day ETA.'));
    assert.ok(
      !compiled.markdown.includes('PAY_ONLY_MARKER_SHOULD_BE_FILTERED_OUT'),
      'PAY policy must be excluded for SCOP task',
    );

    // Check OKF #Specification section slicing
    assert.ok(
      compiled.markdown.includes('- **Referenced Policy Section (`specs/scope/eta.md#Specification`)**:'),
    );
    assert.ok(compiled.markdown.includes('Business days exclude KRX holidays.'));
    assert.ok(compiled.markdown.includes('Formula Edge Cases'));
    assert.ok(
      !compiled.markdown.includes('This intro paragraph MUST NOT appear'),
      'Intro outside #Specification must not be sliced in',
    );
    assert.ok(
      !compiled.markdown.includes('SECRET_APPENDIX_NOISE_MARKER_DO_NOT_INCLUDE'),
      'Subsequent ## Legacy Appendix section must not be sliced in',
    );

    // Check Structured Clauses & Blocking Unknowns section in harness
    assert.ok(compiled.markdown.includes('- **Structured Clauses (L4 → L5)**:'));
    assert.ok(compiled.markdown.includes('SCR-SCOP-01'));
    assert.ok(
      compiled.markdown.includes('Blocking Residual Unknowns — Do Not Assume Without Evidence'),
    );
    assert.ok(compiled.markdown.includes('UNK-001'));

    // Audit warning check (missing 'negative' case_kind + high unresolved blocking unknown)
    const auditRes = await handleRequest('fugue_audit', { path: root, gate: true });
    assert.ok(!auditRes.isError);
    const auditData = JSON.parse(auditRes.content[0].text);
    assert.equal(auditData.results.pass, 1); // REQ-APPR-001
    assert.equal(auditData.results.warn, 1); // REQ-SCOP-001
    const scopWarn = auditData.details.find((d) => d.id === 'REQ-SCOP-001');
    assert.match(scopWarn.detail, /missing required case_kinds: negative/);
    assert.match(scopWarn.detail, /UNK-001\[high\]/);

    // Reverse Impact checks via MCP `fugue_impact` and CLI `fugue impact --json`
    assert.ok(getToolList().some((t) => t.name === 'fugue_impact'));

    // 1) Symbol precision: v61-views.js#renderScope -> ONLY REQ-SCOP-001 (NOT REQ-APPR-001)
    const symImpactRes = await handleRequest('fugue_impact', {
      path: root,
      target: 'v61-views.js#renderScope',
    });
    assert.ok(!symImpactRes.isError);
    const symImpact = JSON.parse(symImpactRes.content[0].text);
    assert.deepEqual(
      symImpact.reqs.map((r) => r.id),
      ['REQ-SCOP-001'],
    );
    assert.deepEqual(
      symImpact.tasks.map((t) => t.id),
      ['TASK-001'],
    );
    assert.deepEqual(
      symImpact.unknowns.map((u) => u.id),
      ['UNK-001'],
    );

    // 2) Whole file: v61-views.js -> BOTH REQ-APPR-001 and REQ-SCOP-001
    const fileImpactRes = await handleRequest('fugue_impact', {
      path: root,
      target: 'v61-views.js',
    });
    const fileImpact = JSON.parse(fileImpactRes.content[0].text);
    assert.deepEqual(
      fileImpact.reqs.map((r) => r.id),
      ['REQ-APPR-001', 'REQ-SCOP-001'],
    );

    // 3) CLI `fugue impact SCR-SCOP-01 --json`
    const screenCli = spawnSync(
      process.execPath,
      [FUGUE_CLI, 'impact', 'SCR-SCOP-01', '--json'],
      { cwd: root, encoding: 'utf-8' },
    );
    assert.equal(screenCli.status, 0, screenCli.stderr);
    const screenImpact = JSON.parse(screenCli.stdout);
    assert.deepEqual(screenImpact.reqs.map((r) => r.id), ['REQ-SCOP-001']);
    assert.deepEqual(screenImpact.tasks.map((t) => t.id), ['TASK-001']);

    // 4) Policy path prefix `specs/scope/` and parent RFP ID `SFR-012`
    const policyImpactRes = await handleRequest('fugue_impact', {
      path: root,
      target: 'specs/scope/',
    });
    assert.deepEqual(
      JSON.parse(policyImpactRes.content[0].text).reqs.map((r) => r.id),
      ['REQ-SCOP-001'],
    );

    const parentImpactRes = await handleRequest('fugue_impact', {
      path: root,
      target: 'SFR-012',
    });
    const parentImpact = JSON.parse(parentImpactRes.content[0].text);
    assert.deepEqual(parentImpact.reqs.map((r) => r.id), ['REQ-SCOP-001']);
    assert.deepEqual(parentImpact.tasks.map((t) => t.id), ['TASK-001']);
    assert.deepEqual(parentImpact.unknowns.map((u) => u.id), ['UNK-001']);
  } finally {
    cleanupWorkspace(root);
  }
});

test('V31-TC-5: E2E REA bundle importer (fugue snapshot --from-rea --apply --sync-kickoff) and S3 requirement tree importer (fugue plan import-tree --apply)', () => {
  const { root, fugueDir } = makeTempWorkspace('fugue-v31-tc5-');
  try {
    // Prepare KickoffData for CONTRACT_PLUS_LEGACY brownfield project
    saveKickoff(fugueDir, {
      version: 3,
      project_id: 'PRJ-2026-LEGACY',
      project_name: '레거시 결제·포털 역공학 인수 프로젝트',
      intake_mode: 'CONTRACT_PLUS_LEGACY',
      service_track: 'DEV_SUBSCRIPTION',
      sources: {
        legacy_site_url: 'https://legacy.example.com',
      },
      deliverable_profile: {
        standard: 'PMO-LITE',
        required_deliverables: ['D.01', 'D.03'],
      },
      missing_client_assets: [],
    });

    // Write REA obligation + evidence bundle JSON
    const reaBundlePath = path.join(root, 'rea-evidence-bundle.json');
    const rawUnkId = 'unk_' + 'a'.repeat(64);
    const rawEvPos = 'ev_' + 'b'.repeat(64);
    const rawEvNeg = 'ev_' + 'c'.repeat(64);

    fs.writeFileSync(
      reaBundlePath,
      JSON.stringify(
        {
          evidence_bundle: {
            records: [{ evidence_id: rawEvPos, kind: 'har-replay' }],
            unknowns: [
              {
                unknown_id: rawUnkId,
                question: '외부 PG 부분취소 웹훅 재시도 백오프 주기 및 서명 키 확인 필요',
                status: 'open',
                severity: 'critical',
                required_authority: 'live-observation',
                recommended_probes: [
                  {
                    operation: 'observe_web_session',
                    rationale: 'PG 샌드박스 웹훅 헤더 캡처',
                  },
                ],
              },
            ],
          },
          reviewed_obligations: [
            {
              obligation_id: 'obl_refund_01',
              title: '패키지 티켓 회차별 부분환불 정산 계산',
              application_layer: 'backend',
              family: 'payment',
              required_case_kinds: ['positive', 'negative', 'malformed'],
              required_verifier_authority: 'integration',
              residual_unknown_ids: [rawUnkId],
              review_evidence_ids: [rawEvPos, rawEvNeg],
            },
          ],
          manifest: {
            bindings: [
              {
                obligation_id: 'obl_refund_01',
                owner: {
                  module_path: 'src/payments/refund.ts',
                  symbol: 'computeRoundRefund',
                  owner_sha256: 'd'.repeat(64),
                },
                fixtures: [
                  {
                    fixture_id: 'FIX-REFUND-POS-01',
                    case_kind: 'positive',
                    authority: 'integration',
                    evidence_ids: [rawEvPos],
                  },
                  {
                    fixture_id: 'FIX-REFUND-NEG-01',
                    case_kind: 'negative',
                    authority: 'integration',
                    evidence_ids: [rawEvNeg],
                  },
                ],
              },
            ],
          },
        },
        null,
        2,
      ),
      'utf-8',
    );

    // 1. Run CLI: fugue snapshot --from-rea rea-evidence-bundle.json --area PAY --apply --sync-kickoff
    const reaCli = spawnSync(
      process.execPath,
      [
        FUGUE_CLI,
        'snapshot',
        '--from-rea',
        reaBundlePath,
        '--area',
        'PAY',
        '--apply',
        '--sync-kickoff',
      ],
      { cwd: root, encoding: 'utf-8' },
    );
    assert.equal(reaCli.status, 0, `REA import CLI failed: ${reaCli.stderr}`);

    // Verify REQ-PAY-001.yaml
    const specsAfterRea = loadSpecs(fugueDir);
    assert.equal(specsAfterRea.length, 1);
    const payReq = specsAfterRea[0];
    assert.equal(payReq.id, 'REQ-PAY-001');
    assert.deepEqual(payReq.code_refs, ['src/payments/refund.ts#computeRoundRefund']);
    assert.equal(payReq.clauses?.length, 1);
    assert.equal(payReq.clauses?.[0].id, 'L4-01');
    assert.equal(payReq.clauses?.[0].items.length, 3);
    assert.equal(payReq.clauses?.[0].items[0].id, 'L5-01a');
    assert.equal(payReq.clauses?.[0].items[0].case_kind, 'positive');
    assert.equal(payReq.clauses?.[0].items[0].test_ref, 'FIX-REFUND-POS-01');
    assert.equal(payReq.clauses?.[0].items[0].evidence_id, rawEvPos);
    assert.equal(payReq.clauses?.[0].items[1].id, 'L5-01b');
    assert.equal(payReq.clauses?.[0].items[1].test_ref, 'FIX-REFUND-NEG-01');
    assert.equal(payReq.clauses?.[0].items[2].id, 'L5-01c');
    assert.equal(payReq.clauses?.[0].items[2].case_kind, 'malformed');
    assert.equal(payReq.verification_policy?.confidence, 'observed');
    assert.equal(payReq.verification_policy?.required_authority, 'integration');

    // Verify UNK-001.yaml with blocking_reqs -> ['REQ-PAY-001']
    const unknowns = loadUnknowns(fugueDir);
    assert.equal(unknowns.length, 1);
    assert.equal(unknowns[0].id, 'UNK-001');
    assert.equal(unknowns[0].source_unknown_id, rawUnkId);
    assert.deepEqual(unknowns[0].blocking_reqs, ['REQ-PAY-001']);

    // Verify kickoff.yaml missing_client_assets AST-REA-001 sync
    const kickoffAfter = loadKickoff(fugueDir);
    assert.ok(kickoffAfter);
    assert.equal(kickoffAfter.missing_client_assets.length, 1);
    assert.equal(kickoffAfter.missing_client_assets[0].id, 'AST-REA-001');
    assert.match(kickoffAfter.missing_client_assets[0].title, /\[UNK-001\]/);
    assert.deepEqual(kickoffAfter.missing_client_assets[0].blocking_areas, ['PAY']);

    // Verify MATRIX.md exists and is in sync
    const matrixMdPath = path.join(fugueDir, 'matrix', 'MATRIX.md');
    assert.ok(fs.existsSync(matrixMdPath));
    assert.equal(checkMatrixDrift(fugueDir).inSync, true);

    // 2. Write S3 L1~L5 requirement tree YAML (with L1->L2->L3->L4->L5 + X- hidden constraint) and import via `fugue plan import-tree --apply`
    const treePath = path.join(root, 's3-requirements-tree.yaml');
    saveYaml(treePath, {
      area_default: 'PORT',
      nodes: [
        {
          id: 'SFR-101',
          level: 1,
          title: '창업 지원사업 통합 공고 포털',
          children: [
            {
              id: 'F-101-01',
              level: 2,
              title: '맞춤형 지원사업 검색 및 신청 자격 판정',
              children: [
                {
                  id: 'L3-PORT-SEARCH',
                  level: 3,
                  area: 'PORT',
                  title: '다중 조건 공고 필터링 및 마감 임박 배지',
                  priority: 'HIGH',
                  screen_id: 'SCR-PORT-01',
                  code_refs: ['src/portal/search.ts#filterPrograms'],
                  children: [
                    {
                      id: 'L4-01',
                      level: 4,
                      title: '복합 필터 조회 규칙',
                      locked_actions: ['조건 초기화', '관심 공고 저장'],
                      items: [
                        {
                          id: 'L5-01a',
                          level: 5,
                          rule: '지역·업력·분야 필터 조합 시 일치 공고만 반환한다.',
                          case_kind: 'positive',
                          proof_type: 'screen',
                          test_ref: 'REQ-PORT-001-TC-01',
                        },
                        {
                          id: 'L5-01b',
                          level: 5,
                          rule: '허용되지 않은 필터 코드 주입 시 400 오류로 차단한다.',
                          case_kind: 'malformed',
                          proof_type: 'api',
                          test_ref: 'REQ-PORT-001-TC-02',
                        },
                      ],
                    },
                  ],
                },
                {
                  id: 'X-01',
                  area: 'ARCH',
                  priority: 'HIGH',
                  title: '외부 사용자 응답에 내부 서버 경로 노출 금지',
                  rule: '모든 공개 API 에러 응답에서 스택트레이스와 내부 파일 경로를 마스킹한다.',
                  case_kind: 'negative',
                  proof_type: 'e2e',
                  test_ref: 'REQ-ARCH-001-TC-01',
                },
              ],
            },
          ],
        },
      ],
    });

    const treeCli = spawnSync(
      process.execPath,
      [FUGUE_CLI, 'plan', 'import-tree', treePath, '--apply'],
      { cwd: root, encoding: 'utf-8' },
    );
    assert.equal(treeCli.status, 0, `import-tree CLI failed: ${treeCli.stderr}`);

    const allSpecs = loadSpecs(fugueDir);
    assert.equal(allSpecs.length, 3); // REQ-PAY-001 + REQ-PORT-001 + REQ-ARCH-001

    const portReq = allSpecs.find((s) => s.id === 'REQ-PORT-001');
    assert.ok(portReq);
    assert.equal(portReq.parent_req, 'F-101-01');
    assert.equal(portReq.depth_level, 3);
    assert.equal(portReq.clauses?.length, 1);
    assert.equal(portReq.clauses?.[0].screen_id, 'SCR-PORT-01');
    assert.equal(portReq.clauses?.[0].items.length, 2);

    const archHiddenReq = allSpecs.find((s) => s.id === 'REQ-ARCH-001');
    assert.ok(archHiddenReq);
    assert.equal(archHiddenReq.parent_req, 'F-101-01');
    assert.equal(archHiddenReq.clauses?.[0].id, 'X-01');
    assert.equal(archHiddenReq.clauses?.[0].items[0].case_kind, 'negative');

    // MATRIX.md must be updated and pass --check-matrix with 3 active REQs
    const finalDrift = checkMatrixDrift(fugueDir);
    assert.equal(finalDrift.inSync, true);
    assert.equal(finalDrift.compiled.stats.active_reqs, 3);
    assert.equal(finalDrift.compiled.stats.domains_count, 3);
  } finally {
    cleanupWorkspace(root);
  }
});
