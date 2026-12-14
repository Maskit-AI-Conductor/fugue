/**
 * WP-3 / REQ-PDET-015: fugue audit R6 (UI_HEADING_MISMATCH) Verification Suite.
 *
 * Tests:
 *  - R6-TC-1 (PASS): data-fugue-scr + data-fugue-heading / inner text leaf match + [TopHeader] REQ prefix + planned/virtual exemption + 0 jargon
 *  - R6-TC-2 (FAIL - missing binding): UI source missing data-fugue-scr binding under ui_heading_parity: true
 *  - R6-TC-3 (FAIL - heading mismatch): UI header text diverges from SCR-* bold title & leaf title
 *  - R6-TC-4 (FAIL - REQ prefix): REQ-* bold title missing or using invalid [TopHeader] prefix
 *  - R6-TC-5 (FAIL - developer jargon): SCR-* / REQ-* bold title exposing YAML/postMessage/403/custom forbidden patterns
 *  - R6-TC-6 (Zero regression & Opt-in): ui_heading_parity unset + 0 data-fugue-scr -> R6 = 0; okf.enabled !== true -> R1~R6 disabled
 *
 * Run: node --test tests/wp3-r6-ui-heading-parity.test.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { initProject, loadConfig, saveConfig } from '../dist/core/project.js';
import { runReadabilityLint } from '../dist/core/readability-linter.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FUGUE_CLI = path.resolve(__dirname, '../dist/index.js');

function writeText(absPath, content) {
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, content, 'utf-8');
}

function makeWorkspace(prefix, okfConfig) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const fugueDir = initProject(root);
  const config = loadConfig(fugueDir);
  if (okfConfig !== null) {
    config.okf = okfConfig;
  }
  saveConfig(fugueDir, config);
  return { root, fugueDir, config };
}

function cleanup(root) {
  fs.rmSync(root, { recursive: true, force: true });
}

// =============================================
// R6-TC-1: PASS case
// =============================================
test('R6-TC-1 (PASS): data-fugue-scr + data-fugue-heading / inner text leaf match + [TopHeader] REQ prefix + virtual/planned exemption -> R6 = 0, passed = true', () => {
  const { root, fugueDir } = makeWorkspace('fugue-r6-pass-', {
    enabled: true,
    specs_dir: 'specs',
    ui_heading_parity: true,
    allowed_req_prefixes: ['공통'],
  });
  try {
    // UI source files (.tsx and .html)
    writeText(
      path.join(root, 'src/pages/OrderList.tsx'),
      `export function OrderList({ count }: { count: number }) {
  return (
    <section>
      <header data-fugue-scr="SCR-ORD-001" data-fugue-heading="주문 목록">
        <h1>주문 관리 ({count})</h1>
      </header>
      <div data-fugue-scr={'SCR-ORD-002'}>
        <span>주문 상세</span> {count > 0 && <em>({count})</em>}
      </div>
    </section>
  );
}
`,
    );
    writeText(
      path.join(root, 'src/pages/Settings.html'),
      `<h2 data-fugue-scr="SCR-SET-001">환경 설정</h2>\n`,
    );

    // Screen specs
    writeText(
      path.join(root, 'specs/screens/scr-orders.md'),
      `# 화면 정의서

## Chapter 1. 주문 관리

> **이 장의 업무 흐름**: 담당자가 주문 목록을 조회하고 상세 내역을 검토하는 화면 흐름을 정리합니다.

### SCR-ORD-001
**주문 목록**

- **무슨 기능인가**: 승인 대기 중인 전체 주문 목록을 최신순으로 조회하고 검색 조건으로 필터링하는 기본 화면입니다. 담당자는 각 행에서 상세 화면으로 이동할 수 있습니다.

<details>
<summary>에이전트·개발자 정밀 계약</summary>

- **status**: \`DONE\`

</details>

### SCR-ORD-002
**주문 목록 › 주문 상세**

- **무슨 기능인가**: 선택한 주문의 품목, 금액, 요청자 정보를 한눈에 확인하고 승인 또는 반려를 결정하는 상세 화면입니다. 승인 결과는 즉시 목록에 반영됩니다.

<details>
<summary>에이전트·개발자 정밀 계약</summary>

- **status**: \`DONE\`

</details>

### SCR-ORD-003
**주문 목록 › 일괄 승인 모달**

- **무슨 기능인가**: 여러 건의 주문을 한 번에 선택해 일괄 승인하는 차기 예정 화면입니다. 현재 단계에서는 설계만 확정되어 코드 바인딩이 면제됩니다.

<details>
<summary>에이전트·개발자 정밀 계약</summary>

- **status**: \`PLANNED\`

</details>

### SCR-SET-001
**환경 설정**

- **무슨 기능인가**: 알림 수신 여부와 기본 표시 항목을 관리자가 직접 설정하는 화면입니다. 저장 즉시 다음 화면 로딩부터 설정이 적용됩니다.

<details>
<summary>에이전트·개발자 정밀 계약</summary>

- **status**: \`DONE\`

</details>
`,
    );

    // Requirement specs with valid [TopHeader] prefixes & 0 developer jargon
    writeText(
      path.join(root, 'specs/requirements/req-orders.md'),
      `# 요구사항 정의서

## Chapter 1. 주문 승인

> **이 장의 업무 흐름**: 주문 목록과 상세 화면에서 이루어지는 핵심 업무 요구사항을 정리합니다.

### REQ-ORD-001
**[주문 목록] 주문 단건 승인 처리**

- **무슨 기능인가**: 승인 권한을 가진 담당자가 대기 상태 주문을 선택해 단건 승인할 수 있습니다. 승인 완료된 주문은 확정 상태로 전환되어 감사 이력이 남습니다.

<details>
<summary>에이전트·개발자 정밀 계약</summary>

- **status**: \`CONFIRMED\`

</details>

### REQ-COM-001
**[공통] 세션 만료 재로그인 안내**

- **무슨 기능인가**: 일정 시간 활동이 없어 로그인 세션이 만료되면 사용자에게 안전한 재로그인 안내 화면을 표시합니다. 작업 중이던 입력 내용이 유실되지 않도록 경고를 제공합니다.

<details>
<summary>에이전트·개발자 정밀 계약</summary>

- **status**: \`CONFIRMED\`

</details>
`,
    );

    const lint = runReadabilityLint(fugueDir);
    assert.equal(lint.counts.R6, 0, JSON.stringify(lint.violations));
    assert.equal(lint.passed, true);

    // CLI `fugue audit --readability --json` also passes with R6 = 0
    const cliRun = spawnSync(process.execPath, [FUGUE_CLI, 'audit', '--readability', '--json'], {
      cwd: root,
      encoding: 'utf-8',
    });
    assert.equal(cliRun.status, 0, `CLI failed: ${cliRun.stdout} ${cliRun.stderr}`);
    const cliJson = JSON.parse(cliRun.stdout);
    assert.equal(cliJson.counts.R6, 0);
    assert.equal(cliJson.passed, true);
  } finally {
    cleanup(root);
  }
});

// =============================================
// R6-TC-2: FAIL - missing data-fugue-scr binding
// =============================================
test('R6-TC-2 (FAIL - missing binding): SCR-* without data-fugue-scr binding under ui_heading_parity: true fails R6', () => {
  const { root, fugueDir } = makeWorkspace('fugue-r6-missing-', {
    enabled: true,
    specs_dir: 'specs',
    ui_heading_parity: true,
  });
  try {
    writeText(
      path.join(root, 'specs/screens/scr-main.md'),
      `### SCR-MAIN-001
**대시보드**

- **무슨 기능인가**: 전체 프로젝트 진행 현황과 오늘 마감 업무를 한눈에 보여주는 첫 화면입니다. 요약 카드를 클릭하면 세부 목록으로 이동합니다.

<details>
<summary>계약</summary>

- **status**: \`DONE\`

</details>
`,
    );

    const lint = runReadabilityLint(fugueDir);
    assert.ok(lint.counts.R6 >= 1);
    assert.equal(lint.passed, false);
    assert.ok(
      lint.violations.some(
        (v) => v.rule === 'R6' && v.code === 'UI_HEADING_MISMATCH' && v.message.includes('SCR-MAIN-001'),
      ),
    );
  } finally {
    cleanup(root);
  }
});

// =============================================
// R6-TC-3: FAIL - UI header text mismatch
// =============================================
test('R6-TC-3 (FAIL - heading mismatch): UI header text diverging from SCR-* bold title & leaf title fails R6', () => {
  const { root, fugueDir } = makeWorkspace('fugue-r6-mismatch-', {
    enabled: true,
    specs_dir: 'specs',
    ui_heading_parity: true,
  });
  try {
    writeText(
      path.join(root, 'src/views/Billing.tsx'),
      `export function Billing() {
  return <h1 data-fugue-scr="SCR-BIL-001">청구 내역서</h1>;
}
`,
    );
    writeText(
      path.join(root, 'specs/screens/scr-billing.md'),
      `### SCR-BIL-001
**정산 관리 › 정산 상세**

- **무슨 기능인가**: 월별 정산 금액과 지급 예정일을 확인하는 상세 화면입니다. 담당자는 증빙 파일을 내려받을 수 있습니다.

<details>
<summary>계약</summary>

- **status**: \`DONE\`

</details>
`,
    );

    const lint = runReadabilityLint(fugueDir);
    assert.ok(lint.counts.R6 >= 1);
    assert.equal(lint.passed, false);
    assert.ok(
      lint.violations.some(
        (v) =>
          v.rule === 'R6' &&
          v.code === 'UI_HEADING_MISMATCH' &&
          v.message.includes('청구 내역서') &&
          v.message.includes('정산 상세'),
      ),
    );
  } finally {
    cleanup(root);
  }
});

// =============================================
// R6-TC-4: FAIL - REQ-* missing/invalid [TopHeader] prefix
// =============================================
test('R6-TC-4 (FAIL - REQ prefix): REQ-* missing [TopHeader] prefix or using unknown prefix fails R6', () => {
  const { root, fugueDir } = makeWorkspace('fugue-r6-prefix-', {
    enabled: true,
    specs_dir: 'specs',
    ui_heading_parity: true,
    allowed_req_prefixes: ['공통'],
  });
  try {
    writeText(
      path.join(root, 'src/views/Home.tsx'),
      `export const Home = () => <h1 data-fugue-scr="SCR-HOM-001">홈</h1>;\n`,
    );
    writeText(
      path.join(root, 'specs/screens/scr-home.md'),
      `### SCR-HOM-001
**홈**

- **무슨 기능인가**: 사용자가 로그인 직후 주요 지표와 공지를 확인하는 메인 화면입니다. 바로가기 버튼으로 핵심 업무에 진입합니다.

<details>
<summary>계약</summary>

- **status**: \`DONE\`

</details>
`,
    );
    writeText(
      path.join(root, 'specs/requirements/req-home.md'),
      `### REQ-HOM-001
**접두사 없는 요구사항 제목**

- **무슨 기능인가**: 메인 화면에 공지사항 목록을 보여주는 기능입니다. 중요 공지는 상단에 고정됩니다.

### REQ-HOM-002
**[미등록화면] 잘못된 접두사 제목**

- **무슨 기능인가**: 존재하지 않는 최상위 화면명을 접두사로 사용한 요구사항입니다. 린터가 이를 차단해야 합니다.
`,
    );

    const lint = runReadabilityLint(fugueDir);
    assert.equal(lint.counts.R6, 2);
    assert.equal(lint.passed, false);
    assert.ok(lint.violations.every((v) => v.rule === 'R6' && v.code === 'UI_HEADING_MISMATCH'));
  } finally {
    cleanup(root);
  }
});

// =============================================
// R6-TC-5: FAIL - Developer jargon & custom forbidden patterns in SCR/REQ bold titles
// =============================================
test('R6-TC-5 (FAIL - developer jargon): Developer jargon (YAML, postMessage, 403, SQLite, custom patterns) in SCR/REQ bold titles fails R6', () => {
  const { root, fugueDir } = makeWorkspace('fugue-r6-jargon-', {
    enabled: true,
    specs_dir: 'specs',
    ui_heading_parity: true,
    allowed_req_prefixes: ['보안'],
    forbidden_title_patterns: ['InternalToken'],
  });
  try {
    writeText(
      path.join(root, 'src/views/Sec.tsx'),
      `export const Sec = () => <h1 data-fugue-scr="SCR-SEC-001" data-fugue-heading="YAML 설정 postMessage 화면">보안</h1>;\n`,
    );
    writeText(
      path.join(root, 'specs/screens/scr-sec.md'),
      `### SCR-SEC-001
**YAML 설정 postMessage 화면**

- **무슨 기능인가**: 보안 정책을 확인하는 화면입니다. 제목에 개발자 은어가 포함되어 린터가 차단해야 합니다.

<details>
<summary>계약</summary>

- **status**: \`DONE\`

</details>
`,
    );
    writeText(
      path.join(root, 'specs/requirements/req-sec.md'),
      `### REQ-SEC-001
**[보안] SQLite 잠금 403 차단**

- **무슨 기능인가**: 비인가 요청이 들어왔을 때 안전하게 접근을 차단하는 기능입니다. 사용자에게는 권한 부족 안내를 보여줍니다.

### REQ-SEC-002
**[보안] InternalToken 재발급**

- **무슨 기능인가**: 사용자 세션이 만료되었을 때 새로운 인증 수단을 발급하는 기능입니다. 커스텀 금지 패턴 검증용입니다.
`,
    );

    const lint = runReadabilityLint(fugueDir);
    assert.ok(lint.counts.R6 >= 3, `Expected >= 3 R6 violations, got ${lint.counts.R6}`);
    assert.equal(lint.passed, false);
  } finally {
    cleanup(root);
  }
});

// =============================================
// R6-TC-6: Zero-regression & Opt-in legacy compatibility
// =============================================
test('R6-TC-6 (Zero regression & Opt-in): ui_heading_parity unset + 0 data-fugue-scr -> R6 = 0; legacy repo without okf.enabled skips R6', () => {
  // 1) okf.enabled: true, ui_heading_parity NOT set, 0 data-fugue-scr bindings -> R6 = 0
  const ws1 = makeWorkspace('fugue-r6-noreg-', {
    enabled: true,
    specs_dir: 'specs',
  });
  try {
    writeText(
      path.join(ws1.root, 'specs/screens/scr-a.md'),
      `### SCR-A-001
**주문 화면**

- **무슨 기능인가**: 주문을 확인하는 일반 화면입니다. 코드 바인딩이나 ui_heading_parity 설정이 없어도 기존 워크스페이스는 회귀 없이 통과합니다.
`,
    );
    writeText(
      path.join(ws1.root, 'specs/requirements/req-a.md'),
      `### REQ-A-001
**접두사 없는 기존 요구사항**

- **무슨 기능인가**: 기존 v0.11.0 저장소의 요구사항 형식입니다. ui_heading_parity가 꺼져 있으므로 R6 위반이 발생하지 않습니다.
`,
    );
    const lint1 = runReadabilityLint(ws1.fugueDir);
    assert.equal(lint1.counts.R6, 0);
    assert.equal(lint1.passed, true);
  } finally {
    cleanup(ws1.root);
  }

  // 2) Legacy repo without okf section -> audit --gate skips R1~R6 completely
  const ws2 = makeWorkspace('fugue-r6-legacy-', null);
  try {
    writeText(
      path.join(ws2.root, 'src/Page.tsx'),
      `export const Page = () => <h1 data-fugue-scr="SCR-LEG-001">다른 제목</h1>;\n`,
    );
    writeText(
      path.join(ws2.root, 'specs/screens/scr-leg.md'),
      `### SCR-LEG-001
**원래 제목**

- **무슨 기능인가**: 레거시 저장소에 놓인 문서입니다. okf.enabled가 켜지지 않았으므로 R6 게이트는 작동하지 않습니다.
`,
    );
    const lint2 = runReadabilityLint(ws2.fugueDir);
    assert.equal(lint2.counts.R6, 0);
  } finally {
    cleanup(ws2.root);
  }
});
