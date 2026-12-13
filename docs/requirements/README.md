# fugue Requirements

요구사항을 도메인별로 분리하여 관리합니다.

## 설계 원칙

1. **SLM이 처리할 수 있을 만큼 경량화** — 도메인당 10~15건 이내. 넘으면 쪼갠다.
2. **업무매뉴얼을 명확히** — 각 REQ는 원자적 단일 책임과 검증 가능한 수용 기준(Acceptance)을 가진다.
3. **사람+에이전트 공용 2층 서술 구조(Dual-Layer)** — 모든 정본 문서(`REQ · PG · SCR · TC` 및 매트릭스)는 상단에 비개발자도 술술 읽는 업무 여정 요약·`무슨 기능인가` 평문 시나리오·`[ID: 한글 기능명]` 병기 링크를 두고, 기계용 추적 메타데이터(DTO·DB·`file#symbol`)는 하단 계약 표 또는 `<details>` 블록으로 분리한다. (기존 `decompose.ts` 50~150자 단문 1줄 제한은 폐지)
4. **문서가 커지면 구조화해서 쪼개기** — 89건을 한 덩어리로 던지지 않는다.
5. **무리해서 SLM 쓰지 않는다** — 퍼포먼스 유지가 목적. 고수준 판단은 LLM.
6. **100% Standalone 코어 엔진(`git` 모델) & 단방향 의존 불변식 (`Upper Client ──▶ Fugue`, `Fugue ──✕──▶ 외부 웹 앱`)** — Fugue는 외부 웹 앱·오케스트레이터의 존재를 모르는 100% Standalone CLI/CI 불변 엔진이다. 로컬 터미널(TTY/Git 서명)만으로 모든 게이트와 업서트가 단독 동작하며, 조직별 결재 게이트·제외 경로·추적표 내보내기 템플릿은 `.fugue/config.yaml` 및 플러그인 템플릿을 통해 상위 클라이언트나 프로젝트가 단방향으로 주입한다. Fugue 코어 내 특정 웹 앱 종속 규칙·명칭은 0건을 유지한다.

### 모델 선택 기준

| 작업 유형 | SLM | LLM | 코드만 | 이유 |
|----------|-----|-----|--------|------|
| REQ 10건 이하 분해 | O | | | 경량, 구조화된 입력 |
| REQ 30건+ 분해 | | O | | 컨텍스트 부족 |
| 기획문서 품질 검증 | | O | | 의미론적 판단 필요 |
| 코드→REQ 역설계 (파일 3-5개) | O | | | 배치로 쪼갠 단위 |
| 아키텍처 분석 (전체 구조) | | O | | 고수준 판단 |
| 감사 (파일 기반 매핑) | | | O | SLM도 불필요 |
| 상태 조회/리포트 | | | O | 순수 데이터 처리 |

### 요청자-작업자 분리

요청자와 작업자는 **다른 PC에서 작업**할 수 있다. `.fugue/`가 git에 커밋되면 양쪽에서 공유.

```
요청자 PC: fugue task new → git push
작업자 PC: git pull → fugue task show → 개발 → fugue task done → git push
요청자 PC: git pull → fugue task report 확인
```

## 도메인 목록

| # | Domain | File | Items | Task |
|---|--------|------|-------|------|
| 1 | Core Identity | 01-core-identity.md | 7 | TASK-001 |
| 2 | Snapshot & Reverse | 02-snapshot-reverse.md | 17 | TASK-002 |
| 3 | Plan & Forward | 03-plan-forward.md | 9 | TASK-003 |
| 4 | Agent Governance | 04-agent-governance.md | 9 | TASK-004 |
| 5 | Model Management | 05-model-management.md | 14 | TASK-005 |
| 6 | Task Workflow | 06-task-workflow.md | 12 | TASK-006 |
| 7 | Deliverables & Audit | 07-deliverables-audit.md | 8 | TASK-007 |
| 8 | Reporting & Notifications | 08-reporting-notifications.md | 7 | TASK-008 |
| 9 | Infra & MCP | 09-infra-mcp.md | 6 | TASK-009 |
| 10 | PMO Methodology Integration | 10-pmo-methodology.md | 20 | TASK-010 |
| 11 | Traceability & Progressive Detail | 11-traceability-and-change-mgmt.md | 18+ | TASK-011 |
| 12 | OKF 4-Pillar Closed-Loop & Dual-Layer | 12-okf-4pillar-closedloop-and-dual-layer.md | 14 | CONFIRMED (Phase 0) |
