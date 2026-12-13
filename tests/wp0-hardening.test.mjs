/**
 * WP-0 Automated Hardening Verification Suite (TC-1 ~ TC-6).
 *
 * Run: node --test tests/wp0-hardening.test.mjs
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
  loadKickoff,
  saveKickoff,
  loadSpecs,
  loadSpecsWithDiagnostics,
  saveSpec,
  loadTask,
  loadTasks,
  loadTasksWithDiagnostics,
  saveTask,
  applyRulePatch,
  loadRulePatches,
  SchemaValidationError,
  validateKickoffData,
  validateTaskDataV3,
  validateRulePatchData,
} from '../dist/core/project.js';
import { saveYaml, loadYaml } from '../dist/utils/yaml.js';
import { compileHarness } from '../dist/core/harness.js';
import { handleRequest, getToolList } from '../dist/mcp/tools.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FUGUE_CLI = path.resolve(__dirname, '../dist/index.js');

function makeTempWorkspace(prefix = 'fugue-wp0-') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const fugueDir = initProject(root);
  return { root, fugueDir };
}

function cleanupWorkspace(root) {
  fs.rmSync(root, { recursive: true, force: true });
}

test('TC-1: Atomic YAML write & v3 schema validators (KickoffData, TaskData v3, RulePatchData) with invalid schema rejection', () => {
  const { root, fugueDir } = makeTempWorkspace('fugue-tc1-');
  try {
    // SUBDIRS includes 'policies'
    assert.ok(SUBDIRS.includes('policies'), 'SUBDIRS must include policies');
    assert.ok(fs.existsSync(path.join(fugueDir, 'policies')), '.fugue/policies directory created');

    // Atomic YAML write leaves zero .tmp-* files
    const sampleYaml = path.join(fugueDir, 'atomic-check.yaml');
    saveYaml(sampleYaml, { hello: 'world', count: 42 });
    assert.deepEqual(loadYaml(sampleYaml), { hello: 'world', count: 42 });
    const leftoverTmps = fs.readdirSync(fugueDir).filter((f) => f.includes('.tmp-'));
    assert.equal(leftoverTmps.length, 0, 'No temporary files left after atomic saveYaml');

    // Valid KickoffData v3
    const validKickoff = {
      version: 3,
      project_id: 'PRJ-2026-KUMHO',
      project_name: '금호아트홀 차세대 통합 플랫폼',
      intake_mode: 'CONTRACT_PLUS_LEGACY',
      service_track: 'INTERNAL_SI',
      sources: {
        contract_doc: 'docs/kumho-contract.pdf',
        legacy_site_url: 'https://www.kumhoarthall.com',
      },
      deliverable_profile: {
        standard: 'PMO-66-LITE',
        required_deliverables: ['D.01', 'D.02', 'D.03', 'D.08'],
      },
      wbs_milestones: [
        {
          id: 'MS-1',
          month_code: 'M1',
          title: '착수 및 현행 역분석',
          progress_pct: 100,
          linked_task_ids: ['TASK-001'],
        },
      ],
      missing_client_assets: [
        {
          id: 'ASSET-001',
          title: '토스페이먼츠 상점 테스트 키',
          owner: '발주처 재무팀',
          blocking_areas: ['PAY'],
          status: 'REQUESTED',
          requested_at: '2026-12-07T16:30:00+09:00',
        },
      ],
    };
    assert.equal(validateKickoffData(validKickoff).ok, true);
    saveKickoff(fugueDir, validKickoff);
    assert.equal(loadKickoff(fugueDir)?.project_id, 'PRJ-2026-KUMHO');

    // Invalid KickoffData must be rejected
    const invalidKickoff = { ...validKickoff, intake_mode: 'UNKNOWN_MODE' };
    const kickoffCheck = validateKickoffData(invalidKickoff);
    assert.equal(kickoffCheck.ok, false);
    assert.throws(() => saveKickoff(fugueDir, invalidKickoff), SchemaValidationError);

    // Valid TaskData v3
    const validTask = {
      id: 'TASK-001',
      title: '예매 취소 수수료 분기 및 정산 엑셀 다운로드',
      origin_zone: 'SANDBOX_PROMOTED',
      requester: '박희정 CSO',
      assignees: ['김시성 CTO'],
      status: 'CROSS_APPROVED',
      created_at: '2026-12-07T19:00:00+09:00',
      req_ids: ['REQ-PAY-004'],
      escalations: [],
      depends_on_tasks: [],
      tech_feasibility: {
        evaluated_at: '2026-12-07T19:00:00+09:00',
        selected_option: 'OPT-B',
        options_summary: [
          { id: 'OPT-A', label: '기존 테이블 컬럼 추가', risk: 'HIGH' },
          { id: 'OPT-B', label: '환불 원장 분리 테이블 신설', risk: 'LOW' },
        ],
      },
      impl_outline: {
        generated_by: 'fugue-enrich',
        target_code_refs: ['src/payments/refund-policy.ts'],
        schema_changes: ['refund_ledgers 테이블 신설'],
        protected_reqs_impacted: ['REQ-PAY-001'],
        locked_ui_actions: [
          { screen_id: 'SCR-SETTLE-01', actions: ['정산 엑셀 다운로드'] },
        ],
      },
      human_signatures: {
        pm_intent_sign: {
          signed_by: '박희정 CSO',
          auth_channel: 'pms-web-session',
          signed_at: '2026-12-07T19:10:00+09:00',
          verified_checklist: ['비즈니스 예외 완결', '버튼 동작 일치'],
        },
        tech_outline_sign: {
          signed_by: '김시성 CTO',
          auth_channel: 'pms-web-session',
          signed_at: '2026-12-07T19:18:00+09:00',
          verified_checklist: ['마이그레이션 안전성', 'PROTECTED 회귀 없음'],
          comment: 'OPT-B 승인',
        },
      },
      matori_handoff: {
        target_hub: 'matori-hub-kumho',
        dispatched_at: '2026-12-07T19:20:00+09:00',
        harness_hash: 'a'.repeat(64),
      },
      verification_report: {
        strict_verify_pass: true,
        unmapped_code_changes: [],
        mutated_ui_actions: [],
        security_hub_verdict: 'PASS',
        staging_url: 'https://staging.example.com',
        prod_url: null,
      },
    };
    assert.equal(validateTaskDataV3(validTask).ok, true);
    saveTask(fugueDir, validTask);
    assert.equal(loadTask(fugueDir, 'TASK-001')?.status, 'CROSS_APPROVED');

    // Invalid TaskData v3 (forged auth_channel / invalid status) rejected
    const invalidTask = {
      ...validTask,
      human_signatures: {
        pm_intent_sign: {
          signed_by: 'AI Bot',
          auth_channel: 'forged-mcp-bot',
          signed_at: '2026-12-07T19:10:00+09:00',
          verified_checklist: [],
        },
      },
    };
    assert.equal(validateTaskDataV3(invalidTask).ok, false);
    assert.throws(() => saveTask(fugueDir, invalidTask), SchemaValidationError);

    // RulePatchData schema validation
    const invalidRulePatch = {
      id: 'RULE-PATCH-001',
      created_at: '2026-12-07T20:00:00+09:00',
      triggered_by_task: 'TASK-001',
      triggered_by_req: 'REQ-PAY-004',
      symptom: { expected_intent: '동그라미', actual_output: '네모' },
      root_cause_stage: 'INVALID_STAGE',
      applied_patches: [],
      verified_by: '배호연 대표',
    };
    assert.equal(validateRulePatchData(invalidRulePatch).ok, false);
  } finally {
    cleanupWorkspace(root);
  }
});

test('TC-2: Fault isolation when 1 broken REQ-BROKEN-999.yaml is injected (loadSpecs succeeds + corrupted_specs isolates 1 file)', async () => {
  const { root, fugueDir } = makeTempWorkspace('fugue-tc2-');
  try {
    saveSpec(fugueDir, {
      id: 'REQ-PAY-001',
      title: '카드 결제 승인',
      priority: 'HIGH',
      description: '카드 결제 승인 처리',
      status: 'CONFIRMED',
      created: '2026-12-07T00:00:00.000Z',
    });
    saveSpec(fugueDir, {
      id: 'REQ-PAY-002',
      title: '결제 취소 환불',
      priority: 'MEDIUM',
      description: '결제 취소 처리',
      status: 'DONE',
      created: '2026-12-07T00:00:00.000Z',
    });

    // Inject broken YAML file directly on disk
    const brokenPath = path.join(fugueDir, 'specs', 'REQ-BROKEN-999.yaml');
    fs.writeFileSync(brokenPath, 'id: REQ-BROKEN-999\ntitle: [unclosed_bracket: : {{{\n  bad: indent: :', 'utf-8');

    // loadSpecs must not crash and must return the 2 valid specs
    const specs = loadSpecs(fugueDir);
    assert.equal(specs.length, 2);
    assert.deepEqual(specs.map((s) => s.id), ['REQ-PAY-001', 'REQ-PAY-002']);

    // loadSpecsWithDiagnostics must isolate exactly 1 corrupted file
    const diag = loadSpecsWithDiagnostics(fugueDir);
    assert.equal(diag.specs.length, 2);
    assert.equal(diag.corrupted_specs.length, 1);
    assert.equal(diag.corrupted_specs[0].file, 'REQ-BROKEN-999.yaml');

    // MCP fugue_status and fugue_audit must also survive and report corrupted_specs warning
    const statusRes = await handleRequest('fugue_status', { path: root });
    assert.ok(!statusRes.isError);
    const statusPayload = JSON.parse(statusRes.content[0].text);
    assert.equal(statusPayload.reqs.total, 2);
    assert.equal(statusPayload.corrupted_specs.length, 1);
    assert.equal(statusPayload.corrupted_specs[0].file, 'REQ-BROKEN-999.yaml');

    const auditRes = await handleRequest('fugue_audit', { path: root });
    assert.ok(!auditRes.isError);
    const auditPayload = JSON.parse(auditRes.content[0].text);
    assert.equal(auditPayload.corrupted_specs.length, 1);

    // Broken TASK YAML isolation check
    fs.writeFileSync(path.join(fugueDir, 'tasks', 'TASK-999.yaml'), '::: broken yaml [[[', 'utf-8');
    const taskDiag = loadTasksWithDiagnostics(fugueDir);
    assert.equal(taskDiag.tasks.length, 0);
    assert.equal(taskDiag.corrupted_tasks.length, 1);
    assert.equal(loadTasks(fugueDir).length, 0);
  } finally {
    cleanupWorkspace(root);
  }
});

test('TC-3: Zero metadata/ref/history loss when re-saving CONFIRMED REQ via saveSpec and MCP fugue_save_reqs', async () => {
  const { root, fugueDir } = makeTempWorkspace('fugue-tc3-');
  try {
    const originalCreated = '2026-12-01T09:00:00.000Z';
    const originalConfirmed = '2026-12-01T10:00:00.000Z';

    saveSpec(fugueDir, {
      id: 'REQ-CORE-001',
      title: '원장 정합성 보장',
      priority: 'HIGH',
      description: '초기 명세 설명',
      status: 'CONFIRMED',
      created: originalCreated,
      confirmed_at: originalConfirmed,
      code_refs: ['src/ledger.ts#postEntry'],
      test_refs: ['tests/ledger.test.mjs'],
      detail_level: 3,
      ai_context: {
        summary: '복식부기 원장 기록 규칙',
        key_rules: ['차변과 대변 합계 일치 필수'],
        common_mistakes: ['단일 행 삭제 금지'],
      },
      policy_ref: 'policies/ledger.md',
      task_id: 'TASK-007',
      methodology_ref: 'PMO-AN-2010',
      source: { file: 'docs/rfp.md', section: '§4.1' },
      revision: 1,
      history: [
        {
          rev: 1,
          at: originalConfirmed,
          by: '배중호 PL',
          field: 'status',
          from: 'DRAFT',
          to: 'CONFIRMED',
          reason: '착수 확정',
        },
      ],
    });

    // 1) Re-save via saveSpec with description change only and empty code_refs/test_refs
    saveSpec(
      fugueDir,
      {
        id: 'REQ-CORE-001',
        title: '원장 정합성 보장',
        priority: 'HIGH',
        description: '1차 설명 보완 (참조 누락 호출)',
        status: 'CONFIRMED',
        created: '2026-12-07T99:99:99.000Z',
        code_refs: [],
        test_refs: [],
      },
      'editor-1',
      '설명 문구 다듬기',
    );

    let afterFirst = loadSpecs(fugueDir).find((s) => s.id === 'REQ-CORE-001');
    assert.ok(afterFirst);
    assert.equal(afterFirst.status, 'CONFIRMED');
    assert.equal(afterFirst.created, originalCreated);
    assert.equal(afterFirst.confirmed_at, originalConfirmed);
    assert.deepEqual(afterFirst.code_refs, ['src/ledger.ts#postEntry']);
    assert.deepEqual(afterFirst.test_refs, ['tests/ledger.test.mjs']);
    assert.equal(afterFirst.ai_context?.summary, '복식부기 원장 기록 규칙');
    assert.equal(afterFirst.policy_ref, 'policies/ledger.md');
    assert.equal(afterFirst.task_id, 'TASK-007');
    assert.equal(afterFirst.methodology_ref, 'PMO-AN-2010');
    assert.equal(afterFirst.revision, 2);
    assert.equal(afterFirst.history?.length, 2);

    // 2) Re-save via MCP fugue_save_reqs (which historically wiped status to DRAFT & cleared refs)
    const mcpSaveRes = await handleRequest('fugue_save_reqs', {
      path: root,
      reqs: [
        {
          id: 'REQ-CORE-001',
          title: '원장 정합성 보장',
          priority: 'HIGH',
          description: '2차 MCP 설명 업데이트',
        },
      ],
    });
    assert.ok(!mcpSaveRes.isError);

    const afterMcp = loadSpecs(fugueDir).find((s) => s.id === 'REQ-CORE-001');
    assert.ok(afterMcp);
    assert.equal(afterMcp.status, 'CONFIRMED', 'CONFIRMED status must not be demoted to DRAFT');
    assert.equal(afterMcp.created, originalCreated);
    assert.equal(afterMcp.confirmed_at, originalConfirmed);
    assert.deepEqual(afterMcp.code_refs, ['src/ledger.ts#postEntry']);
    assert.deepEqual(afterMcp.test_refs, ['tests/ledger.test.mjs']);
    assert.deepEqual(afterMcp.ai_context?.common_mistakes, ['단일 행 삭제 금지']);
    assert.equal(afterMcp.policy_ref, 'policies/ledger.md');
    assert.equal(afterMcp.revision, 3);
    assert.equal(afterMcp.history?.length, 3);
    assert.equal(afterMcp.history?.[2].field, 'description');
  } finally {
    cleanupWorkspace(root);
  }
});

test('TC-4: Symbol-level code_refs (file.ts#myFunction) PASSes fugue_audit when symbol exists and detects STALE when symbol is missing', async () => {
  const { root, fugueDir } = makeTempWorkspace('fugue-tc4-');
  try {
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'src', 'file.ts'),
      `export function myFunction(x: number): number {\n  return x * 2;\n}\n`,
      'utf-8',
    );

    saveSpec(fugueDir, {
      id: 'REQ-SYM-001',
      title: '정상 심볼 매핑 요구사항',
      priority: 'HIGH',
      description: 'myFunction 심볼에 매핑됨',
      status: 'DONE',
      created: '2026-12-07T00:00:00.000Z',
      code_refs: ['src/file.ts#myFunction'],
      test_refs: ['REQ-SYM-001-TC-01'],
    });

    // Valid symbol -> PASS
    const passAudit = await handleRequest('fugue_audit', { path: root, gate: true });
    assert.ok(!passAudit.isError);
    const passData = JSON.parse(passAudit.content[0].text);
    assert.equal(passData.results.pass, 1);
    assert.equal(passData.results.stale, 0);
    assert.equal(passData.gate, 'PASS');

    // CLI fugue audit --quick also PASSes
    const cliPass = spawnSync(process.execPath, [FUGUE_CLI, 'audit', '--quick'], {
      cwd: root,
      encoding: 'utf-8',
    });
    assert.equal(cliPass.status, 0);
    assert.match(cliPass.stdout, /PASS 1 \| WARN 0 \| TODO 0 \| STALE 0/);

    // Non-existent symbol in existing file -> STALE detected!
    saveSpec(fugueDir, {
      id: 'REQ-SYM-002',
      title: '누락 심볼 매핑 요구사항',
      priority: 'HIGH',
      description: '존재하지 않는 심볼 참조',
      status: 'DONE',
      created: '2026-12-07T00:00:00.000Z',
      code_refs: ['src/file.ts#ghostFunction'],
      test_refs: ['REQ-SYM-002-TC-01'],
    });

    const staleAudit = await handleRequest('fugue_audit', { path: root, gate: true });
    assert.ok(!staleAudit.isError);
    const staleData = JSON.parse(staleAudit.content[0].text);
    assert.equal(staleData.results.pass, 1);
    assert.equal(staleData.results.stale, 1);
    assert.equal(staleData.gate, 'FAIL');
    const sym002Detail = staleData.details.find((d) => d.id === 'REQ-SYM-002');
    assert.ok(sym002Detail);
    assert.match(sym002Detail.detail, /code symbol missing: src\/file\.ts#ghostFunction/);
  } finally {
    cleanupWorkspace(root);
  }
});

test('TC-5: MCP Human-Signature Write-Lock returns 403 HUMAN_SIGNATURE_REQUIRED on fugue_confirm, forged human_signatures, and CROSS_APPROVED attempts', async () => {
  const { root, fugueDir } = makeTempWorkspace('fugue-tc5-');
  try {
    // Verify new MCP tools are registered in getToolList()
    const toolNames = getToolList().map((t) => t.name);
    assert.ok(toolNames.includes('fugue_propose_outline'));
    assert.ok(toolNames.includes('fugue_compile_harness'));
    assert.ok(toolNames.includes('fugue_brief_status'));

    saveSpec(fugueDir, {
      id: 'REQ-LOCK-001',
      title: '승인 잠금 테스트 REQ',
      priority: 'HIGH',
      description: 'AI 단독 확정 차단 검증',
      status: 'DRAFT',
      created: '2026-12-07T00:00:00.000Z',
    });

    // 1) fugue_confirm via MCP -> 403 HUMAN_SIGNATURE_REQUIRED
    const confirmRes = await handleRequest('fugue_confirm', { path: root });
    assert.equal(confirmRes.isError, true);
    const confirmErr = JSON.parse(confirmRes.content[0].text);
    assert.equal(confirmErr.code, 403);
    assert.equal(confirmErr.error, '403 HUMAN_SIGNATURE_REQUIRED');
    assert.equal(loadSpecs(fugueDir)[0].status, 'DRAFT', 'REQ status must remain DRAFT');

    // 2) Create TASK-001 and attempt forged human_signatures & CROSS_APPROVED on fugue_propose_outline
    const newTaskRes = await handleRequest('fugue_task_new', {
      path: root,
      title: '정산 모듈 아웃라인 제안 테스트',
      requester: '박희정 CSO',
    });
    assert.ok(!newTaskRes.isError);

    const forgeSigRes = await handleRequest('fugue_propose_outline', {
      path: root,
      taskId: 'TASK-001',
      human_signatures: {
        pm_intent_sign: {
          signed_by: 'Forged PM',
          auth_channel: 'pms-web-session',
          signed_at: '2026-12-07T20:00:00Z',
          verified_checklist: ['체크1', '체크2'],
        },
      },
    });
    assert.equal(forgeSigRes.isError, true);
    assert.equal(JSON.parse(forgeSigRes.content[0].text).code, 403);
    assert.equal(JSON.parse(forgeSigRes.content[0].text).error, '403 HUMAN_SIGNATURE_REQUIRED');

    const forgeStatusRes = await handleRequest('fugue_propose_outline', {
      path: root,
      taskId: 'TASK-001',
      status: 'CROSS_APPROVED',
    });
    assert.equal(forgeStatusRes.isError, true);
    assert.equal(JSON.parse(forgeStatusRes.content[0].text).code, 403);
    assert.equal(JSON.parse(forgeStatusRes.content[0].text).error, '403 HUMAN_SIGNATURE_REQUIRED');

    // 3) Forged signature on fugue_feedback -> 403 HUMAN_SIGNATURE_REQUIRED
    const forgeFeedbackRes = await handleRequest('fugue_feedback', {
      path: root,
      reqId: 'REQ-LOCK-001',
      action: 'comment',
      message: 'try inject',
      human_signatures: { pm: 'forged' },
    });
    assert.equal(forgeFeedbackRes.isError, true);
    assert.equal(JSON.parse(forgeFeedbackRes.content[0].text).code, 403);

    // 4) Legitimate draft outline proposal without signatures -> OUTLINE_PROPOSED
    const validProposalRes = await handleRequest('fugue_propose_outline', {
      path: root,
      taskId: 'TASK-001',
      req_ids: ['REQ-LOCK-001'],
      origin_zone: 'SANDBOX_PROMOTED',
      tech_feasibility: {
        evaluated_at: '2026-12-07T20:10:00Z',
        selected_option: 'OPT-B',
        options_summary: [{ id: 'OPT-B', label: '안전 분리안', risk: 'LOW' }],
      },
      impl_outline: {
        generated_by: 'mcp-host',
        target_code_refs: ['src/settlement.ts'],
        schema_changes: [],
        protected_reqs_impacted: [],
        locked_ui_actions: [],
      },
    });
    assert.ok(!validProposalRes.isError);
    const proposalPayload = JSON.parse(validProposalRes.content[0].text);
    assert.equal(proposalPayload.status, 'OUTLINE_PROPOSED');
    assert.equal(loadTask(fugueDir, 'TASK-001')?.human_signatures, undefined);

    // 5) fugue_brief_status reports pending cross-approval task accurately
    const briefRes = await handleRequest('fugue_brief_status', { path: root });
    assert.ok(!briefRes.isError);
    const brief = JSON.parse(briefRes.content[0].text);
    assert.equal(brief.pending_cross_approval_tasks.length, 1);
    assert.equal(brief.pending_cross_approval_tasks[0].id, 'TASK-001');
  } finally {
    cleanupWorkspace(root);
  }
});

test('TC-6: applyRulePatch + CLI compile-harness --task TASK-001 generates deterministic AGENTS.md, passes --check, and detects 1-char manual drift', () => {
  const { root, fugueDir } = makeTempWorkspace('fugue-tc6-');
  try {
    saveSpec(fugueDir, {
      id: 'REQ-SETTLE-002',
      title: '정산 엑셀 다운로드 취소 상계 표기',
      priority: 'HIGH',
      description: '정산 내역 엑셀 추출 기능',
      status: 'CONFIRMED',
      created: '2026-12-07T00:00:00.000Z',
      ai_context: {
        summary: '정산 원장 엑셀 추출 규칙',
        key_rules: ['회계 대사용 원거래 번호 포함'],
        common_mistakes: [],
      },
    });

    saveTask(fugueDir, {
      id: 'TASK-001',
      title: '금호 정산 엑셀 추출 구현',
      requester: '박희정 CSO',
      assignees: ['김시성 CTO'],
      status: 'CROSS_APPROVED',
      created_at: '2026-12-07T19:00:00.000Z',
      req_ids: ['REQ-SETTLE-002'],
      escalations: [],
      impl_outline: {
        generated_by: 'fugue-enrich',
        target_code_refs: ['src/admin/settlement-export.ts'],
        schema_changes: [],
        protected_reqs_impacted: [],
        locked_ui_actions: [
          { screen_id: 'SCR-SETTLE-01', actions: ['기간별 정산 엑셀 다운로드'] },
        ],
      },
    });

    // Apply 동그라미->네모 Rule Self-Evolution Patch
    const patchResult = applyRulePatch(fugueDir, {
      triggered_by_task: 'TASK-001',
      triggered_by_req: 'REQ-SETTLE-002',
      symptom: {
        expected_intent: '취소 건은 음수(-) 상계 행으로 별도 표기되어야 함',
        actual_output: '취소 건이 합계에서 단순 누락되어 재무 대사 불가',
      },
      root_cause_stage: 'HARNESS_RULE_GAP',
      applied_patches: [
        {
          target_type: 'POLICY_MD',
          target_path: '.fugue/policies/settlement-domain.md',
          added_rule: '모든 정산 엑셀 추출은 취소·환불 건을 원거래와 상계 음수(-) 행으로 모두 출력한다.',
        },
        {
          target_type: 'REQ_AI_CONTEXT',
          target_path: '.fugue/specs/REQ-SETTLE-002.yaml',
          added_common_mistake: "환불 건을 WHERE status != 'CANCELLED'로 누락시키는 실수 절대 금지",
        },
      ],
      verified_by: '배호연 대표',
    });

    assert.equal(patchResult.patch.id, 'RULE-PATCH-001');
    assert.equal(loadRulePatches(fugueDir).length, 1);

    // Run CLI: node dist/index.js compile-harness --task TASK-001
    const compileRun = spawnSync(
      process.execPath,
      [FUGUE_CLI, 'compile-harness', '--task', 'TASK-001'],
      { cwd: root, encoding: 'utf-8' },
    );
    assert.equal(compileRun.status, 0, `compile-harness failed: ${compileRun.stderr}`);

    const agentsMdPath = path.join(root, 'AGENTS.md');
    assert.ok(fs.existsSync(agentsMdPath), 'AGENTS.md must be created');
    const agentsContent = fs.readFileSync(agentsMdPath, 'utf-8');

    // Check deterministic sha256 header & patched rules presence
    assert.match(agentsContent, /^<!-- fugue-harness-sha256: [0-9a-f]{64} -->\n/);
    assert.ok(
      agentsContent.includes('모든 정산 엑셀 추출은 취소·환불 건을 원거래와 상계 음수(-) 행으로 모두 출력한다.'),
      'AGENTS.md must include patched policy rule',
    );
    assert.ok(
      agentsContent.includes("환불 건을 WHERE status != 'CANCELLED'로 누락시키는 실수 절대 금지"),
      'AGENTS.md must include patched REQ common_mistakes entry',
    );
    assert.ok(agentsContent.includes('RULE-PATCH-001'), 'AGENTS.md must include RULE-PATCH-001 ledger section');

    // Run CLI --check -> must exit 0 (HARNESS_IN_SYNC)
    const checkPass = spawnSync(
      process.execPath,
      [FUGUE_CLI, 'compile-harness', '--task', 'TASK-001', '--check'],
      { cwd: root, encoding: 'utf-8' },
    );
    assert.equal(checkPass.status, 0);
    assert.match(checkPass.stdout, /HARNESS_IN_SYNC/);

    // Mutate 1 single character in AGENTS.md manually -> --check must detect drift (exit non-zero)
    const mutated = agentsContent.replace('금호 정산 엑셀 추출 구현', '금호 정산 엑셀 추출 구헌');
    assert.notEqual(mutated, agentsContent);
    fs.writeFileSync(agentsMdPath, mutated, 'utf-8');

    const checkDrift = spawnSync(
      process.execPath,
      [FUGUE_CLI, 'compile-harness', '--task', 'TASK-001', '--check'],
      { cwd: root, encoding: 'utf-8' },
    );
    assert.notEqual(checkDrift.status, 0, '--check must exit non-zero on 1-char manual mutation');
    assert.match(checkDrift.stdout + checkDrift.stderr, /HARNESS_DRIFT_DETECTED/);
  } finally {
    cleanupWorkspace(root);
  }
});

test('TC-7: Bidirectional spec_refs <-> req_ids normalization & optional legacy task fields (WP-1 PMS workspace compatibility)', () => {
  const { root, fugueDir } = makeTempWorkspace('fugue-tc7-');
  try {
    // Write WP-1 style REQ YAML (omitting description & created, using ai_context)
    saveYaml(path.join(fugueDir, 'specs', 'REQ-KUMH-001.yaml'), {
      id: 'REQ-KUMH-001',
      title: '시즌 패키지 회차별 정산 원장 분리 및 부분환불 10원 절사',
      priority: 'HIGH',
      status: 'CONFIRMED',
      protected: true,
      confirmed_at: '2026-12-05T15:00:00.000Z',
      ai_context: {
        summary: '시즌 패키지 정산 배분 및 부분환불 계산 규칙',
        key_rules: ['마지막 회차 자투리 단수 귀속'],
        common_mistakes: ['Math.round 반올림 사용 금지'],
      },
      code_refs: ['src/server/settlement/refundCalculator.ts'],
      test_refs: ['REQ-KUMH-001-TC-01'],
      revision: 1,
      history: [],
    });

    // Write WP-1 style TASK-014.yaml using spec_refs ONLY (omitting req_ids, assignees, created_at, escalations, and setting matori_handoff: null)
    const rawV3Task = {
      id: 'TASK-014',
      pms_req_id: 'SR-2026-1201',
      title: '금호아트홀 2027 상반기 시즌 패키지 좌석등급별 자동 할인·회차 배분 정산 구현',
      status: 'CROSS_APPROVED',
      origin_zone: 'DIRECT_INTAKE',
      depends_on_tasks: [],
      spec_refs: ['REQ-KUMH-001'],
      impl_outline: {
        generated_by: 'fugue-outline-synthesizer-v3',
        summary: '회차별 정산 스냅샷 테이블 분리',
        target_code_refs: ['src/server/settlement/refundCalculator.ts'],
        schema_changes: ['package_round_allocations 테이블 신설'],
        protected_reqs_impacted: [],
        locked_ui_actions: [
          {
            screen_id: 'SCR-PKG-01',
            screen_name: '시즌 패키지 선택 화면',
            actions: ['20% 자동 할인 계산'],
          },
        ],
      },
      human_signatures: {
        pm_intent_sign: null,
        tech_outline_sign: null,
        final_prod_sign: null,
      },
      matori_handoff: null,
    };

    const validation = validateTaskDataV3(rawV3Task);
    assert.equal(validation.ok, true, `Expected valid v3 task, got: ${validation.errors.join('; ')}`);

    saveYaml(path.join(fugueDir, 'tasks', 'TASK-014.yaml'), rawV3Task);

    // 1) loadTasks & loadTask normalize req_ids, spec_refs, assignees, escalations, created_at
    const loadedList = loadTasks(fugueDir);
    assert.equal(loadedList.length, 1);
    const loadedTask = loadTask(fugueDir, 'TASK-014');
    assert.ok(loadedTask);
    assert.deepEqual(loadedTask.req_ids, ['REQ-KUMH-001']);
    assert.deepEqual(loadedTask.spec_refs, ['REQ-KUMH-001']);
    assert.deepEqual(loadedTask.assignees, []);
    assert.deepEqual(loadedTask.escalations, []);
    assert.equal(loadedTask.created_at, '');

    // 2) Programmatic compileHarness({ taskId: 'TASK-014' }) succeeds with 0 errors
    const compiled = compileHarness(fugueDir, { taskId: 'TASK-014' });
    assert.equal(compiled.stats.task_id, 'TASK-014');
    assert.equal(compiled.stats.reqs_count, 1);
    assert.ok(compiled.markdown.includes('REQ-KUMH-001'));
    assert.ok(compiled.markdown.includes('SR-2026-1201'));

    // 3) CLI `fugue task list` succeeds with 0 errors
    const taskListRun = spawnSync(process.execPath, [FUGUE_CLI, 'task', 'list'], {
      cwd: root,
      encoding: 'utf-8',
    });
    assert.equal(taskListRun.status, 0, `task list failed: ${taskListRun.stderr}`);
    assert.match(taskListRun.stdout, /TASK-014/);

    // 4) CLI `fugue compile-harness --task TASK-014 --stdout` succeeds with 0 errors
    const harnessStdoutRun = spawnSync(
      process.execPath,
      [FUGUE_CLI, 'compile-harness', '--task', 'TASK-014', '--stdout'],
      { cwd: root, encoding: 'utf-8' },
    );
    assert.equal(harnessStdoutRun.status, 0, `compile-harness failed: ${harnessStdoutRun.stderr}`);
    assert.match(harnessStdoutRun.stdout, /^<!-- fugue-harness-sha256: [0-9a-f]{64} -->/);
    assert.ok(harnessStdoutRun.stdout.includes('REQ-KUMH-001'));
  } finally {
    cleanupWorkspace(root);
  }
});
