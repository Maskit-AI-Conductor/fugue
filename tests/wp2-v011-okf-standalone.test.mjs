/**
 * WP-2 / Fugue v0.11.0 Standalone 4-Pillar OKF Closed-Loop & Dual-Layer Verification Suite.
 *
 * Covers all 14 CONFIRMED REQs:
 *  - REQ-AGNT-016: Zero client-specific core purity & neutral error wording
 *  - REQ-CORE-008 & REQ-TRAC-019: 4-pillar OKF schema, graph index/show, MCP fugue_graph_query, cache rebuild
 *  - REQ-TRAC-020: 4-pillar fugue impact (REQ/PG/SCR/TC/POL/table/invariants/locked_ui_actions/governance)
 *  - REQ-AGNT-014 & REQ-AGNT-015: Standalone + Pluggable Ed25519/HMAC gates, 403 DUPLICATE_SIGNER, 403 HUMAN_SIGNATURE_REQUIRED, 409 PREREQUISITE_GATE_MISSING
 *  - REQ-TRAC-021: Surgical Layer-2 fugue upsert (100% Layer-1 byte preservation), --evidence-only, 422 EMPTY_CODE_REFS_REJECTED, 409 STALE_EVIDENCE
 *  - REQ-VRFY-004 & REQ-VRFY-005: Opt-in strict verify/audit (fake DONE, polluted code_refs, boilerplate TC, edge-case + E2E, stale evidence)
 *  - REQ-DLVR-009: Pluggable fugue export rtm (standard-okf-4pillar + custom YAML template + pollution block)
 *  - REQ-DCMP-005, REQ-DCMP-006, REQ-PDET-013, REQ-PDET-014: Lossless decompose, labeled links, Dual-Layer compiler, R1~R5 readability linter
 *  - Opt-in Legacy Backward Compatibility (okf section absent -> v0.10.0 behavior)
 *
 * Run: node --test tests/wp2-v011-okf-standalone.test.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  initProject,
  loadConfig,
  saveConfig,
  saveSpec,
  validateOkfProgramEntity,
} from '../dist/core/project.js';
import {
  indexOkfGraph,
  queryOkfGraph,
  stripDetailsBlocks,
} from '../dist/core/okf-graph.js';
import {
  signAttestationHmac,
  signAttestationEd25519,
  verifyGateAttestations,
  loadSignatureLedger,
  AttestationError,
} from '../dist/core/attestation.js';
import { executeOkfUpsert, UpsertError } from '../dist/core/okf-upsert.js';
import { runOkfStrictVerify } from '../dist/core/okf-verify.js';
import { runReadabilityLint, lintMarkdownReadability } from '../dist/core/readability-linter.js';
import { exportRtm, RtmExportError } from '../dist/core/rtm-export.js';
import { compileMatrixMarkdown, formatLabeledEntityLink } from '../dist/core/matrix.js';
import { DECOMPOSE_SYSTEM_PROMPT, buildDecomposeSystemPrompt } from '../dist/prompts/decompose.js';
import { postProcessReqs } from '../dist/core/postprocess.js';
import { handleRequest } from '../dist/mcp/tools.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const FUGUE_CLI = path.resolve(__dirname, '../dist/index.js');

function sha256(str) {
  return crypto.createHash('sha256').update(str, 'utf8').digest('hex');
}

function makeTempWorkspace(prefix = 'fugue-v011-', opts = { okfEnabled: true, gitInit: false }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const fugueDir = initProject(root);
  const config = loadConfig(fugueDir);
  if (opts.okfEnabled) {
    config.okf = {
      enabled: true,
      specs_dir: 'specs',
      cache_path: '.fugue/graph-cache.json',
    };
  }
  saveConfig(fugueDir, config);

  if (opts.gitInit) {
    execSync('git init -q && git config user.email "test@example.com" && git config user.name "Test"', {
      cwd: root,
    });
  }

  return { root, fugueDir, config };
}

function cleanupWorkspace(root) {
  fs.rmSync(root, { recursive: true, force: true });
}

function writeText(absPath, content) {
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, content, 'utf-8');
}

function seedFourPillarOkfWorkspace(root) {
  // Real source and test files
  writeText(
    path.join(root, 'src/orders/approve.ts'),
    'export function approveOrder(orderId: string) { return { orderId, ok: true }; }\n',
  );
  writeText(
    path.join(root, 'tests/orders.test.mjs'),
    `
export function testApproveOrderUnauthorized403() { return 403; }
export function testApproveOrderHappyPathE2E() { return 200; }
`,
  );

  // Pillar 1: Requirements
  writeText(
    path.join(root, 'specs/requirements/req-order.md'),
    `---
pillar: REQ
---
# 주문 승인 요구사항

## Chapter 1. 주문 승인 여정

> **이 장의 업무 흐름**: 영업 담당자가 등록한 주문을 승인자가 검토하고 최종 확정하는 핵심 업무 흐름을 다룹니다. 모든 승인 요청은 권한 검증과 감사 기록을 거쳐 안전하게 처리됩니다.

### REQ-ORD-001
**주문 단건 승인 처리**

- **무슨 기능인가**: 승인 권한을 가진 담당자가 대기 상태의 주문을 단건 승인해 확정 상태로 전환합니다. 미인가 호출은 403으로 차단되며 모든 승인 결과는 원장에 기록됩니다.
- **연결 문서**: 프로그램 [PG-ORD-001: 주문 승인 API](../programs/pg-order.md#pg-ord-001) · 화면 [SCR-ORD-001: 주문 승인 화면](../screens/scr-order.md#scr-ord-001) · 검증 [TC-ORD-001: 미인가 주문 승인 403 차단](../testcases/tc-order.md#tc-ord-001), [TC-E2E-001: 주문 생성부터 승인 완료 직렬 시나리오](../testcases/tc-order.md#tc-e2e-001) · 정책 [POL-AUTH-001: 승인 권한 정책](../policies/pol-auth.md#pol-auth-001)

<details>
<summary>에이전트·개발자 정밀 계약</summary>

- **status**: \`DONE\`
- **priority**: \`HIGH\`
- **code_refs**: \`src/orders/approve.ts#approveOrder\`
- **test_refs**: \`tests/orders.test.mjs#testApproveOrderUnauthorized403\`
- **invariants**: ["승인 완료된 주문은 역전이할 수 없다"]
- **design_note**: \`원장 트랜잭션 1회 커밋 필수\`

</details>
`,
  );

  // Pillar 2: Programs
  writeText(
    path.join(root, 'specs/programs/pg-order.md'),
    `---
pillar: PG
---
# 주문 프로그램 정의서

## Chapter 1. 주문 서비스 API

> **이 장의 업무 흐름**: 주문 승인 요청을 받아 데이터베이스 원장을 갱신하고 잠금을 관리하는 백엔드 API 프로그램 목록입니다. 각 프로그램은 담당 테이블과 코드 심볼을 명확히 매핑합니다.

### PG-ORD-001
**주문 승인 API**

- **무슨 기능인가**: 주문 ID와 승인자 토큰을 받아 권한을 확인한 뒤 주문 원장 상태를 확정으로 변경하는 백엔드 API입니다. 동시 승인 충돌 시 409 오류를 반환하여 중복 승인을 방지합니다.
- **연결 문서**: 요구사항 [REQ-ORD-001: 주문 단건 승인 처리](../requirements/req-order.md#req-ord-001)

<details>
<summary>에이전트·개발자 정밀 계약</summary>

- **kind**: \`api\`
- **tables**: \`approval_steps\`, \`orders\`
- **endpoints_or_symbols**: \`POST /api/orders/:id/approve\`, \`src/orders/approve.ts#approveOrder\`
- **code_refs**: \`src/orders/approve.ts#approveOrder\`

</details>
`,
  );

  // Pillar 3: Screens
  writeText(
    path.join(root, 'specs/screens/scr-order.md'),
    `---
pillar: SCR
---
# 주문 화면 정의서

## Chapter 1. 주문 관리 화면

> **이 장의 업무 흐름**: 승인자가 대기 중인 주문 목록을 조회하고 승인 버튼을 클릭해 상태를 확정하는 화면 흐름을 정리합니다. 핵심 정산 버튼은 임의 변경이 잠겨 있습니다.

### SCR-ORD-001
**주문 승인 화면**

- **무슨 기능인가**: 승인 대기 중인 주문의 금액, 요청자, 첨부 증빙을 한 화면에서 확인하고 승인 또는 반려를 수행하는 관리자 화면입니다. 승인 완료 후에는 즉시 확정 배지가 표시됩니다.
- **연결 문서**: 요구사항 [REQ-ORD-001: 주문 단건 승인 처리](../requirements/req-order.md#req-ord-001) · 프로그램 [PG-ORD-001: 주문 승인 API](../programs/pg-order.md#pg-ord-001)

<details>
<summary>에이전트·개발자 정밀 계약</summary>

- **locked_ui_actions**: \`주문 최종 승인 버튼\`, \`승인 증빙 다운로드\`
- **lock_reason**: \`정산 감사 핵심 UI 액션\`

</details>
`,
  );

  // Pillar 4: Testcases
  writeText(
    path.join(root, 'specs/testcases/tc-order.md'),
    `---
pillar: TC
---
# 주문 검증 테스트케이스

## Chapter 1. 권한 엣지케이스 및 직렬 E2E

> **이 장의 업무 흐름**: 주문 승인 기능의 권한 이탈 차단 엣지케이스와 처음부터 끝까지 이어지는 직렬 해피패스 E2E 시나리오를 관리합니다. 모든 테스트는 실존 실행 심볼에 연결됩니다.

### TC-ORD-001
**미인가 주문 승인 403 차단**

- **무슨 기능인가**: Given 일반 사용자 토큰, When 주문 승인 API를 호출하면, Then HTTP 403 응답을 반환하고 주문 상태는 변경되지 않아야 합니다. 비인가 권한 상승을 차단하는 핵심 엣지케이스입니다.
- **연결 문서**: 요구사항 [REQ-ORD-001: 주문 단건 승인 처리](../requirements/req-order.md#req-ord-001)

<details>
<summary>에이전트·개발자 정밀 계약</summary>

- **tc_category**: \`edge:auth\`
- **test_refs**: \`tests/orders.test.mjs#testApproveOrderUnauthorized403\`

</details>

### TC-E2E-001
**주문 생성부터 승인 완료 직렬 시나리오**

- **무슨 기능인가**: Given 신규 주문이 등록된 상태에서, When 승인자가 화면에서 승인 버튼을 누르면, Then HTTP 200과 함께 주문 상태가 확정으로 저장됩니다. 생성부터 승인 완료까지 전구간을 직렬로 검증합니다.
- **연결 문서**: 요구사항 [REQ-ORD-001: 주문 단건 승인 처리](../requirements/req-order.md#req-ord-001)

<details>
<summary>에이전트·개발자 정밀 계약</summary>

- **tc_category**: \`e2e:happy_path_serial\`
- **test_refs**: \`tests/orders.test.mjs#testApproveOrderHappyPathE2E\`

</details>
`,
  );

  // Policy
  writeText(
    path.join(root, 'specs/policies/pol-auth.md'),
    `---
pillar: POL
---
# 승인 권한 정책

## Chapter 1. 권한 및 감사 불변식

> **이 장의 업무 흐름**: 시스템 내 모든 승인 작업에 공통으로 적용되는 권한 분리 및 감사 로그 정책을 정의합니다.

### POL-AUTH-001
**승인 권한 정책**

- **무슨 기능인가**: 모든 금액·상태 확정 승인은 요청자와 분리된 승인 권한자만 수행할 수 있어야 합니다. 대리 서명이나 비인가 API 호출은 즉시 403으로 거부됩니다.

<details>
<summary>에이전트·개발자 정밀 계약</summary>

- **rules**: \`요청자와 승인자는 동일인일 수 없다\`, \`비인가 호출은 HTTP 403 반환\`

</details>
`,
  );
}

// =============================================
// WP2-TC-1: REQ-AGNT-016 (Zero Client-Specific Core Purity)
// =============================================
test('WP2-TC-1 (REQ-AGNT-016): Zero legacy client-specific strings in src/ & neutral MCP 403 response', async () => {
  const forbiddenTokens = [
    ['p', 'ms-web-session'].join(''),
    ['p', 'ms_req_id'].join(''),
    ['Mas', 'kit ', 'P', 'MS'].join(''),
    'RE-1010',
    'web/mockup',
  ];
  const forbidden = new RegExp(`(?:${forbiddenTokens.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`);
  const hits = [];

  function walkSrc(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walkSrc(full);
      else if (entry.isFile() && /\.(ts|js|mjs)$/.test(entry.name)) {
        const text = fs.readFileSync(full, 'utf-8');
        if (forbidden.test(text)) {
          hits.push(path.relative(REPO_ROOT, full));
        }
      }
    }
  }
  walkSrc(path.join(REPO_ROOT, 'src'));
  assert.deepEqual(hits, [], `Forbidden client-specific literals found in src/: ${hits.join(', ')}`);

  // Verify neutral MCP 403 message
  const { root } = makeTempWorkspace('fugue-v011-tc1-');
  try {
    const res = await handleRequest('fugue_confirm', { path: root });
    assert.equal(res.isError, true);
    const payload = JSON.parse(res.content[0].text);
    assert.equal(payload.status, 403);
    assert.equal(payload.code, 403);
    assert.equal(payload.error_code, 'HUMAN_SIGNATURE_REQUIRED');
    const legacyProduct = ['Mas', 'kit ', 'P', 'MS'].join('');
    assert.ok(!new RegExp(legacyProduct, 'i').test(payload.message));
    assert.match(payload.message, /local Fugue CLI/i);
  } finally {
    cleanupWorkspace(root);
  }
});

// =============================================
// WP2-TC-2: REQ-CORE-008 & REQ-TRAC-019 (OKF 4-Pillar Graph CLI + MCP + Cache Rebuild)
// =============================================
test('WP2-TC-2 (REQ-CORE-008, REQ-TRAC-019): PG-* schema, fugue graph index/show CLI, MCP fugue_graph_query, cache rebuild, broken link & orphan detection', async () => {
  const { root, fugueDir } = makeTempWorkspace('fugue-v011-tc2-');
  try {
    // 1. PG-* entity validator
    assert.equal(
      validateOkfProgramEntity({
        id: 'PG-ORD-001',
        title: '주문 승인 API',
        summary_human: '주문 단건을 승인합니다.',
        kind: 'api',
        endpoints_or_symbols: ['POST /api/orders/:id/approve'],
        tables: ['orders'],
        linked_reqs: ['REQ-ORD-001'],
        linked_scrs: ['SCR-ORD-001'],
        linked_tcs: ['TC-ORD-001'],
        code_refs: ['src/orders/approve.ts#approveOrder'],
      }).ok,
      true,
    );
    assert.equal(validateOkfProgramEntity({ id: 'BAD-ID', title: 'x', summary_human: 'y', kind: 'api' }).ok, false);

    seedFourPillarOkfWorkspace(root);

    // 2. CLI `fugue graph index --json`
    const idxRun = spawnSync(process.execPath, [FUGUE_CLI, 'graph', 'index', '--json'], {
      cwd: root,
      encoding: 'utf-8',
    });
    assert.equal(idxRun.status, 0, `graph index failed: ${idxRun.stderr}`);
    const idxJson = JSON.parse(idxRun.stdout);
    assert.equal(idxJson.schema_version, 'okf-4pillar/v1');
    assert.equal(idxJson.read_only_derived_cache, true);
    assert.equal(Object.keys(idxJson.nodes).length, 6);
    assert.equal(idxJson.integrity.broken_links.length, 0);
    assert.equal(idxJson.integrity.orphan_ids.length, 0);
    assert.ok(fs.existsSync(path.join(fugueDir, 'graph-cache.json')));

    // 3. CLI `fugue graph show REQ-ORD-001 --json`
    const showRun = spawnSync(
      process.execPath,
      [FUGUE_CLI, 'graph', 'show', 'REQ-ORD-001', '--json'],
      { cwd: root, encoding: 'utf-8' },
    );
    assert.equal(showRun.status, 0, `graph show failed: ${showRun.stderr}`);
    const showJson = JSON.parse(showRun.stdout);
    assert.equal(showJson.entity.id, 'REQ-ORD-001');
    assert.equal(showJson.neighbors.programs[0].id, 'PG-ORD-001');
    assert.equal(showJson.neighbors.screens[0].id, 'SCR-ORD-001');
    assert.deepEqual(
      showJson.neighbors.testcases.map((t) => t.id),
      ['TC-E2E-001', 'TC-ORD-001'],
    );
    assert.equal(showJson.neighbors.policies[0].id, 'POL-AUTH-001');

    // 4. Delete cache -> MCP fugue_graph_query deterministically regenerates identical result
    fs.unlinkSync(path.join(fugueDir, 'graph-cache.json'));
    const mcpRes = await handleRequest('fugue_graph_query', {
      path: root,
      entityId: 'PG-ORD-001',
    });
    assert.ok(!mcpRes.isError);
    const mcpJson = JSON.parse(mcpRes.content[0].text);
    assert.equal(mcpJson.entity.id, 'PG-ORD-001');
    assert.equal(mcpJson.neighbors.reqs[0].id, 'REQ-ORD-001');
    assert.ok(fs.existsSync(path.join(fugueDir, 'graph-cache.json')));

    // 5. Inject orphan & broken link -> detected deterministically
    writeText(
      path.join(root, 'specs/requirements/req-orphan.md'),
      `### REQ-ORP-001
**고아 요구사항**

- **무슨 기능인가**: 어디에도 연결되지 않았으며 깨진 링크를 가진 요구사항입니다. 탐지 테스트용입니다.
- **연결 문서**: [PG-MISSING-999: 없는 API](../programs/pg-order.md#pg-missing-999)
`,
    );
    const brokenGraph = indexOkfGraph(fugueDir);
    assert.ok(brokenGraph.integrity.broken_links.length >= 1);
    assert.ok(brokenGraph.integrity.orphan_ids.includes('REQ-ORP-001'));
  } finally {
    cleanupWorkspace(root);
  }
});

// =============================================
// WP2-TC-3: REQ-TRAC-020 (fugue impact 4-Pillar Graph + Governance Tracks/Gates)
// =============================================
test('WP2-TC-3 (REQ-TRAC-020): fugue impact traverses 4-pillar graph, tables, policies, invariants, locked UI actions, and governance tracks/gates', () => {
  const { root, fugueDir, config } = makeTempWorkspace('fugue-v011-tc3-');
  try {
    config.governance = {
      default_verifier: 'cli-tty',
      gates: [
        {
          gate_id: 'spec-confirm',
          applies_to: ['confirm'],
          min_distinct_signers: 1,
          verifier: 'cli-tty',
        },
      ],
      tracks: {
        'track-f-feature': {
          mode: 'surgical-details',
          required_gates: ['spec-confirm'],
          require_impact_check: true,
          require_e2e: true,
        },
      },
    };
    saveConfig(fugueDir, config);
    seedFourPillarOkfWorkspace(root);

    // Impact by DB table (`table:approval_steps`)
    const tableRun = spawnSync(
      process.execPath,
      [FUGUE_CLI, 'impact', 'table:approval_steps', '--json'],
      { cwd: root, encoding: 'utf-8' },
    );
    assert.equal(tableRun.status, 0, `impact failed: ${tableRun.stderr}`);
    const impact = JSON.parse(tableRun.stdout);
    assert.equal(impact.summary.programs_count, 1);
    assert.equal(impact.summary.reqs_count, 1);
    assert.equal(impact.summary.screens_count, 1);
    assert.equal(impact.summary.testcases_count, 2);
    assert.equal(impact.summary.policies_count, 1);
    assert.equal(impact.summary.invariants_count, 1);
    assert.ok(impact.summary.locked_ui_actions_count >= 2);
    assert.equal(impact.programs[0].id, 'PG-ORD-001');
    assert.equal(impact.reqs[0].id, 'REQ-ORD-001');
    assert.equal(impact.policies[0].id, 'POL-AUTH-001');
    assert.ok(impact.governance.tracks['track-f-feature']);
    assert.equal(impact.governance.gates[0].gate_id, 'spec-confirm');

    // Non-existent target -> graceful empty result + warning (no crash)
    const missingRun = spawnSync(
      process.execPath,
      [FUGUE_CLI, 'impact', 'SCR-NONEXISTENT-999', '--json'],
      { cwd: root, encoding: 'utf-8' },
    );
    assert.equal(missingRun.status, 0);
    const missingJson = JSON.parse(missingRun.stdout);
    assert.equal(missingJson.reqs.length, 0);
    assert.ok(Array.isArray(missingJson.warnings) && missingJson.warnings.length > 0);
  } finally {
    cleanupWorkspace(root);
  }
});

// =============================================
// WP2-TC-4: REQ-AGNT-014 & REQ-AGNT-015 (Attestation Gates, Ed25519/HMAC, 403 DUPLICATE_SIGNER, 403 HUMAN_SIGNATURE_REQUIRED)
// =============================================
test('WP2-TC-4 (REQ-AGNT-014, REQ-AGNT-015): Ed25519/HMAC cross-signing, 403 DUPLICATE_SIGNER, 403 HUMAN_SIGNATURE_REQUIRED, 409 PREREQUISITE_GATE_MISSING, hash-chained ledger', () => {
  const { root, fugueDir, config } = makeTempWorkspace('fugue-v011-tc4-');
  try {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const hmacSecret = 'test-hmac-secret-key-011';

    config.governance = {
      default_verifier: 'cli-tty',
      gates: [
        {
          gate_id: 'spec-confirm',
          applies_to: ['confirm'],
          min_distinct_signers: 1,
          verifier: 'external-ed25519-hmac',
          public_key_env: 'TEST_HMAC_KEY',
        },
        {
          gate_id: 'design-cross-sign',
          applies_to: ['start-task'],
          requires_gates: ['spec-confirm'],
          min_distinct_signers: 2,
          required_roles: ['lead-a', 'lead-b'],
          verifier: 'external-ed25519-hmac',
          public_key_env: 'TEST_ED25519_PUBKEY',
        },
      ],
    };
    saveConfig(fugueDir, config);

    const artifactSha = sha256('artifact-v1');
    const env = {
      TEST_HMAC_KEY: hmacSecret,
      TEST_ED25519_PUBKEY: pubPem,
    };

    // 1. MCP / agent caller blocked with 403 HUMAN_SIGNATURE_REQUIRED even with valid token
    const validConfirmTok = signAttestationHmac(
      {
        gate_id: 'spec-confirm',
        signer_id: 'alice',
        channel: 'external-attestation',
        signed_at: '2026-12-13T10:00:00Z',
        artifact_sha256: artifactSha,
      },
      hmacSecret,
    );
    assert.throws(
      () =>
        verifyGateAttestations(fugueDir, config, 'confirm', artifactSha, [validConfirmTok], {
          caller: 'mcp',
          env,
        }),
      (err) => err instanceof AttestationError && err.status === 403 && err.code === 'HUMAN_SIGNATURE_REQUIRED',
    );

    // 2. Prerequisite gate missing -> 409 PREREQUISITE_GATE_MISSING
    const edTok1 = signAttestationEd25519(
      {
        gate_id: 'design-cross-sign',
        signer_id: 'alice',
        signer_role: 'lead-a',
        channel: 'external-attestation',
        signed_at: '2026-12-13T10:01:00Z',
        artifact_sha256: artifactSha,
      },
      privateKey,
    );
    const edTok2 = signAttestationEd25519(
      {
        gate_id: 'design-cross-sign',
        signer_id: 'bob',
        signer_role: 'lead-b',
        channel: 'external-attestation',
        signed_at: '2026-12-13T10:02:00Z',
        artifact_sha256: artifactSha,
      },
      privateKey,
    );
    assert.throws(
      () =>
        verifyGateAttestations(fugueDir, config, 'start-task', artifactSha, [edTok1, edTok2], {
          caller: 'cli-tty',
          env,
        }),
      (err) => err instanceof AttestationError && err.status === 409 && err.code === 'PREREQUISITE_GATE_MISSING',
    );

    // 3. Satisfy spec-confirm via HMAC
    const confirmRes = verifyGateAttestations(fugueDir, config, 'confirm', artifactSha, [validConfirmTok], {
      caller: 'cli-tty',
      env,
    });
    assert.equal(confirmRes.verified, true);

    // 4. Duplicate signer on 2-signer cross-sign gate -> 403 DUPLICATE_SIGNER
    const edTokDup = signAttestationEd25519(
      {
        gate_id: 'design-cross-sign',
        signer_id: 'alice',
        signer_role: 'lead-b',
        channel: 'external-attestation',
        signed_at: '2026-12-13T10:03:00Z',
        artifact_sha256: artifactSha,
      },
      privateKey,
    );
    assert.throws(
      () =>
        verifyGateAttestations(fugueDir, config, 'start-task', artifactSha, [edTok1, edTokDup], {
          caller: 'cli-tty',
          env,
        }),
      (err) => err instanceof AttestationError && err.status === 403 && err.code === 'DUPLICATE_SIGNER',
    );

    // 5. Valid 2 distinct Ed25519 signers with both required roles -> PASS + hash-chained ledger
    const crossRes = verifyGateAttestations(fugueDir, config, 'start-task', artifactSha, [edTok1, edTok2], {
      caller: 'cli-tty',
      env,
    });
    assert.equal(crossRes.verified, true);
    const ledger = loadSignatureLedger(fugueDir);
    assert.equal(ledger.length, 2);
    assert.equal(ledger[1].prev_hash, ledger[0].entry_hash);
  } finally {
    cleanupWorkspace(root);
  }
});

// =============================================
// WP2-TC-5: REQ-TRAC-021 (Surgical Layer-2 Upsert, --evidence-only, 422, 409)
// =============================================
test('WP2-TC-5 (REQ-TRAC-021): Surgical fugue upsert preserves Layer-1 100% byte-for-byte, supports --evidence-only, rejects empty code_refs (422) and stale spec/commit (409)', () => {
  const { root, fugueDir } = makeTempWorkspace('fugue-v011-tc5-', { okfEnabled: true, gitInit: true });
  try {
    seedFourPillarOkfWorkspace(root);
    execSync('git add -A && git commit -q -m "init"', { cwd: root });
    const headCommit = execSync('git rev-parse HEAD', { cwd: root, encoding: 'utf-8' }).trim();

    const reqFilePath = path.join(root, 'specs/requirements/req-order.md');
    const beforeRaw = fs.readFileSync(reqFilePath, 'utf-8');
    const beforeFileSha = sha256(beforeRaw);
    const beforeLayer1 = stripDetailsBlocks(beforeRaw);

    const cliToken = {
      gate_id: 'standalone-default',
      signer_id: 'dev-human',
      channel: 'cli-tty',
      signed_at: '2026-12-13T11:00:00Z',
      artifact_sha256: beforeFileSha,
      signature: 'cli-tty-verified-proof-1234',
    };

    // 1. Empty code_refs -> 422 EMPTY_CODE_REFS_REJECTED
    assert.throws(
      () =>
        executeOkfUpsert(fugueDir, {
          base_commit: headCommit,
          base_spec_sha256: beforeFileSha,
          attestations: [cliToken],
          entities: [{ id: 'REQ-ORD-001', code_refs: [] }],
        }),
      (err) => err instanceof UpsertError && err.status === 422 && err.code === 'EMPTY_CODE_REFS_REJECTED',
    );

    // 2. Stale spec_hash -> 409 STALE_EVIDENCE (0 bytes changed)
    assert.throws(
      () =>
        executeOkfUpsert(fugueDir, {
          base_commit: headCommit,
          spec_hash: '0'.repeat(64),
          attestations: [cliToken],
          entities: [
            {
              id: 'REQ-ORD-001',
              code_refs: ['src/orders/approve.ts#approveOrder'],
            },
          ],
        }),
      (err) => err instanceof UpsertError && err.status === 409 && err.code === 'STALE_EVIDENCE',
    );
    assert.equal(fs.readFileSync(reqFilePath, 'utf-8'), beforeRaw);

    // 3. Stale base_commit -> 409 STALE_EVIDENCE
    assert.throws(
      () =>
        executeOkfUpsert(fugueDir, {
          base_commit: 'deadbeef00000000000000000000000000000000',
          base_spec_sha256: beforeFileSha,
          attestations: [cliToken],
          entities: [
            {
              id: 'REQ-ORD-001',
              code_refs: ['src/orders/approve.ts#approveOrder'],
            },
          ],
        }),
      (err) => err instanceof UpsertError && err.status === 409 && err.code === 'STALE_EVIDENCE',
    );

    // 4. MCP caller -> 403 HUMAN_SIGNATURE_REQUIRED
    assert.throws(
      () =>
        executeOkfUpsert(
          fugueDir,
          {
            base_commit: headCommit,
            base_spec_sha256: beforeFileSha,
            attestations: [cliToken],
            entities: [
              {
                id: 'REQ-ORD-001',
                code_refs: ['src/orders/approve.ts#approveOrder'],
              },
            ],
          },
          { caller: 'mcp' },
        ),
      (err) => err instanceof AttestationError && err.status === 403 && err.code === 'HUMAN_SIGNATURE_REQUIRED',
    );

    // 5. CLI `fugue upsert --packet ... --evidence-only --json`
    const packetPath = path.join(root, 'packet.json');
    writeText(
      packetPath,
      JSON.stringify({
        packet_id: 'PKT-001',
        base_commit: headCommit,
        base_spec_sha256: beforeFileSha,
        attestations: [cliToken],
        entities: [
          {
            id: 'REQ-ORD-001',
            status: 'DRAFT', // must be IGNORED in --evidence-only!
            code_refs: ['src/orders/approve.ts#approveOrder'],
            tests: ['tests/orders.test.mjs#testApproveOrderUnauthorized403', 'tests/orders.test.mjs#testApproveOrderHappyPathE2E'],
            verified_commit: headCommit,
            updated_at: '2026-12-13T12:00:00Z',
          },
        ],
      }),
    );

    const upsertRun = spawnSync(
      process.execPath,
      [FUGUE_CLI, 'upsert', '--packet', packetPath, '--evidence-only', '--json'],
      { cwd: root, encoding: 'utf-8' },
    );
    assert.equal(upsertRun.status, 0, `upsert CLI failed: ${upsertRun.stdout} ${upsertRun.stderr}`);
    const upsertJson = JSON.parse(upsertRun.stdout);
    assert.equal(upsertJson.ok, true);
    assert.equal(upsertJson.mode, 'evidence-only');
    assert.equal(upsertJson.graph_cache_updated, true);
    assert.equal(upsertJson.files_updated[0].layer1_preserved, true);

    const afterRaw = fs.readFileSync(reqFilePath, 'utf-8');
    // Layer 1 outside <details> MUST be 100% byte-for-byte identical
    assert.equal(stripDetailsBlocks(afterRaw), beforeLayer1);
    // --evidence-only preserved design_note and status inside <details>, updated verified_commit & updated_at
    assert.ok(afterRaw.includes('원장 트랜잭션 1회 커밋 필수'));
    assert.ok(afterRaw.includes('- **status**: `DONE`'));
    assert.ok(afterRaw.includes(headCommit));
    assert.ok(afterRaw.includes('2026-12-13T12:00:00Z'));

    // Graph cache automatically updated
    const refreshed = queryOkfGraph(fugueDir, 'REQ-ORD-001');
    assert.equal(refreshed.entity.verified_commit, headCommit);
  } finally {
    cleanupWorkspace(root);
  }
});

// =============================================
// WP2-TC-6: REQ-VRFY-004 & REQ-VRFY-005 (Strict OKF Verify & Fake Done / Boilerplate TC / Stale Evidence)
// =============================================
test('WP2-TC-6 (REQ-VRFY-004, REQ-VRFY-005): Detects FAKE_DONE, POLLUTED_CODE_REF, BOILERPLATE_TC_TEXT, DUPLICATE_BOILERPLATE_TC, STALE_EVIDENCE, and passes clean OKF workspace', () => {
  const { root, fugueDir, config } = makeTempWorkspace('fugue-v011-tc6-', { okfEnabled: true, gitInit: true });
  try {
    config.scan.exclude.push('sandbox/**');
    saveConfig(fugueDir, config);
    seedFourPillarOkfWorkspace(root);
    execSync('git add -A && git commit -q -m "seed"', { cwd: root });
    const head = execSync('git rev-parse HEAD', { cwd: root, encoding: 'utf-8' }).trim();

    // Fresh passing test run evidence
    writeText(
      path.join(fugueDir, 'evidence', 'test-run-latest.json'),
      JSON.stringify({
        git_head: head,
        ran_at: '2026-12-13T12:00:00Z',
        passed: 2,
        failed: 0,
        skipped_required: 0,
      }),
    );

    // 1. Clean 4-pillar workspace -> PASS
    const cleanReport = runOkfStrictVerify(fugueDir);
    assert.equal(cleanReport.passed, true, JSON.stringify(cleanReport.violations));
    assert.equal(cleanReport.gate, 'PASS');

    // 2. Inject FAKE DONE + POLLUTED code_ref (sandbox/**) + BOILERPLATE TCs + STALE evidence
    writeText(path.join(root, 'sandbox/fake.ts'), 'export const x = 1;\n');
    saveSpec(fugueDir, {
      id: 'REQ-FAKE-001',
      title: '가짜 완료 기능 1',
      priority: 'HIGH',
      description: '가짜 완료 테스트',
      status: 'DONE',
      created: '2026-12-13T00:00:00Z',
      code_refs: ['sandbox/fake.ts'],
      test_refs: ['정상 동작한다'],
    });
    saveSpec(fugueDir, {
      id: 'REQ-FAKE-002',
      title: '가짜 완료 기능 2',
      priority: 'HIGH',
      description: '중복 상투어 테스트',
      status: 'DONE',
      created: '2026-12-13T00:00:00Z',
      code_refs: [],
      test_refs: ['정상 동작한다'],
    });
    writeText(
      path.join(fugueDir, 'evidence', 'test-run-latest.json'),
      JSON.stringify({
        git_head: '1111111111111111111111111111111111111111',
        ran_at: '2026-12-13T11:00:00Z',
        passed: 2,
        failed: 0,
        skipped_required: 0,
      }),
    );

    const dirtyReport = runOkfStrictVerify(fugueDir);
    assert.equal(dirtyReport.passed, false);
    assert.equal(dirtyReport.gate, 'FAIL');
    const codes = new Set(dirtyReport.violations.map((v) => v.code));
    assert.ok(codes.has('POLLUTED_CODE_REF'));
    assert.ok(codes.has('FAKE_DONE_NO_CODE_REF'));
    assert.ok(codes.has('BOILERPLATE_TC_TEXT'));
    assert.ok(codes.has('DUPLICATE_BOILERPLATE_TC'));
    assert.ok(codes.has('STALE_EVIDENCE'));
  } finally {
    cleanupWorkspace(root);
  }
});

// =============================================
// WP2-TC-7: REQ-DLVR-009 (Pluggable fugue export rtm + Custom YAML Template + Pollution Block)
// =============================================
test('WP2-TC-7 (REQ-DLVR-009): fugue export rtm supports built-in standard-okf-4pillar, custom YAML templates, csv/json/md, and blocks polluted code_refs', () => {
  const { root, fugueDir } = makeTempWorkspace('fugue-v011-tc7-');
  try {
    seedFourPillarOkfWorkspace(root);

    // 1. Built-in standard-okf-4pillar CSV
    const csvOut = path.join(root, 'out/rtm.csv');
    const csvRun = spawnSync(
      process.execPath,
      [FUGUE_CLI, 'export', 'rtm', '--template', 'standard-okf-4pillar', '--format', 'csv', '--output', csvOut],
      { cwd: root, encoding: 'utf-8' },
    );
    assert.equal(csvRun.status, 0, `export rtm csv failed: ${csvRun.stderr}`);
    const csvText = fs.readFileSync(csvOut, 'utf-8');
    assert.ok(csvText.includes('REQ_ID,CHAPTER,TITLE'));
    assert.ok(csvText.includes('REQ-ORD-001'));
    assert.ok(csvText.includes('[PG-ORD-001: 주문 승인 API]'));
    assert.ok(csvText.includes('[SCR-ORD-001: 주문 승인 화면]'));

    // 2. Custom YAML template in .fugue/templates/custom-deliverable.yaml
    writeText(
      path.join(fugueDir, 'templates', 'custom-deliverable.yaml'),
      `name: custom-deliverable
format: [json, md]
columns:
  - { key: req.id, label: "ID" }
  - { key: req.title, label: "기능명" }
  - { key: links.programs_labeled, label: "연계프로그램" }
`,
    );
    const jsonRes = exportRtm(fugueDir, { template: 'custom-deliverable', format: 'json' });
    assert.equal(jsonRes.template_name, 'custom-deliverable');
    assert.equal(jsonRes.rows[0]['ID'], 'REQ-ORD-001');
    assert.equal(jsonRes.rows[0]['기능명'], '주문 단건 승인 처리');
    assert.equal(jsonRes.rows[0]['연계프로그램'], '[PG-ORD-001: 주문 승인 API]');

    // 3. Strict mode blocks polluted .md code_ref
    saveSpec(fugueDir, {
      id: 'REQ-BAD-001',
      title: '문서 경로 오염',
      priority: 'LOW',
      description: '비코드 오염',
      status: 'DONE',
      created: '2026-12-13T00:00:00Z',
      code_refs: ['README.md'],
      test_refs: [],
    });
    assert.throws(
      () => exportRtm(fugueDir, { format: 'csv', strict: true }),
      (err) => err instanceof RtmExportError && err.code === 'POLLUTED_CODE_REF',
    );
  } finally {
    cleanupWorkspace(root);
  }
});

// =============================================
// WP2-TC-8: REQ-DCMP-005, REQ-DCMP-006, REQ-PDET-013, REQ-PDET-014 (Decompose, Dual-Layer Matrix, R1~R5 Readability Linter)
// =============================================
test('WP2-TC-8 (REQ-DCMP-005/006, REQ-PDET-013/014): Lossless decompose prompt, labeled links, Dual-Layer compiler, and R1~R5 readability linter', () => {
  const { root, fugueDir } = makeTempWorkspace('fugue-v011-tc8-');
  try {
    // 1. REQ-DCMP-005: decompose prompt removed 50-150 char / one-sentence / forced cap
    assert.ok(!DECOMPOSE_SYSTEM_PROMPT.includes('50-150 chars'));
    assert.ok(!DECOMPOSE_SYSTEM_PROMPT.includes('one sentence describing'));
    assert.ok(DECOMPOSE_SYSTEM_PROMPT.includes('summary_human'));
    assert.ok(DECOMPOSE_SYSTEM_PROMPT.includes('acceptance'));
    const sysPrompt = buildDecomposeSystemPrompt(loadConfig(fugueDir));
    assert.ok(!sysPrompt.includes('Maximum 200'));

    // Postprocess preserves long narrative and warns on terse single-line REQs
    const pp = postProcessReqs(
      [
        {
          id: 'REQ-001',
          title: '긴 서사 테스트',
          priority: 'HIGH',
          summary_human: '기획 배경을 충분히 설명하는 첫 문장입니다. 사용자 시나리오를 담은 두 번째 문장입니다.',
          acceptance: ['조건 1', '조건 2'],
          description: '',
          status: 'DRAFT',
          created: '2026-12-13T00:00:00Z',
          code_refs: [],
          test_refs: [],
        },
        {
          id: 'REQ-002',
          title: '짧은 요약',
          priority: 'LOW',
          description: '단문',
          status: 'DRAFT',
          created: '2026-12-13T00:00:00Z',
          code_refs: [],
          test_refs: [],
        },
      ],
      root,
      loadConfig(fugueDir),
    );
    assert.ok(pp.reqs[0].description.includes('무슨 기능인가'));
    assert.ok(pp.reqs[0].description.includes('조건 1'));
    assert.ok(pp.stats.narrativeWarnings && pp.stats.narrativeWarnings.length === 1);

    // 2. REQ-DCMP-006 & REQ-PDET-013: Labeled link & Dual-Layer MATRIX.md passes R1~R5 with 0 violations
    assert.equal(
      formatLabeledEntityLink('PG-ORD-001', '주문 승인 API', '../programs/pg-order.md#pg-ord-001'),
      '[PG-ORD-001: 주문 승인 API](../programs/pg-order.md#pg-ord-001)',
    );
    saveSpec(fugueDir, {
      id: 'REQ-ORD-001',
      title: '주문 단건 승인 처리',
      priority: 'HIGH',
      summary_human: '승인 담당자가 대기 주문을 검토하고 확정합니다. 미인가 호출은 403으로 차단됩니다.',
      description: '승인 담당자가 대기 주문을 검토하고 확정합니다. 미인가 호출은 403으로 차단됩니다.',
      status: 'DONE',
      created: '2026-12-13T00:00:00Z',
      code_refs: ['src/orders/approve.ts#approveOrder'],
      test_refs: ['tests/orders.test.mjs#testApproveOrderUnauthorized403'],
    });
    const compiled = compileMatrixMarkdown(fugueDir);
    assert.ok(compiled.markdown.includes('## Chapter 1.'));
    assert.ok(compiled.markdown.includes('### REQ-ORD-001\n**주문 단건 승인 처리**'));
    assert.ok(compiled.markdown.includes('<details>'));
    assert.equal(lintMarkdownReadability('MATRIX.md', compiled.markdown).length, 0);

    // 3. REQ-PDET-014: R1, R2, R3, R4, R5 violation detection via CLI `fugue audit --readability --json`
    const bigTableRows = Array.from({ length: 27 }, (_, i) => `| R-${i} | val |`).join('\n');
    writeText(
      path.join(root, 'specs/requirements/bad-doc.md'),
      `# 잘못된 문서

## 평면 섹션

| Col1 | Col2 |
| --- | --- |
${bigTableRows}

### [REQ-BAD-001] 비-ASCII 헤딩

\`src/orders/approve.ts:L12\` 참조 및 [PG-ORD-001](../programs/pg-order.md#pg-ord-001) 단독 링크.

\`\`\`json
{"raw": "dump-in-layer-1"}
\`\`\`
`,
    );

    const lintRun = spawnSync(
      process.execPath,
      [FUGUE_CLI, 'audit', '--readability', '--json'],
      { cwd: root, encoding: 'utf-8' },
    );
    assert.equal(lintRun.status, 1, 'Expected readability lint to fail on R1~R5 violations');
    const lintJson = JSON.parse(lintRun.stdout);
    assert.ok(lintJson.counts.R1 >= 1, 'R1 must fire');
    assert.ok(lintJson.counts.R2 >= 1, 'R2 must fire');
    assert.ok(lintJson.counts.R3 >= 1, 'R3 must fire');
    assert.ok(lintJson.counts.R4 >= 1, 'R4 must fire');
    assert.ok(lintJson.counts.R5 >= 1, 'R5 must fire');
  } finally {
    cleanupWorkspace(root);
  }
});

// =============================================
// WP2-TC-9: Legacy Opt-in Backward Compatibility (36 legacy repos without `okf:`)
// =============================================
test('WP2-TC-9 (Opt-in Compatibility): Legacy workspace without okf.enabled preserves v0.10.0 behavior with zero opt-in gate regressions', () => {
  const { root, fugueDir } = makeTempWorkspace('fugue-v011-legacy-', { okfEnabled: false, gitInit: false });
  try {
    writeText(path.join(root, 'src/app.ts'), 'export function main() { return 1; }\n');
    saveSpec(fugueDir, {
      id: 'REQ-LEG-001',
      title: '레거시 요구사항',
      priority: 'MEDIUM',
      description: '기존 v0.10.0 형식 단문 설명',
      status: 'DONE',
      created: '2026-01-01T00:00:00Z',
      code_refs: ['src/app.ts#main'],
      test_refs: ['REQ-LEG-001-TC-01'],
    });

    // Legacy audit --gate --json -> PASS (no OKF strict / readability hard failure)
    const auditRun = spawnSync(
      process.execPath,
      [FUGUE_CLI, 'audit', '--gate', '--json'],
      { cwd: root, encoding: 'utf-8' },
    );
    assert.equal(auditRun.status, 0, `Legacy audit failed: ${auditRun.stderr}`);
    const auditJson = JSON.parse(auditRun.stdout);
    assert.equal(auditJson.okf_enabled, false);
    assert.equal(auditJson.gate, 'PASS');
    assert.equal(auditJson.okf_verify, undefined);

    // Legacy verify -> exits 0 without OKF hard gate
    const verifyRun = spawnSync(process.execPath, [FUGUE_CLI, 'verify'], {
      cwd: root,
      encoding: 'utf-8',
    });
    assert.equal(verifyRun.status, 0, `Legacy verify failed: ${verifyRun.stderr}`);

    // Legacy impact -> v0.10.0 structure
    const impactRun = spawnSync(
      process.execPath,
      [FUGUE_CLI, 'impact', 'src/app.ts#main', '--json'],
      { cwd: root, encoding: 'utf-8' },
    );
    assert.equal(impactRun.status, 0);
    const impactJson = JSON.parse(impactRun.stdout);
    assert.equal(impactJson.reqs.length, 1);
    assert.equal(impactJson.reqs[0].id, 'REQ-LEG-001');
  } finally {
    cleanupWorkspace(root);
  }
});
