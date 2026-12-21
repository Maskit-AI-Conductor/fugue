# 12. OKF 4대 정본 폐루프 엔진 & 사람+에이전트 공용 2층 서술 구조 (Dual-Layer)

> **작성일**: 2026-12-13 (v2.1 Phase 0 최종 확정 — 14개 REQ `CONFIRMED`)  
> **작성자**: `fugue-pm` (Platform PM)  
> **승인 근거**: CEO Phase 0~5 마스터 실행 계획 최종 승인 (`2026-12-13`) · `HO-20261213-PMSPM-FUGUEPM-BTW-CLOSEDLOOP-DUALLAYER` · `HO-20261213-PMSPM-FUGUEPM-UNIDIRECTIONAL-DECOUPLING`  
> **적용 범위**: Fugue 플랫폼 코어 (1인 개발 CLI 레포, CI 파이프라인, 멀티에이전트 저장소, 선택적 상위 웹 오케스트레이터 전 환경 공통)  
> **규약 원칙**: **100% Standalone 단방향 엔진 (`git` 모델)** · **100% 무-LLM 결정론 코어** · **`okf.enabled: true` Opt-in 하위호환** · **순수 ASCII H3 앵커 (`### REQ-XXX-001`)** · **본 문서 자체가 사람+에이전트 공용 2층 서술 구조의 표준 표본**

---

## 12.0 배경과 아키텍처 대원칙 — 단방향 Standalone 엔진 (`git` 모델), Opt-in 하위호환, AI 두뇌 경계

요구사항과 설계·코드·테스트를 하나로 묶어 관리하려다 보면 두 가지 구조적 함정에 빠지기 쉽습니다. 첫째, 상위 웹 앱이나 특정 조직의 결재 절차가 코어 엔진 안으로 역주입되면, 엔진이 특정 웹 UI 없이는 돌아가지 않는 종속 구조로 굳어지고 반대로 웹 앱은 엔진을 복제한 이중 두뇌를 만들게 됩니다. 둘째, 현행 Fugue의 분해 프롬프트(`src/prompts/decompose.ts:13-18`)가 요구사항 설명을 **"50~150자 단문 1줄"**로 묶고, 매트릭스 컴파일러(`src/core/matrix.ts:321-340`)가 암호 같은 ID만 늘어놓은 평면 벽돌 표를 출력하다 보니 **에이전트만 읽고 사람은 도저히 읽지 못하는 문서**가 양산되었습니다.

이 문제를 뿌리부터 해결하기 위해 본 명세는 다섯 가지 불변 원칙을 Fugue 코어 표준으로 확정합니다.

1. **100% Standalone 코어 엔진(`git` 모델) ↔ 선택적 상위 클라이언트 단방향 의존 (`Upper Client ──▶ Fugue`, `Fugue ──✕──▶ Upper Client`)**:
   - `git`이 `GitHub`의 존재를 전혀 모른 채 로컬 터미널과 CI에서 100% 단독 작동하듯, Fugue는 **외부 웹 앱·오케스트레이터의 존재를 모르는 100% Standalone CLI/CI 불변 엔진**입니다.
   - 1인 개발 레포나 CLI 전용 저장소에서도 외부 웹 앱 없이 `fugue confirm`, `fugue impact`, `fugue upsert`, `fugue verify`, `fugue gate`가 100% 단독 동작해야 합니다.
   - **단방향 의존 불변식**: Fugue 코어(`src/`, 기본 스키마, 기본 프롬프트, 기본 린트)에는 특정 외부 웹 앱의 제품명, 특정 조직의 결재 단계명·역할명, 특정 프로젝트 전용 디렉토리명, 특정 조직 고정 엑셀 양식이 **0건**이어야 합니다. 조직별 결재 게이트·트랙 프로필·제외 경로·내보내기 양식은 모두 프로젝트의 `.fugue/config.yaml`과 플러그인 템플릿을 통해 단방향으로 주입합니다.
2. **36개 레거시 리포 100% 하위호환 (`okf.enabled: true` Opt-in)**:
   - `.fugue/config.yaml`에 `okf.enabled: true`가 명시된 프로젝트에서만 4-Pillar OKF(`REQ·PG·SCR·TC`) 파싱·업서트 및 가독성(`R1~R4` + H3 ASCII 앵커) 하드 게이트가 활성화됩니다.
   - `okf:` 섹션이 없는 기존 36개 `.fugue` 저장소(예: `kstage`, `g2b-monitor`, `maskit` 등)는 `v0.10.0` 동작을 100% 그대로 유지하며 어떠한 파괴적 게이트 실패도 발생하지 않습니다.
3. **Single Write Primary & Derived Read-Only Cache**:
   - `okf.enabled: true`일 때 `specs/` 하위의 OKF v0.1 Dual-Layer Markdown이 **단일 쓰기 정본(Single Write Primary)**입니다.
   - `.fugue/graph-cache.json`은 `fugue graph index`로 언제든 결정론적으로 재생성되는 **읽기 전용 파생 캐시**이며, 정본으로 직접 수정하거나 진실의 원천으로 취급하지 않습니다.
4. **사람+에이전트 공용 2층 서술 구조(Dual-Layer) & 순수 ASCII H3 앵커**:
   - 모든 엔티티 헤딩은 **순수 ASCII `### <ENTITY-ID>`**(예: `### REQ-CORE-008`)를 사용하고 바로 다음 줄에 **`**<한글 제목>**`**을 배치해 모든 마크다운 파서에서 결정론적 `#req-core-008` 앵커를 보장합니다.
   - 본문 상단 **Layer 1**(평문 업무 여정 요약 + `무슨 기능인가` 2~3문장 + `[ID: 한글 기능명](#id)` 병기 링크)과 하단 **Layer 2**(벤더 중립 표준 GFM + HTML5 `<details>` 정밀 계약)를 엄격히 분리하며, `fugue upsert --packet`은 Layer 2(`<details>...</details>`) 내부만 외과적(Surgical)으로 패치해 Layer 1 사람용 산문을 100% 바이트 단위 보존합니다.
5. **AI 두뇌 경계 (100% 무-LLM 결정론 엔진 vs 외부 LLM 판단 영역)**:

| 영역 | 담당 주체 | 책임 범위 | 실행 특성 |
|---|---|---|---|
| **정본 인덱싱·추적·게이트·업서트·내보내기** | **Fugue 코어 엔진** (`graph`, `impact`, `verify`, `upsert`, `export`, `audit`) | 4축 그래프 인덱싱, 역방향 정책·영향도 추출, 인간 서명·해시 검증(`403`/`409`), Surgical `<details>` 업서트, 템플릿 내보내기, 허수·가독성 린트 | **100% 무-LLM 결정론** (로컬 파일 I/O, 동일 입력 = 동일 출력, 네트워크 무의존) |
| **의미 판단·기획·생성·구현** | **외부 오케스트레이터 / 클라이언트 / 코딩 에이전트** | 신규 요청과 기존 정책 간 의미론적 논리 모순 판정, UI 시안·와이어프레임 생성, 도메인 엣지케이스 도출 및 코드·테스트 작성, 사람용 산문 초안 작성 | **LLM 추론·생성 영역** (단, 최종 쓰기·승인·게이트 통과는 반드시 Fugue 결정론 엔진과 인간 서명 경유) |

> ※ 참고: `fugue plan decompose`(`REQ-DCMP-005`) 등 선택적 초안 분해 프롬프트는 기획 문서를 초안으로 변환하는 보조 CLI이며, 코어 엔진(`graph`/`impact`/`verify`/`upsert`/`export`/`audit`)은 100% 무-LLM 결정론을 유지합니다.

### 한눈에 보는 6개 장 · 14개 요구사항 지도 (`CONFIRMED`)

| 장 | 업무 여정(Chapter) | 연결 요구사항 (`[ID: 한글 기능명]`) | 핵심 게이트 |
|---|---|---|---|
| **12.1** | OKF 4대 정본(`REQ·PG·SCR·TC`) 등록, Opt-in 하위호환 및 그래프 캐시 | [REQ-CORE-008: OKF v0.1 4대 정본 스키마 및 PG-* 1급 엔티티 모델](#req-core-008), [REQ-TRAC-019: OKF v0.1 마크다운 그래프 파서·인덱서 및 CLI/MCP 쿼리](#req-trac-019) | Opt-in 호환 + 4축 참조 무결성 |
| **12.2** | 신규 변경 진입 전 기존 정책·영향도 결정론적 추출 | [REQ-TRAC-020: fugue impact 역방향 영향도·연관 정책·잠금 액션 추출](#req-trac-020) | 무-LLM 결정론적 정책 추출 |
| **12.3** | Standalone 인간 인증 · Pluggable 게이트 정책 · 코어 순결성 | [REQ-AGNT-014: Standalone 기본(TTY/Git 서명) + Pluggable 게이트 정책 인간 서명 검증](#req-agnt-014), [REQ-AGNT-015: 미서명 상태 전이 및 MCP 직접 SSOT 변경 403 하드웨어 잠금](#req-agnt-015), [REQ-AGNT-016: 코어 소스코드 내 특정 외부 웹 앱 종속 하드코딩 숙청 및 CI 순결성 게이트](#req-agnt-016) | `403 HUMAN_SIGNATURE_REQUIRED` + 코어 오염 0건 |
| **12.4** | 작업 완료 후 Surgical 업서트(`--evidence-only`/`409`/3-Track) & 교체형 내보내기 | [REQ-TRAC-021: 작업 완료 후 OKF 4축 Surgical 원자 업서트, 3-Track 및 개정 Diff 기록](#req-trac-021), [REQ-DLVR-009: 교체형 추적표 내보내기 템플릿 엔진 및 비코드·제외 경로 허수 차단](#req-dlvr-009) | Layer 1 바이트 보존 + `409 STALE_EVIDENCE` |
| **12.5** | 엣지케이스·직렬 해피패스 실존 테스트 코드 검증 | [REQ-VRFY-004: 도메인 엣지케이스 + 직렬 해피패스 E2E 실존 테스트 코드·증적 게이트](#req-vrfy-004), [REQ-VRFY-005: 상투어 문자열 TC 및 빈·제외경로 code_refs 완료 위장 Gate FAIL 강제](#req-vrfy-005) | 실심볼·실실행 증적 필수 |
| **12.6** | 사람도 읽고 에이전트도 코딩하는 2층 서술 표준 & 순수 ASCII 앵커 & UI 헤더 정합성 | [REQ-DCMP-005: decompose.ts 50~150자 단문 제한 폐지 및 사람용 서사 필수 생성](#req-dcmp-005), [REQ-DCMP-006: ID: 한글 기능명 병기 링크 규칙 및 암호 단독 링크 금지 강제](#req-dcmp-006), [REQ-PDET-013: matrix.ts 업무 여정 단위 2층 서술 컴파일러, 순수 ASCII H3 앵커 및 표준 GFM details 분리](#req-pdet-013), [REQ-PDET-014: fugue audit 사람 가독성·H3 앵커 린터 및 Opt-in Gate FAIL](#req-pdet-014), [REQ-PDET-015: fugue audit R6 화면 정의서·요구사항 제목 ↔ 실제 UI 헤더 1:1 정합성 하드 게이트](#req-pdet-015) | 가독성·앵커·UI 정합성 PASS |

---

## 12.1 OKF v0.1 4대 정본(`REQ · PG · SCR · TC`) 스키마·파서·인덱서

> **이 장의 업무 흐름**: 기획자와 개발팀이 만든 요구사항(`REQ`), 프로그램·API 정의서(`PG`), 화면 정의서(`SCR`), 테스트케이스(`TC`)는 그동안 프로젝트마다 흩어진 폴더와 제각각인 포맷으로 관리되어 왔습니다. `.fugue/config.yaml`에서 `okf.enabled: true`로 옵트인한 프로젝트는 `specs/` OKF v0.1 Dual-Layer Markdown을 단일 쓰기 정본(Single Write Primary)으로 삼고, Fugue가 이를 파싱해 `.fugue/graph-cache.json` 읽기 전용 캐시와 CLI/MCP JSON을 제공함으로써 모든 클라이언트와 에이전트가 단 하나의 4축 그래프를 탐색할 수 있습니다. `okf:` 설정이 없는 기존 36개 레거시 저장소는 `v0.10.0` 동작을 100% 그대로 유지합니다.

### REQ-CORE-008
**OKF v0.1 4대 정본 스키마, PG-* 1급 엔티티 모델 및 `okf.enabled: true` Opt-in 하위호환**

- **무슨 기능인가 (기획 배경 & 사용자 시나리오)**:  
  지금까지 Fugue는 요구사항(`REQ`), 소스 코드, 테스트 3가지만 연결했기 때문에 실제 현업 설계의 허리인 **프로그램·API·DB 정의서(`PG-*`)**가 매트릭스에서 빠져 있었습니다. 이제 Fugue 코어 데이터 모델에 `PG-*`를 `REQ · SCR · TC`와 동등한 1급 엔티티로 공식 등록하고 `specs/` OKF v0.1 Dual-Layer Markdown을 단일 쓰기 정본(Single Write Primary)으로 지정합니다. 동시에 기존 36개 `.fugue` 레거시 저장소가 깨지지 않도록 `.fugue/config.yaml`의 `okf.enabled: true` 옵트인 플래그가 켜진 저장소에만 4-Pillar OKF 규칙을 적용합니다.
- **연결 구조**: 상위 원칙 [12.0 단방향 Standalone 엔진](#120-배경과-아키텍처-대원칙--단방향-standalone-엔진-git-모델-opt-in-하위호환-ai-두뇌-경계) → 하위 파서 [REQ-TRAC-019: OKF v0.1 마크다운 그래프 파서·인덱서 및 CLI/MCP 쿼리](#req-trac-019) → 완료 업서트 [REQ-TRAC-021: 작업 완료 후 OKF 4축 Surgical 원자 업서트, 3-Track 및 개정 Diff 기록](#req-trac-021)
- **수용 기준 (Acceptance)**:
  1. Fugue 코어 스키마가 4대 정본 엔티티(`REQ-*`, `PG-*`, `SCR-*`, `TC-*`)와 그 사이의 양방향 링크(`REQ ↔ PG ↔ SCR ↔ TC`, `PG → DB/API/CodeSymbol`, `TC → TestSymbol`)를 1급 타입으로 정의한다.
  2. `PG-*` 엔티티는 최소 `id`, `title`, `summary_human`(사람용 2~3문장 설명), `kind`(api/service/batch/ddl/lock 등), `endpoints_or_symbols`, `tables`, `linked_reqs`, `linked_scrs`, `linked_tcs`, `code_refs`를 수용한다.
  3. **Opt-in 하위호환**: `.fugue/config.yaml`에서 `okf.enabled: true`일 때만 4-Pillar OKF 및 가독성(`R1~R4`) 하드 게이트가 활성화되며, `okf:` 섹션이 없는 기존 36개 `.fugue` 리포(`kstage`, `g2b-monitor`, `maskit` 등)는 `v0.10.0` 동작을 100% 그대로 유지한다.
  4. **Single Write Primary**: `okf.enabled: true` 시 `specs/` OKF v0.1 Dual-Layer Markdown이 단일 쓰기 정본이며, `.fugue/graph-cache.json`은 `fugue graph index`로 재생성되는 읽기 전용 파생 캐시로 명확히 분리된다.

<details>
<summary>에이전트·개발자 정밀 계약 (스키마 · Opt-in 설정 · Primary/Cache 경계)</summary>

- **대상 영역**: `src/core/schema-v3.ts`, `src/core/project.ts` (구현 에이전트 범위; 본 문서는 계약만 명시)
- **`.fugue/config.yaml` Opt-in 확장 계약**:
  ```yaml
  okf:
    enabled: true                # false 또는 섹션 미존재 시 v0.10.0 100% 하위호환 유지
    root: specs                  # 단일 쓰기 정본(Single Write Primary) 루트
    cache_path: .fugue/graph-cache.json  # 읽기 전용 파생 캐시 (직접 수정 금지)
    pillars:
      matrix: matrix/master-rtm.md
      requirements: requirements/req-*.md
      programs: programs/pg-*.md
      screens: screens/scr-*.md
      testcases: testcases/tc-*.md
  ```
- **엔티티 ID 정규식**:
  - `REQ`: `^REQ-[A-Z0-9]+-\d{3,}$`
  - `PG`: `^PG-[A-Z0-9]+-\d{3,}$`
  - `SCR`: `^SCR-[A-Z0-9]+-\d{3,}$`
  - `TC`: `^TC-(?:[A-Z0-9]+-\d{3,}|E2E-\d{3,})$`
- **불변 규칙**: ID 재사용 금지, 폐기 시 `status: DEPRECATED` 유지.

</details>

---

### REQ-TRAC-019
**OKF v0.1 마크다운 지식 번들 4축 그래프 파서·인덱서, 읽기 전용 캐시 및 CLI/MCP 쿼리**

- **무슨 기능인가 (기획 배경 & 사용자 시나리오)**:  
  상위 클라이언트나 여러 개발 에이전트가 4대 정본 문서를 각자 정규식으로 뜯어 읽으면 파싱 규칙이 어긋나고 숫자 불일치가 반복됩니다. Fugue가 `specs/` OKF v0.1 마크다운 정본을 직접 파싱해 읽기 전용 파생 캐시(`.fugue/graph-cache.json`)를 생성하고 CLI와 MCP로 똑같은 표준 JSON을 내려주면, 로컬 개발자든 CI 스크립트든 외부 오케스트레이터든 단 한 번의 무-LLM 조회로 `요구사항 → 프로그램 → 화면 → 테스트` 전체 연결 고리를 정확하게 따라갈 수 있습니다.
- **연결 구조**: 스키마 정의 [REQ-CORE-008: OKF v0.1 4대 정본 스키마 및 PG-* 1급 엔티티 모델](#req-core-008) → 역방향 추출 [REQ-TRAC-020: fugue impact 역방향 영향도·연관 정책·잠금 액션 추출](#req-trac-020)
- **수용 기준 (Acceptance)**:
  1. `specs/` OKF v0.1 마크다운 번들(`matrix/master-rtm.md`, `requirements/req-*.md`, `programs/pg-*.md`, `screens/scr-*.md`, `testcases/tc-*.md`)의 YAML frontmatter, 순수 ASCII H3 앵커(`### <ENTITY-ID>` → `#entity-id`), 마크다운 링크(`[ID: 한글 기능명](path#anchor)` 포함)를 결정론적으로 파싱해 4축 인접 그래프를 생성한다.
  2. `fugue graph index` 실행 시 파싱 결과를 읽기 전용 파생 캐시(`.fugue/graph-cache.json`, 원본 파일 SHA-256 해시 포함)로 원자 기록하며, 캐시 삭제·손상 시 `specs/` 정본에서 100% 동일하게 재생성된다.
  3. 깨진 앵커·미존재 엔티티 링크·고아(orphan) 엔티티를 인덱싱 단계에서 즉시 탐지해 오류 목록으로 보고한다.
  4. CLI(`fugue graph index` / `fugue graph show <ENTITY-ID> --json`) 및 동등한 MCP 도구(`fugue_graph_query`)를 통해 특정 `REQ/PG/SCR/TC` ID 기준 N-hop 연결 그래프(상위/하위 엔티티 + 사람용 요약 + 코드/테스트 참조)를 100% 무-LLM·결정론적 정렬(ID 사전순) JSON으로 반환한다.

<details>
<summary>에이전트·개발자 정밀 계약 (CLI · MCP · 읽기 전용 캐시 스키마)</summary>

- **CLI 인터페이스**:
  - `fugue graph index [--okf-root <dir>] [--json]`
  - `fugue graph show <ENTITY-ID> [--depth 1|2|all] [--json]`
- **MCP 도구**: `fugue_graph_query` (100% 무-LLM 로컬 파일 I/O 전용)
- **`.fugue/graph-cache.json` 계약**: `read_only_derived_cache: true`, `generated_at`, `source_hashes: Record<path, sha256>`, `nodes`, `edges`, `integrity: { broken_links, orphan_ids }`.
- **반환 JSON 필수 키**:
  ```json
  {
    "schema_version": "okf-4pillar/v1",
    "entity": { "id": "REQ-CORE-008", "pillar": "REQ", "title": "...", "summary_human": "..." },
    "neighbors": {
      "reqs": [], "programs": [], "screens": [], "testcases": []
    },
    "integrity": { "broken_links": [], "orphan_ids": [] }
  }
  ```

</details>

---

## 12.2 역방향 영향도·정책 추출 (`fugue impact`) — 변경 전 논리 위배 검사용

> **이 장의 업무 흐름**: 새로운 요구사항이나 화면·코드 변경을 시작하기 전에, 기존에 합의된 업무 규칙이나 잠긴 UI 액션을 모르고 덮어쓰면 시스템 전체의 일관성이 무너집니다. CLI 사용자, CI 프리체크, AI 코드 리뷰어, 또는 선택적 외부 워크플로우 클라이언트가 추측에 의존하지 않도록, Fugue가 100% 무-LLM 정적 그래프 순회로 변경 대상 화면·프로그램·DB 테이블·파일 경로에 **연결된 기존 요구사항(`REQ-*`), 정책(`POL-*`), 불변식, 잠긴 UI 액션을 결정론적으로 추출해 넘겨주는 단계**입니다.

### REQ-TRAC-020
**`fugue impact` 역방향 영향도·연관 정책(`POL-*`)·잠금 액션 결정론적 추출**

- **무슨 기능인가 (기획 배경 & 사용자 시나리오)**:  
  현행 `src/commands/impact.ts`는 파일·화면·상위 REQ 기준으로 연결된 `reqs`, `tasks`, `unknowns` 목록은 찾아주지만, **연관된 프로그램(`PG-*`)·DB 테이블·정책 규칙(`POL-*`)·불변식(invariant)·잠긴 UI 액션(`locked_ui_actions`)**을 한 번에 구조화해 넘겨주지 못합니다. `fugue impact`가 이 역방향 근거 패킷을 100% 무-LLM 결정론적으로 추출해 주면, 로컬 CLI 개발자나 CI 파이프라인, 혹은 상위 AI 논리 검증기가 "이 변경이 기존 정책 X와 왜 충돌하는지"를 근거와 함께 즉시 판정하고 착수를 통제할 수 있습니다.
- **연결 구조**: 입력 그래프 [REQ-TRAC-019: OKF v0.1 마크다운 그래프 파서·인덱서 및 CLI/MCP 쿼리](#req-trac-019) → 다음 관문 [REQ-AGNT-014: Standalone 기본(TTY/Git 서명) + Pluggable 게이트 정책 인간 서명 검증](#req-agnt-014)
- **수용 기준 (Acceptance)**:
  1. `fugue impact` CLI 및 `fugue_impact` MCP 도구가 `SCR-*`, `PG-*`, `REQ-*`, DB 테이블명(`table:<name>`), 파일 경로 또는 `file#symbol`을 입력 타깃(단일·복수)으로 수용한다.
  2. 출력 JSON에 기존 `reqs`·`tasks`·`unknowns`에 더해 `programs`(`PG-*`), `screens`(`SCR-*`), `policies`(`POL-*` 및 `policy_ref` 원문 핵심 규칙), `invariants`(불변식 목록), `locked_ui_actions`(잠금 사유·연결 태스크 포함)를 결정론적으로 포함한다.
  3. 각 추출 항목은 사람도 바로 읽을 수 있도록 `id`와 `title`(한글 기능명), `summary_human` 및 `matched_by`(어느 경로로 연결되었는지)를 함께 반환한다.
  4. LLM이나 외부 서버를 호출하지 않는 순수 정적 그래프 순회로 동작하며, 존재하지 않는 타깃이더라도 크래시 없이 빈 결과와 `warnings`를 반환한다.

<details>
<summary>에이전트·개발자 정밀 계약 (CLI · MCP · 확장 JSON 스키마)</summary>

- **현행 코드 기준점**: `src/commands/impact.ts` (`ImpactAnalysisResult`), `src/mcp/tools.ts` (`fugue_impact`)
- **CLI 확장**:
  - `fugue impact <target...> [--kind scr|pg|table|file|req|auto] [--include-policies] [--json]`
- **확장 반환 스키마**:
  ```json
  {
    "targets": ["SCR-ORDER-001", "table:approval_steps"],
    "summary": {
      "reqs_count": 4, "programs_count": 2, "policies_count": 3,
      "invariants_count": 5, "locked_ui_actions_count": 2, "unresolved_unknowns_count": 1
    },
    "reqs": [{ "id": "REQ-ORDER-003", "title": "...", "summary_human": "...", "matched_by": ["PG-ORDER-001"] }],
    "programs": [{ "id": "PG-ORDER-001", "title": "...", "tables": ["approval_steps"] }],
    "policies": [{ "id": "POL-AUTH-001", "title": "...", "rules": ["..."], "source_path": "..." }],
    "invariants": [{ "id": "INV-001", "rule": "...", "owner_req": "REQ-ORDER-003" }],
    "locked_ui_actions": [{ "screen_id": "SCR-ORDER-001", "action": "...", "reason": "...", "task_id": "..." }],
    "tasks": [],
    "unknowns": []
  }
  ```

</details>

---

## 12.3 Standalone 인간 인증 · Pluggable 게이트 정책 · 코어 순결성

> **이 장의 업무 흐름**: AI 에이전트가 혼자 승인 도장을 찍고 정본을 바꿔버리는 일은 원천 차단해야 하지만, 그렇다고 해서 Fugue 코어 안에 특정 회사의 결재 단계나 웹 앱 조직도를 하드코딩해서는 안 됩니다. 기본 Standalone 모드에서는 **로컬 터미널 대화형 TTY 승인(`cli-tty`)이나 Git/GPG/SSH 키 서명(`git-signature`)만으로 100% 단독 동작**하고, 다단계 결재나 복수 인원 교차서명이 필요한 조직만 `.fugue/config.yaml`의 **`governance.gates` 및 `governance.tracks` 플러그인 정책**을 선언해 주입하는 2단 범용 인증 모델을 채택합니다. 동시에 기존 Fugue 소스코드에 남아 있는 특정 외부 웹 앱 종속 하드코딩을 전량 제거합니다.

### REQ-AGNT-014
**Standalone 기본(`cli-tty`/`git-signature`) + Pluggable 게이트 정책(`.fugue/config.yaml`) 인간 서명 검증**

- **무슨 기능인가 (기획 배경 & 사용자 시나리오)**:  
  1인 개발 저장소에서는 개발자가 로컬 터미널에서 직접 확인(`cli-tty`)하거나 Git 서명(`git-signature`)을 남기는 것만으로 충분하지만, 규모가 큰 팀이나 외부 웹 오케스트레이터를 붙인 프로젝트에서는 2인 이상 교차서명이나 외부 서명 공급자의 검증 토큰이 필요할 수 있습니다. Fugue는 **별도 설정이 없으면(0-Config) 로컬 TTY·Git 서명만으로 즉시 단독 동작**하고, 프로젝트가 `.fugue/config.yaml`에 임의의 게이트 체크포인트와 서명자 수·역할·검증기를 선언하면 동일한 범용 엔진이 암호학적 서명·대상 해시 일치·중복 서명자 차단을 수행하도록 설계합니다.
- **연결 구조**: 영향도 확인 [REQ-TRAC-020: fugue impact 역방향 영향도·연관 정책·잠금 액션 추출](#req-trac-020) → 하드웨어 잠금 [REQ-AGNT-015: 미서명 상태 전이 및 MCP 직접 SSOT 변경 403 하드웨어 잠금](#req-agnt-015) → 코어 정화 [REQ-AGNT-016: 코어 소스코드 내 특정 외부 웹 앱 종속 하드코딩 숙청 및 CI 순결성 게이트](#req-agnt-016)
- **수용 기준 (Acceptance)**:
  1. **기본 Standalone 모드 (0-Config)**: `.fugue/config.yaml`에 `governance.gates`가 없어도 로컬 터미널 대화형 승인(`cli-tty`, `process.stdin.isTTY === true` 검증) 또는 Git/GPG/SSH 키 서명(`git-signature`)만으로 `fugue confirm`·`fugue upsert`·`fugue gate`가 외부 웹 앱 없이 100% 단독 동작한다.
  2. **확장 Pluggable Gate Policy**: 프로젝트가 `.fugue/config.yaml`의 `governance.gates[]`에 임의의 게이트(`gate_id`, `applies_to`, `requires_gates?`, `min_distinct_signers: 1..N`, `required_roles?: string[]`, `verifier: 'cli-tty' | 'git-signature' | 'external-ed25519-hmac'`, `public_key_env?`)를 선언할 수 있으며, 코어에는 특정 조직의 고정 단계명이나 직책명이 하드코딩되지 않는다.
  3. 범용 서명 토큰은 최소 `gate_id`, `signer_id`, `signer_role?`, `channel`(`cli-tty` | `git-signature` | `external-attestation`), `signed_at`(ISO-8601), `artifact_sha256`, `signature`를 포함하며, 검증기가 서명 무결성·대상 해시 일치·필수 역할 충족 여부를 결정론적으로 확인한다.
  4. `min_distinct_signers >= 2`가 설정된 게이트에서 동일 `signer_id`가 중복 서명을 제출하면 **`403 DUPLICATE_SIGNER`**로 거부하며, 선행 게이트(`requires_gates`)가 미충족된 경우 **`409 PREREQUISITE_GATE_MISSING`**을 반환한다.
  5. 검증 통과된 서명 레코드는 변조 감지 해시 체인과 함께 `.fugue/signatures/` 원장에 append-only로 기록된다.

<details>
<summary>에이전트·개발자 정밀 계약 (Pluggable governance.gates 스키마 · 검증 오류 코드)</summary>

- **`.fugue/config.yaml` Pluggable Gate Policy 예시 (선택 — 미설정 시 기본 `cli-tty`/`git-signature` 1인 승인)**:
  ```yaml
  governance:
    default_verifier: cli-tty   # cli-tty | git-signature | external-ed25519-hmac
    gates:
      - gate_id: spec-confirm
        applies_to: [confirm]
        min_distinct_signers: 1
        verifier: cli-tty
      - gate_id: design-cross-sign
        applies_to: [start-task]
        min_distinct_signers: 2
        required_roles: [lead-a, lead-b]
        verifier: external-ed25519-hmac
        public_key_env: FUGUE_ATTESTATION_PUBKEY
      - gate_id: release-accept
        applies_to: [upsert-ssot]
        requires_gates: [spec-confirm, design-cross-sign]
        min_distinct_signers: 1
        verifier: git-signature
  ```
- **검증 실패 코드**: `400 SIGNATURE_HASH_MISMATCH`, `403 INSUFFICIENT_SIGNER_ROLE`, `403 DUPLICATE_SIGNER`, `403 HUMAN_SIGNATURE_REQUIRED`, `409 PREREQUISITE_GATE_MISSING`.

</details>

---

### REQ-AGNT-015
**미서명 상태 전이 및 MCP 직접 SSOT 변경 `403 HUMAN_SIGNATURE_REQUIRED` 중립 잠금**

- **무슨 기능인가 (기획 배경 & 사용자 시나리오)**:  
  사람 승인이 필요하다는 규칙을 안내 문구로만 적어 두면 급한 에이전트가 MCP 도구를 직접 호출해 요구사항을 확정하거나 SSOT 정본을 임의로 수정할 수 있습니다. Fugue 엔진의 모든 상태 전이·SSOT 쓰기 관문에 물리적 잠금을 걸어, 유효한 인간 서명 증명이 없거나 MCP 에이전트 채널(`x-fugue-caller: mcp`)에서 직접 승인·변경을 시도하면 예외 없이 `403 HUMAN_SIGNATURE_REQUIRED`를 반환하고 파일을 1바이트도 건드리지 못하게 막습니다. 이때 반환되는 안내 문구 역시 특정 외부 웹 앱을 지칭하지 않고 로컬 CLI 인증 또는 설정된 외부 서명 공급자를 중립적으로 안내합니다.
- **연결 구조**: 인간 인증 검증 [REQ-AGNT-014: Standalone 기본(TTY/Git 서명) + Pluggable 게이트 정책 인간 서명 검증](#req-agnt-014) → 코어 정화 [REQ-AGNT-016: 코어 소스코드 내 특정 외부 웹 앱 종속 하드코딩 숙청 및 CI 순결성 게이트](#req-agnt-016) → 완료 업서트 [REQ-TRAC-021: 작업 완료 후 OKF 4축 Surgical 원자 업서트, 3-Track 및 개정 Diff 기록](#req-trac-021)
- **수용 기준 (Acceptance)**:
  1. 서명이 요구되는 모든 상태 전이(`confirm`, `approve`, `start-task`, `accept`, `upsert-ssot`)에서 유효한 인간 서명(로컬 `cli-tty`, `git-signature`, 또는 설정된 외부 서명 토큰)이 누락되거나 검증 실패하면 **`403 HUMAN_SIGNATURE_REQUIRED`** 오류를 반환하고 대상 파일을 변경하지 않는다.
  2. MCP 채널(`x-fugue-caller: mcp` 또는 MCP 서버 컨텍스트)에서 인간 서명 없이 승인·상태 전이·확정 SSOT 직접 쓰기를 시도하면 예외 없이 `403 HUMAN_SIGNATURE_REQUIRED`로 차단한다.
  3. 오류 응답의 표준 안내 문구는 특정 외부 웹 앱 명칭을 포함하지 않고 `"Authenticate via local Fugue CLI (TTY/Git signature) or configured external attestation provider"` 형식으로 중립 안내한다.
  4. `--force` 플래그나 일반 환경 변수로 인간 서명 잠금을 우회할 수 없으며, 모든 차단 시도는 감사 로그(호출 채널, 대상 도구/ID, 시각, 거부 사유)에 기록된다.

<details>
<summary>에이전트·개발자 정밀 계약 (Write-Lock 경계 · 중립 오류 페이로드)</summary>

- **현행 코드 기준점**: `src/mcp/tools.ts`, `src/mcp/server.ts`, `src/core/admin.ts`
- **표준 오류 페이로드**:
  ```json
  {
    "status": 403,
    "code": "HUMAN_SIGNATURE_REQUIRED",
    "gate_id": "spec-confirm",
    "caller": "mcp",
    "message": "Authenticate via local Fugue CLI (TTY/Git signature) or configured external attestation provider."
  }
  ```

</details>

---

### REQ-AGNT-016
**코어 소스코드 내 특정 외부 웹 앱 종속 하드코딩 숙청 및 CI 순결성 게이트**

- **무슨 기능인가 (기획 배경 & 사용자 시나리오)**:  
  기존 Fugue 소스코드(`src/core/`, `src/mcp/`)를 전수 점검한 결과, 특정 외부 웹 앱의 제품명, 전용 세션 채널 문자열, 전용 요청 ID 필드가 코어 타입·하네스·MCP 안내 문구에 직접 박혀 있는 역의존 오염이 확인되었습니다. 이런 하드코딩을 방치하면 Fugue는 독립 엔진으로 배포·재사용될 수 없으므로, 기존 오염 지점을 모두 벤더 중립 스키마와 안내 문구로 치환하고(구 레포 호환은 읽기 별칭으로만 제한 허용), 앞으로 CI 린트 게이트가 코어 코드에 특정 외부 웹 앱 명칭이나 전용 채널이 다시 유입되는 순간 빌드를 실패시키도록 영구 차단합니다.
- **연결 구조**: 단방향 원칙 [12.0 단방향 Standalone 엔진](#120-배경과-아키텍처-대원칙--단방향-standalone-엔진-git-모델-opt-in-하위호환-ai-두뇌-경계) → 범용 인증 [REQ-AGNT-014: Standalone 기본(TTY/Git 서명) + Pluggable 게이트 정책 인간 서명 검증](#req-agnt-014) + [REQ-AGNT-015: 미서명 상태 전이 및 MCP 직접 SSOT 변경 403 하드웨어 잠금](#req-agnt-015)
- **수용 기준 (Acceptance)**:
  1. `src/core/schema-v3.ts`의 인간 인증 채널 상수를 `['cli-tty', 'git-signature', 'external-attestation']`로 중립화한다(레거시 외부 웹 세션 문자열은 하위호환 디시리얼라이저 읽기 별칭으로만 매핑 후 폐기 예고).
  2. `src/core/schema-v3.ts`, `src/core/project.ts`, `src/core/harness.ts`의 코어 Task 내 특정 외부 요청 ID 필드를 범용 `external_ref?: { system: string; id: string }` 또는 `external_ticket_id?: string`으로 대체한다(기존 레거시 필드 읽기 호환 유지).
  3. `src/core/harness.ts`, `src/mcp/tools.ts`, `src/mcp/server.ts`의 모든 잠금·서명 안내 문구에서 특정 외부 웹 앱 명칭을 제거하고 중립 안내 문구(`local Fugue CLI (TTY/Git signature) or configured external attestation provider`)로 통일한다.
  4. CI 순결성 린트 규칙을 추가해 `src/` 하위(명시적 하위호환 디시리얼라이저 화이트리스트 제외)에 특정 외부 웹 앱 명칭이나 전용 세션 채널 문자열이 신규 유입되면 즉시 린트 실패(`EXIT != 0`)를 발생시킨다.

<details>
<summary>에이전트·개발자 정밀 계약 (치환 대상 파일·라인 요약 — 상세 리터럴 목록은 REQ-AGNT-016.yaml 참조)</summary>

- **대상 파일 및 라인 앵커**:
  - `src/core/schema-v3.ts:142` (`HUMAN_AUTH_CHANNELS` 중립화)
  - `src/core/schema-v3.ts:187,551-552`, `src/core/project.ts:876`, `src/core/harness.ts:307-308` (범용 `external_ref` / `external_ticket_id` 전환)
  - `src/core/harness.ts:278`, `src/mcp/tools.ts:97,264,869,900,1022`, `src/mcp/server.ts:98` (잠금 안내 문구 중립화)
- **호환 정책**: 기존 저장소의 YAML을 읽을 때만 레거시 키를 신규 범용 필드로 투명 변환하고, 신규 쓰기·에러 출력·프롬프트에는 레거시 명칭을 일절 출력하지 않음.

</details>

---

## 12.4 작업 완료 후 OKF 4축 Surgical 원자 업서트 & 교체형 추적표 내보내기 엔진

> **이 장의 업무 흐름**: 개발과 최종 검증이 끝났는데 설계 문서와 요구사항 추적표가 옛날 버전 그대로 남아 있으면, 다음 작업부터 문서와 코드가 다시 어긋나기 시작합니다. 프로젝트 설정의 플러그인 트랙(`track-h-hotfix` / `track-f-feature` / `track-p-policy`)과 완료 게이트가 통과되는 순간 Fugue가 **허수 참조와 구버전 충돌(`409 STALE_EVIDENCE`)을 먼저 차단한 뒤, Layer 1 사람용 산문은 100% 바이트 단위 보존하면서 Layer 2(`<details>...</details>`) 내부만 외과적(Surgical)으로 원자 업서트**하고, 필요 시 **교체형 템플릿 엔진(`fugue export rtm --template`)**으로 표준 4축 표나 조직별 커스텀 납품 양식을 생성합니다.

### REQ-TRAC-021
**작업 완료 후 OKF 4축 Surgical `<details>` 원자 업서트, `--evidence-only`, `409 STALE_EVIDENCE` 및 Pluggable 3-Track**

- **무슨 기능인가 (기획 배경 & 사용자 시나리오)**:  
  신규 개발이나 긴급 핫픽스가 끝나면 추가·변경된 코드 심볼, 테스트 증적, 설계 변경이 빠짐없이 `specs/` 단일 쓰기 정본에 반영되어야 진정한 폐루프가 닫힙니다. 하지만 자동 업서트가 문서 전체를 다시 써 버리면 기획자와 PM이 공들여 쓴 상단 Layer 1 사람용 설명이 망가질 수 있고, 반대로 낡은 스펙 기준으로 만든 패킷이 최신 정본을 덮어쓰면 동시 작업이 유실됩니다. Fugue는 **Layer 2(`<details>...</details>`) 내부만 외과적(Surgical)으로 패치해 Layer 1 산문을 100% 바이트 단위 보존**하고, 핫픽스 전용 `--evidence-only` 모드·구버전 차단 `409 STALE_EVIDENCE`·플러그인형 3-Track 프로필(`governance.tracks`)을 범용 스키마로 제공합니다.
- **연결 구조**: 완료 게이트 검증 [REQ-AGNT-014: Standalone 기본(TTY/Git 서명) + Pluggable 게이트 정책 인간 서명 검증](#req-agnt-014) + [REQ-AGNT-015: 미서명 상태 전이 및 MCP 직접 SSOT 변경 403 하드웨어 잠금](#req-agnt-015) → 내보내기 엔진 [REQ-DLVR-009: 교체형 추적표 내보내기 템플릿 엔진 및 비코드·제외 경로 허수 차단](#req-dlvr-009)
- **수용 기준 (Acceptance)**:
  1. **Single Write Primary & Surgical `<details>` Patch**: `fugue upsert --packet <path>` 또는 `fugue sync --okf --packet <path>`는 `specs/` OKF v0.1 Markdown의 **Layer 2(`<details>...</details>`) 내부만 외과적으로 패치**하며, Layer 1 사람용 산문(헤딩·업무 요약·`무슨 기능인가`·연결 서사)의 바이트 해시가 패치 전후 100% 동일하게 보존된다(신규 엔티티 추가 제외).
  2. **핫픽스 전용 `--evidence-only`**: `fugue upsert --packet <path> --evidence-only` 옵션 실행 시 스펙 본문·Layer 1·설계 계약은 일절 변경하지 않고 Layer 2 내부의 코드 참조(`code_refs`), 테스트 참조(`test_refs`), 검증 커밋 해시 및 실행 증적만 원자 갱신한다.
  3. **구버전 스펙 패치 차단 (`409 STALE_EVIDENCE`)**: 완료 패킷에 기록된 기준 스펙 해시(`base_spec_sha256` 또는 `expected_revision`)가 현재 저장소 `specs/` 정본의 최신 상태와 불일치하거나 테스트 증적 커밋이 현재 `HEAD`보다 오래된 경우 **`409 STALE_EVIDENCE`**를 반환하고 0바이트 무변경으로 차단한다.
  4. **Pluggable `governance.tracks` (범용 3-Track 프로필)**: `.fugue/config.yaml`에 프로젝트가 플러그인형 변경 트랙 프로필(`track-h-hotfix`, `track-f-feature`, `track-p-policy` 등 임의 ID)을 선언해 트랙별 업서트 모드(`evidence-only` | `surgical-details` | `full-upsert`), 필수 게이트 목록, 영향도·E2E 필수 여부를 제어할 수 있다(미설정 시 기본 `cli-tty`/`git-signature` 단독 동작).
  5. 쓰기 전 ① 완료 게이트 서명 유효성, ② 모든 활성 REQ의 비어있지 않은 실존 `file#symbol` `code_refs`, ③ 코어 기본 비코드 경로(`.fugue/**`, `node_modules/**`, `dist/**`, `**/*.md`) 및 프로젝트 `scan.exclude`/`code_ref_validation.exclude_globs` 오염 0건, ④ 통과 테스트 증적 실존을 검증한 뒤 배타적 파일 락 하에 원자 갱신·개정 Diff 기록·`.fugue/graph-cache.json` 재인덱싱을 완료한다(중간 실패 시 전체 롤백).

<details>
<summary>에이전트·개발자 정밀 계약 (CLI · Pluggable governance.tracks 스키마 · 409 STALE_EVIDENCE)</summary>

- **CLI 인터페이스**:
  - `fugue upsert --packet <completion-packet.json> [--track <track-id>] [--evidence-only] [--dry-run] [--json]`
  - `fugue sync --okf --packet <completion-packet.json> [--evidence-only] [--dry-run]`
- **Pluggable `governance.tracks` 범용 스키마 (`.fugue/config.yaml`, 벤더 중립)**:
  ```yaml
  governance:
    tracks:
      track-h-hotfix:
        mode: evidence-only
        required_gates: [hotfix-verify]
        require_impact_check: false
        require_e2e: false
      track-f-feature:
        mode: surgical-details
        required_gates: [spec-confirm, release-accept]
        require_impact_check: true
        require_e2e: true
      track-p-policy:
        mode: full-upsert
        required_gates: [spec-confirm, design-cross-sign, release-accept]
        require_impact_check: true
        require_e2e: true
  ```
- **충돌 차단 페이로드 (`409 STALE_EVIDENCE`)**:
  ```json
  {
    "status": 409,
    "code": "STALE_EVIDENCE",
    "target": "specs/requirements/req-core.md#req-core-008",
    "expected_sha256": "...",
    "actual_sha256": "...",
    "message": "Target OKF spec or test evidence is stale relative to current repository HEAD."
  }
  ```

</details>

---

### REQ-DLVR-009
**교체형 추적표 내보내기 템플릿 엔진(`fugue export rtm --template`) 및 비코드·제외 경로 허수 차단**

- **무슨 기능인가 (기획 배경 & 사용자 시나리오)**:  
  추적표 내보내기 양식은 1인 프로젝트, 민간 서비스, 공공 SI 발주처마다 요구하는 컬럼 구성이 모두 다릅니다. 특정 조직의 고정 양식을 코어 엔진에 하드코딩하면 다른 프로젝트에서는 쓸모없는 빈 칸만 늘어나고, 반대로 내보내기 단계에서 비코드·제외 경로를 거르지 않으면 가짜 완료가 그대로 보고서에 실립니다. Fugue가 **범용 기본 템플릿(`standard-okf-4pillar`)을 내장한 교체형 템플릿 엔진(`fugue export rtm --template <preset|path>`)**을 제공하고 내보내기 직전 비코드·제외 경로 허수 참조를 차단하면, 어떤 프로젝트든 필요에 따라 커스텀 템플릿을 주입해 신뢰할 수 있는 추적표를 즉시 산출할 수 있습니다.
- **연결 구조**: 정본 데이터 원천 [REQ-TRAC-021: 작업 완료 후 OKF 4축 Surgical 원자 업서트, 3-Track 및 개정 Diff 기록](#req-trac-021) → 허수 탐지 게이트 [REQ-VRFY-005: 상투어 문자열 TC 및 빈·제외경로 code_refs 완료 위장 Gate FAIL 강제](#req-vrfy-005)
- **수용 기준 (Acceptance)**:
  1. `fugue export rtm [--template <preset|path>] [--format md|csv|json]` 명령(및 코어 컴파일러)이 교체 가능한 템플릿 엔진으로 동작한다.
  2. 기본 내장 템플릿은 벤더 중립 **`standard-okf-4pillar`**(Markdown/CSV/JSON)이며, 프로젝트가 `.fugue/templates/*.yaml` 커스텀 템플릿이나 선택 프리셋(예: 조직별 12열 커스텀 양식)을 지정하면 선언된 컬럼 매핑에 따라 동일 4축 정본에서 추적표를 컴파일한다.
  3. 컴파일 단계에서 `code_refs`에 코어 기본 비코드 경로(`.fugue/**`, `node_modules/**`, `dist/**`, `**/*.md`) 또는 `.fugue/config.yaml`에 선언된 `scan.exclude` / `code_ref_validation.exclude_globs`, 삭제된 파일, 미존재 심볼이 포함되면 strict 기본 모드에서 컴파일 오류로 차단하고 오염 목록을 보고한다.
  4. 연계 엔티티(`PG/SCR/TC`)는 `[ID: 한글 기능명]` 규칙 또는 명칭 병기 열과 1:1 쌍으로 출력되며, 미구현·부분구현 항목은 실제 상태(`DRAFT`/`CONFIRMED`/`IN_PROGRESS`/`PARTIAL`/`DONE`/`DEPRECATED`)를 정직하게 출력한다.

<details>
<summary>에이전트·개발자 정밀 계약 (템플릿 YAML 스키마 · CLI 옵션)</summary>

- **현행 코드 기준점**: `src/core/deliverables.ts`, `src/core/matrix.ts`
- **커스텀 템플릿 선언 예시 (`.fugue/templates/custom-rtm.yaml`)**:
  ```yaml
  name: custom-12col-rtm
  format: [csv, json, md]
  columns:
    - { key: req.id, label: "REQ_ID" }
    - { key: req.chapter, label: "DOMAIN_CHAPTER" }
    - { key: req.title, label: "REQ_TITLE" }
    - { key: req.summary_human, label: "HUMAN_SUMMARY" }
    - { key: req.priority, label: "PRIORITY" }
    - { key: req.status, label: "STATUS" }
    - { key: links.programs_labeled, label: "PG_REFS" }
    - { key: links.screens_labeled, label: "SCR_REFS" }
    - { key: req.code_refs, label: "CODE_SYMBOLS" }
    - { key: links.testcases_labeled, label: "TC_REFS" }
    - { key: verify.evidence_summary, label: "VERIFY_EVIDENCE" }
    - { key: req.revision_note, label: "REVISION_NOTE" }
  ```

</details>

---

## 12.5 도메인 엣지케이스 + 직렬 해피패스 E2E 실행 가능 테스트 코드 게이트

> **이 장의 업무 흐름**: "정상 동작한다 / 권한 유지 / 빈 값 안내" 같은 상투적인 3줄 문장만 붙여 두고 테스트 완료라고 표시하면, 실제 운영에서 권한 탈취·동시 수정 충돌·경계값 오류가 그대로 터집니다. Fugue의 `fugue verify`와 `fugue audit`가 **모든 활성 요구사항에 대해 도메인 엣지케이스와 처음부터 끝까지 이어지는 직렬 해피패스 E2E 테스트 코드가 실제로 존재하고 최근 실행을 통과했는지** 100% 무-LLM 결정론적으로 검사하여, 가짜 완료와 상투어 TC를 `Gate: FAIL`로 단호히 걸러냅니다.

### REQ-VRFY-004
**`fugue verify/audit` 도메인 엣지케이스(`401/403/409/경계`) + 직렬 해피패스 E2E 실존 테스트 코드·증적 게이트**

- **무슨 기능인가 (기획 배경 & 사용자 시나리오)**:  
  현행 `src/commands/verify.ts`는 변경된 파일에 `test_refs` 문자열이 하나라도 붙어 있으면 `HAS_TESTS`로 통과시켜 버립니다. 이 때문에 테스트 파일이 아예 없거나 정상 경로 1줄만 흉내 낸 상태에서도 게이트를 통과하는 구멍이 있었습니다. 이제 `fugue verify`와 `fugue audit`가 각 활성 요구사항마다 **① 권한 오류(`401/403`)·경계값·충돌/락(`409`) 등 도메인 엣지케이스 테스트 코드 심볼**과 **② 업무 시작부터 종료까지 끊기지 않고 이어지는 직렬 해피패스 E2E(`TC-E2E-*`) 연결**, 그리고 **③ 실제 테스트 러너 실행 통과 증적**이 모두 갖춰졌는지 검증해 미달 시 즉시 `Gate: FAIL`을 판정합니다.
- **연결 구조**: 허수 차단 연계 [REQ-VRFY-005: 상투어 문자열 TC 및 빈·제외경로 code_refs 완료 위장 Gate FAIL 강제](#req-vrfy-005) → 완료 업서트 선행 조건 [REQ-TRAC-021: 작업 완료 후 OKF 4축 Surgical 원자 업서트, 3-Track 및 개정 Diff 기록](#req-trac-021)
- **수용 기준 (Acceptance)**:
  1. `fugue verify` 및 `fugue audit --gate`는 모든 활성(비 `DEPRECATED`, 비 `DRAFT`) REQ에 대해 연결된 `TC-*`가 **실존 테스트 파일 및 테스트 심볼(`file#test_name` 또는 코드 내 `TC-*` ID 실존 매칭)**을 가리키는지 검증한다.
  2. 각 활성 REQ(또는 도메인 그룹)는 최소 1개 이상의 **도메인 엣지케이스 분류(`edge:auth` `401/403`, `edge:boundary` 경계값, `edge:concurrency` `409` 충돌/락 중 해당 도메인 필수 항목)**와 연결된 **직렬 해피패스 E2E(`TC-E2E-*`)** 커버리지를 충족해야 한다.
  3. 테스트 코드 존재만으로 `PASS`를 주지 않고, 최근 커밋 해시 또는 파일 해시와 일치하는 **실행 통과 증적(`passed > 0`, `failed == 0`, `skipped_required == 0`)**이 없으면 `Gate: FAIL`을 반환한다.
  4. 누락된 엣지케이스 유형, 미실존 테스트 심볼, 오래된(stale) 실행 증적을 REQ 단위로 명확히 보고한다.

<details>
<summary>에이전트·개발자 정밀 계약 (증적 포맷 · 분류 태그 · Gate 판정 로직)</summary>

- **현행 코드 기준점**: `src/commands/verify.ts`, `src/commands/audit.ts`
- **필수 TC 메타 분류 (`tc_category`)**:
  - `edge:auth` (`401`/`403` 비인가·역할 이탈 차단)
  - `edge:boundary` (빈 값·최대길이·음수·0건·만료 경계값)
  - `edge:concurrency` (`409` 중복 요청·동시 수정·락 충돌)
  - `e2e:happy_path_serial` (`TC-E2E-*`, 사용자 시나리오 직렬 전구간)
- **증적 파일 계약**: `.fugue/evidence/test-run-latest.json` (`git_head`, `ran_at`, `results[].{tc_id, file, symbol, status}`) — `git_head` 불일치 또는 대상 코드 변경 후 미재실행 시 `STALE_EVIDENCE → Gate: FAIL`.

</details>

---

### REQ-VRFY-005
**상투어 문자열 TC 및 빈·제외경로 `code_refs` 완료 위장 탐지 `Gate: FAIL` 강제 (`okf.enabled: true` Opt-in)**

- **무슨 기능인가 (기획 배경 & 사용자 시나리오)**:  
  실제 테스트 파일에는 존재하지 않는 문자열을 `test_refs`에 나열하거나 "정상 동작한다 / 권한이 유지된다 / 빈 값일 때 안내한다" 같은 복붙 상투어 3줄을 달아 두고, 심지어 `code_refs: []`가 비어 있거나 문서·설정·제외 폴더 경로만 넣은 채 `status: DONE`으로 표기하면 추적성 매트릭스 전체의 신뢰가 무너집니다. Fugue 게이트가 이런 **상투어 문자열 TC와 빈·제외경로 `code_refs` 완료 위장**을 규칙 기반으로 즉시 적발해 `Gate: FAIL`로 막되, `okf:` 설정이 없는 기존 36개 레거시 저장소에는 `v0.10.0` 호환 모드를 유지합니다.
- **연결 구조**: 실존 테스트 게이트 [REQ-VRFY-004: 도메인 엣지케이스 + 직렬 해피패스 E2E 실존 테스트 코드·증적 게이트](#req-vrfy-004) → 내보내기 엔진 [REQ-DLVR-009: 교체형 추적표 내보내기 템플릿 엔진 및 비코드·제외 경로 허수 차단](#req-dlvr-009)
- **수용 기준 (Acceptance)**:
  1. `status: DONE`인 REQ 중 `code_refs`가 비어 있거나(`[]`) 코어 기본 비코드 경로(`.fugue/**`, `node_modules/**`, `dist/**`, `**/*.md`) 또는 `.fugue/config.yaml`에 설정된 `scan.exclude` / `code_ref_validation.exclude_globs`·미존재 파일/심볼만 포함된 경우 즉시 `FAKE_DONE_NO_CODE_REF` 위반으로 `Gate: FAIL`을 판정한다.
  2. `test_refs` 또는 TC 본문이 실존 테스트 파일/심볼과 매칭되지 않는 순수 문자열이거나, 검증 가능한 Given-When-Then·구체 입력값·기대 상태코드/출력 없이 상투어 템플릿(예: `"정상 동작한다"`, `"권한 유지"`, `"빈 값 안내"` 단독)만 반복하는 경우 `BOILERPLATE_OR_PHANTOM_TC` 위반으로 `Gate: FAIL`을 판정한다.
  3. 동일 프로젝트 내 복수의 REQ가 토씨 하나 안 다른 동일 상투어 TC 문구를 복제(복붙 유사도 임계 초과)한 경우 중복 상투어 경보와 함께 게이트를 차단한다.
  4. **Opt-in 하위호환**: 본 하드 게이트는 `.fugue/config.yaml`에 `okf.enabled: true`가 설정된 저장소에서 강제 활성화되며, `okf:` 섹션이 없는 기존 36개 레거시 리포(`kstage`, `g2b-monitor`, `maskit` 등)는 `v0.10.0` 동작을 100% 유지한다.
  5. 위반 리포트에는 위반 REQ ID, 오염 유형, 허수 참조 목록, 해결 조치를 한글 평문과 기계용 JSON 모두로 출력한다.

<details>
<summary>에이전트·개발자 정밀 계약 (허수 탐지 규칙 코드 · 설정 기반 제외 glob)</summary>

- **위반 코드 체계**:
  - `FAKE_DONE_NO_CODE_REF`: `status === 'DONE'` AND 유효 실코드 심볼 `0건`
  - `POLLUTED_CODE_REF`: `code_refs`에 코어 비코드 기본값(`.fugue/**`, `node_modules/**`, `dist/**`, `**/*.md`) 또는 프로젝트 `code_ref_validation.exclude_globs`·미존재 경로/심볼 혼입
  - `PHANTOM_TEST_REF`: `test_refs`의 파일 또는 심볼이 저장소에 미존재
  - `BOILERPLATE_TC_TEXT`: 구체적 입력·상태코드·결과 단언 없는 상투어 3종 패턴 탐지
- **게이트 영향**: `okf.enabled: true` 저장소에서 위 4종 중 1건 이상 발견 시 `PASS` 및 `CONDITIONAL PASS` 승격 불가 — 무조건 `Gate: FAIL`.

</details>

---

## 12.6 사람+에이전트 공용 2층 서술 구조(Dual-Layer) 컴파일러 & 가독성·앵커 린터

> **이 장의 업무 흐름**: 요구사항 문서와 추적성 매트릭스는 개발 에이전트만 읽는 기계 코드가 아니라, 대표·기획자·개발자가 "우리 시스템이 어떻게 돌아가는지"를 읽고 합의하는 설계도입니다. Fugue의 분해 프롬프트에서 50~150자 단문 족쇄를 풀고, 모든 링크에 `[ID: 한글 기능명]`을 병기하며, 모든 엔티티 헤딩을 **순수 ASCII H3 (`### REQ-XXX-001` + 다음 줄 `**한글 제목**`)**로 통일해 결정론적 앵커를 보장하고, `okf.enabled: true` 저장소에서 `fugue audit`가 사람 가독성과 앵커 규격까지 검사하게 만들면 **사람도 술술 읽고 에이전트도 바로 코딩하는 단일 정본**이 자동으로 유지됩니다.

### REQ-DCMP-005
**`decompose.ts` 50~150자 단문 제한 폐지 및 사람용 `무슨 기능인가` 2~3문장 필수 생성**

- **무슨 기능인가 (기획 배경 & 사용자 시나리오)**:  
  현행 `src/prompts/decompose.ts:13-18`은 요구사항 `description`을 *"one sentence describing the testable behavior"* 및 *"Description must be 50-150 chars"*로 강제하고 있습니다. 이 족쇄 때문에 기획 의도와 사용자 시나리오가 전부 잘려 나가고, "누가 왜 이 기능을 쓰는지" 전혀 알 수 없는 암호문 1줄짜리 요구사항만 생성되었습니다. 50~150자 단문 제한을 폐지하고 모든 REQ가 **비개발자도 즉시 이해하는 `무슨 기능인가 (기획 배경 & 사용자 시나리오)` 2~3문장 + 하단 검증 가능한 Acceptance 기준**을 함께 생성하도록 프롬프트와 파서를 개편합니다.
- **연결 구조**: 병기 링크 규칙 [REQ-DCMP-006: ID: 한글 기능명 병기 링크 규칙 및 암호 단독 링크 금지 강제](#req-dcmp-006) → 가독성 검사 [REQ-PDET-014: fugue audit 사람 가독성·H3 앵커 린터 및 Opt-in Gate FAIL](#req-pdet-014)
- **수용 기준 (Acceptance)**:
  1. `src/prompts/decompose.ts`의 `"Description must be 50-150 chars"` 및 `"one sentence"` 강제 제약 문구를 전면 삭제한다.
  2. 분해 프롬프트 및 출력 스키마가 각 REQ마다 ① **사람용 서사(`summary_human` / `무슨 기능인가`: 기획 배경과 사용자 시나리오 2~3문장, 평문 한국어)**와 ② **기계·검증용 Acceptance 기준 목록(원자적·테스트 가능 조건)**을 분리·필수 생성하도록 지시한다.
  3. 1 REQ = 1 단일 책임의 원자성 원칙은 유지하되, 설명의 풍부함(배경·사용자·전후 동작)이 길이 제한으로 잘리지 않도록 보장한다.
  4. 생성 후처리(`postprocess.ts`)가 사람용 서사 누락 또는 1줄 기계어 요약만 출력된 항목을 감지해 보완·경고한다.

<details>
<summary>에이전트·개발자 정밀 계약 (대상 파일 · 분해 JSON 스키마)</summary>

- **현행 코드 기준점**: `src/prompts/decompose.ts:7-24`, `src/core/postprocess.ts`
- **개편 REQ 분해 출력 필드**:
  - `id`, `title`, `priority`, `source_section`
  - `summary_human`: 비개발자가 읽고 배경·행위자·기대 결과를 이해하는 2~3문장 평문 서사 (필수)
  - `acceptance`: 검증 가능한 원자적 조건 배열 `string[]` (필수, 2개 이상 권장)
  - `description`: 하위 호환 렌더링 문자열 (`무슨 기능인가: ...\n\nAcceptance:\n- ...`)

</details>

---

### REQ-DCMP-006
**`[ID: 한글 기능명]` 병기 링크 표기 규칙 및 암호 단독 링크 금지 컴파일러 강제**

- **무슨 기능인가 (기획 배경 & 사용자 시나리오)**:  
  문서나 매트릭스에 `[PG-ORDER-001]`, `[SCR-ORDER-001]`, `[TC-ORDER-006]`처럼 영문 코드만 적혀 있으면, 사람은 매번 링크를 눌러 열어 보기 전까지 그게 주문 화면인지 결제 API인지 전혀 알 수 없습니다. Fugue가 생성·컴파일하는 모든 내부 참조 링크에 **`[ID: 한글 기능명](경로#앵커)`** 형식(예: `[PG-ORDER-001: 주문 조회·승인 API]`, `[SCR-ORDER-001: 주문 승인 화면(/orders)]`)을 강제하면, 문서 본문만 쭉 읽어도 화면·프로그램·테스트의 흐름이 머릿속에 바로 그려집니다.
- **연결 구조**: 서사 생성 [REQ-DCMP-005: decompose.ts 50~150자 단문 제한 폐지 및 사람용 서사 필수 생성](#req-dcmp-005) → 컴파일러 적용 [REQ-PDET-013: matrix.ts 업무 여정 단위 2층 서술 컴파일러, 순수 ASCII H3 앵커 및 표준 GFM details 분리](#req-pdet-013) → 린터 강제 [REQ-PDET-014: fugue audit 사람 가독성·H3 앵커 린터 및 Opt-in Gate FAIL](#req-pdet-014)
- **수용 기준 (Acceptance)**:
  1. Fugue의 모든 문서 생성·매트릭스 컴파일러·역설계·정책 생성기가 `REQ-*`, `PG-*`, `SCR-*`, `TC-*`, `POL-*` 링크를 렌더링할 때 `[ID: 한글 기능명](target)` 형식을 기본 출력한다.
  2. `[PG-ORDER-001](...)` 또는 `[REQ-TRAC-019](...)`처럼 ID만 단독으로 들어간 암호 링크 생성을 금지한다.
  3. 참조 대상의 한글 기능명은 OKF 그래프 인덱스 또는 REQ/PG/SCR/TC 정본의 `title`에서 자동 조회해 동기화하며, 대상 제목이 바뀌면 재컴파일 시 링크 라벨도 자동으로 최신화된다.
  4. 영문 기술 용어(예: API, E2E, RBAC, HTTP `403`)는 한글 기능명과 자연스럽게 병기할 수 있으나, ID 단독 표기는 허용하지 않는다.

<details>
<summary>에이전트·개발자 정밀 계약 (표기 정규식 · 예시)</summary>

- **권장 표준 패턴**: `\[(REQ|PG|SCR|TC|POL)-[A-Z0-9-]+:\s+[^\]\n]{2,}\]\([^)\n]+\)`
- **금지(암호 단독 링크) 탐지 패턴**: `\[(REQ|PG|SCR|TC|POL)-[A-Z0-9-]+\]\([^)\n]+\)`
- **예시**:
  - 금지: `[SCR-ORDER-001](../screens/scr-order.md#scr-order-001)`
  - 표준: `[SCR-ORDER-001: 주문 승인 화면(/orders)](../screens/scr-order.md#scr-order-001)`

</details>

---

### REQ-PDET-013
**`matrix.ts` 업무 여정(Chapter) 단위 2층 서술 컴파일러, 순수 ASCII H3 앵커 및 표준 GFM `<details>` 분리**

- **무슨 기능인가 (기획 배경 & 사용자 시나리오)**:  
  현행 `src/core/matrix.ts:321-340`은 수백 개 요구사항을 `REQ ID | Title | Status | Priority | Depth | Code Refs | Test Refs`라는 거대한 평면 벽돌 표 하나로 쏟아냅니다. 또한 H3 헤딩에 한글 제목과 대괄호를 섞으면 마크다운 파서마다 생성하는 앵커 문자열이 달라져 교차 링크가 깨집니다. 컴파일러를 개편해 **업무 여정(Chapter) 단위로 묶고 각 장 서두에 3~4줄 평문 업무 흐름 요약을 배치**하며, 모든 엔티티 H3 헤딩을 **순수 ASCII `### REQ-XXX-001` (+ 바로 다음 줄 `**한글 제목**`)**으로 통일하고, 기계용 메타데이터는 **벤더 중립 표준 GFM + HTML5 `<details>` 접이식 블록**으로 분리합니다.
- **연결 구조**: 병기 링크 적용 [REQ-DCMP-006: ID: 한글 기능명 병기 링크 규칙 및 암호 단독 링크 금지 강제](#req-dcmp-006) → 가독성·앵커 검증 [REQ-PDET-014: fugue audit 사람 가독성·H3 앵커 린터 및 Opt-in Gate FAIL](#req-pdet-014)
- **수용 기준 (Acceptance)**:
  1. `src/core/matrix.ts`의 결정론적 컴파일러(`MATRIX.md` 및 OKF `master-rtm.md`)가 단일 평면 벽돌 표 대신 **업무 여정(Chapter) 섹션 단위**로 요구사항을 그룹핑한다.
  2. 각 업무 여정(Chapter) 서두에는 해당 단계의 업무 흐름을 비개발자도 이해할 수 있게 풀어쓴 **3~4줄 평문 요약 블록**을 자동 렌더링한다.
  3. **순수 ASCII H3 앵커 규격**: 모든 엔티티 H3 헤딩은 순수 ASCII `### <ENTITY-ID>`(예: `### REQ-XXX-001`, 대괄호·한글 금지)로 출력하고 바로 다음 줄에 `**<한글 제목>**`을 배치해 모든 마크다운 파서에서 결정론적 `#req-xxx-001` 앵커를 보장한다.
  4. 본문 상단(Layer 1)에는 `[ID: 한글 기능명](#id)` 병기 링크, `무슨 기능인가` 평문 설명, 현재 상태·연결 화면/프로그램/테스트(한글명 병기)만 깔끔히 배치한다.
  5. 레거시 ID, `file#symbol`/`file:line`, DTO 필드, DB 테이블·컬럼, L4/L5 절 카운트 등 기계용 추적 메타데이터는 각 장 또는 항목 하단의 **벤더 중립 표준 GFM + HTML5 `<details>` 접이식 블록(Layer 2)**으로 격리하며, 특정 외부 뷰어 전용 비표준 마커를 출력하지 않는다.

<details>
<summary>에이전트·개발자 정밀 계약 (대상 파일 · 순수 ASCII H3 + 벤더 중립 표준 GFM 2층 템플릿)</summary>

- **현행 코드 기준점**: `src/core/matrix.ts:309-349`
- **표준 2층 컴파일 출력 골격 (순수 ASCII H3 + GFM + HTML5 `<details>`)**:
  ```markdown
  ## Chapter N. <업무 여정명>
  > **이 장의 업무 흐름**: (3~4줄 평문 스토리)

  ### REQ-XXX-001
  **한글 제목**

  - **무슨 기능인가**: (2~3문장 평문 시나리오)
  - **연결 문서**: 화면 [SCR-XXX-001: ...](#scr-xxx-001) → 프로그램 [PG-XXX-001: ...](#pg-xxx-001) → 검증 [TC-XXX-001: ...](#tc-xxx-001)

  <details>
  <summary>에이전트·개발자 정밀 추적 메타데이터 (Code Refs · DB/DTO · Clauses)</summary>
  ...
  </details>
  ```

</details>

---

### REQ-PDET-014
**`fugue audit` 사람 가독성·순수 ASCII H3 앵커 린터 및 `okf.enabled: true` Opt-in Gate FAIL**

- **무슨 기능인가 (기획 배경 & 사용자 시나리오)**:  
  아무리 좋은 2층 서술 표준과 H3 앵커 규격을 정해 놓아도 자동 검사기가 없으면 몇 주 안에 다시 "에이전트 전용 암호문 표"와 깨진 한글 앵커로 퇴행합니다. `fugue audit`에 100% 무-LLM **사람 가독성 및 H3 앵커 린터**를 내장해, `.fugue/config.yaml`에 `okf.enabled: true`가 설정된 저장소에서 ① `무슨 기능인가` 평문 누락, ② 암호 단독 링크, ③ 평면 벽돌 표, ④ 비-ASCII H3 헤딩이 감지되면 즉시 `Gate: FAIL`로 차단하고, `okf:`가 없는 기존 36개 레거시 리포에는 `v0.10.0` 동작을 그대로 유지합니다.
- **연결 구조**: 생성 기준 [REQ-DCMP-005: decompose.ts 50~150자 단문 제한 폐지 및 사람용 서사 필수 생성](#req-dcmp-005) + [REQ-DCMP-006: ID: 한글 기능명 병기 링크 규칙 및 암호 단독 링크 금지 강제](#req-dcmp-006) + [REQ-PDET-013: matrix.ts 업무 여정 단위 2층 서술 컴파일러, 순수 ASCII H3 앵커 및 표준 GFM details 분리](#req-pdet-013) → UI 헤더 1:1 정합성 확장 [REQ-PDET-015: fugue audit R6 화면 정의서·요구사항 제목 ↔ 실제 UI 헤더 1:1 정합성 하드 게이트](#req-pdet-015)
- **수용 기준 (Acceptance)**:
  1. `fugue audit`가 OKF 4대 정본(`REQ · PG · SCR · TC`) 및 `MATRIX.md`/`master-rtm.md`를 대상으로 다음 가독성·앵커 규칙을 100% 무-LLM 결정론적 정적 분석으로 검사한다:
     - **규칙 R1 (`MISSING_HUMAN_NARRATIVE`)**: 각 엔티티 첫 문단에 `무슨 기능인가` 평문 2~3문장(최소 문장 수·비코드 자연어 비율 충족)이 누락되면 `FAIL`.
     - **규칙 R2 (`BARE_ID_LINK`)**: `[REQ/PG/SCR/TC/POL-...]` ID 단독 암호 링크(한글 기능명 미병기) 발견 시 `FAIL`.
     - **규칙 R3 (`FLAT_BRICK_TABLE`)**: 업무 여정(Chapter) 서두 요약 없이 임계 행 수(기본 25행)를 초과하는 평면 벽돌 표 발견 시 `FAIL`.
     - **규칙 R4 (`UNSEPARATED_MACHINE_META`)**: 본문 Layer 1 상단에 `file:line`, 원시 DTO/컬럼 덤프 등 기계용 메타데이터가 `<details>` 분리 없이 노출되면 `WARN` 또는 strict 모드 `FAIL`.
     - **규칙 R5 (`NON_ASCII_H3_ANCHOR`)**: 엔티티 H3 헤딩이 순수 ASCII `### <ENTITY-ID>` (+ 바로 다음 줄 `**<한글 제목>**`) 규격을 벗어나 대괄호나 한글을 포함하면 `FAIL`.
  2. **Opt-in 하위호환**: 본 가독성(`R1~R4`) 및 H3 앵커(`R5`) 하드 게이트는 `.fugue/config.yaml`의 `okf.enabled: true` 저장소에서만 활성화되며, `okf:` 섹션이 없는 기존 36개 `.fugue` 레거시 리포(`kstage`, `g2b-monitor`, `maskit` 등)는 `v0.10.0` 동작을 100% 유지한다.
  3. 위반 항목마다 정확한 파일 경로, 줄 번호, 위반 코드(`R1~R5`), 수정 가이드를 출력한다.
  4. `okf.enabled: true` 저장소에서 `fugue audit --gate` 실행 시 `R1~R3`, `R5` 위반이 1건이라도 존재하면 `Gate: FAIL`을 반환한다(레거시 점진 이행용 `--readability-warn-only`는 감사 리포트에 예외 사용을 명시 기록).

<details>
<summary>에이전트·개발자 정밀 계약 (린트 규칙 코드 · H3 ASCII 정규식 · CLI 옵션)</summary>

- **현행 코드 기준점**: `src/commands/audit.ts`, `src/prompts/audit.ts`
- **CLI 옵션**:
  - `fugue audit [--readability] [--gate] [--json]`
- **결정론적 린트 휴리스틱 (100% 무-LLM, 모델-agnostic)**:
  - `R1`: 엔티티 섹션 시작 후 첫 `<details>` 또는 코드블록 이전 구간에 `무슨 기능인가` 라벨(또는 `summary_human` 필드) + 2문장 이상 한국어 서술 존재 여부 검사.
  - `R2`: 코드블록 외부에서 정규식 `(?<!\\)\[(REQ|PG|SCR|TC|POL)-[A-Z0-9-]+\]\(` 매치 수 `== 0`.
  - `R3`: 연속 마크다운 테이블 데이터 행 `> 25` AND 직전 `##`/`###` 섹션 내 평문 업무 흐름 요약 문단 부재 여부 검사.
  - `R4`: `<details>` 외부 상단 서사 문단 내 `:\d+-\d+` 또는 `src/.*\.(ts|tsx|py)#` 직접 노출 검사.
  - `R5`: 엔티티 H3 헤딩 라인이 `^### (?:REQ|PG|SCR|TC|POL)-[A-Z0-9-]+$`를 정확히 충족하고 바로 다음 비어있지 않은 줄이 `^\*\*.+\*\*$`인지 검사.

</details>

---

### REQ-PDET-015
**`fugue audit` R6 화면 정의서(`SCR-*`)·요구사항(`REQ-*`) 제목 ↔ 실제 UI 헤더(`data-fugue-scr`) 1:1 정합성 하드 게이트 (`okf.enabled` Opt-in)**

- **무슨 기능인가 (기획 배경 & 사용자 시나리오)**:  
  화면 정의서(`SCR-*`)와 요구사항(`REQ-*`)의 사람용 제목이 실제 UI 화면 헤더와 다르게 적히거나, 제목에 개발자 은어(`YAML`, `SQLite`, `postMessage`, HTTP 상태코드 등)가 그대로 남아 있으면 기획자·대표·운영자가 문서와 실제 화면을 즉각 매칭할 수 없습니다. `fugue audit` 가독성 린터에 100% 무-LLM 결정론적 규칙 **R6 (`UI_HEADING_MISMATCH`)**를 추가하여 UI 소스 코드의 `data-fugue-scr` / `data-fugue-heading` 헤더와 화면 정의서 제목을 1:1 검증하고, `REQ-*`의 최상위 화면명 접두사(`[TopHeader]`) 및 개발자 은어 차단을 강제하되 기존 레거시 저장소에는 `okf.enabled` Opt-in 하위호환을 100% 유지합니다.
- **연결 구조**: 가독성·앵커 기반 [REQ-PDET-014: fugue audit 사람 가독성·H3 앵커 린터 및 Opt-in Gate FAIL](#req-pdet-014)
- **수용 기준 (Acceptance)**:
  1. `.fugue/config.yaml`의 `okf` 섹션에 `ui_heading_parity?: boolean`, `allowed_req_prefixes?: string[]`, `forbidden_title_patterns?: string[]` 선택 필드를 지원한다.
  2. **R6-A (`SCR-*` UI 헤더 1:1 일치)**: `config.scan` 범위 내 UI 소스 파일(`.tsx`, `.jsx`, `.html`, `.vue`, `.svelte`)에서 `data-fugue-scr="SCR-..."` 바인딩과 `data-fugue-heading`(우선) 또는 태그 내부 텍스트를 추출해 화면 정의서 제목(전체 또는 `›` 리프 제목)과 일치 여부를 검증한다(`<details>` 내부 `status: PLANNED` / `status: V2` / `ui_binding: virtual` 시 바인딩 누락 면제).
  3. **R6-B (`REQ-*` 최상위 화면명 접두사 & 개발자 은어 차단)**: `okf.ui_heading_parity: true`일 때 `SCR-*`·`REQ-*` Layer 1 볼드 제목의 개발자 은어 및 `forbidden_title_patterns` 노출을 `R6 FAIL`로 차단하고, `REQ-*` 제목이 `^[TopHeader] ...` 형식으로 유효한 `SCR-*` 최상위 화면명 또는 `allowed_req_prefixes`에 속하지 않으면 `R6 FAIL`을 반환한다.
  4. **Opt-in 하위호환**: `okf.enabled !== true`이면 `R1~R6` 전부 비활성화되며, `okf.enabled === true`라도 `okf.ui_heading_parity !== true`이고 코드에 `data-fugue-scr` 바인딩이 0건이면 `R6 = 0`으로 기존 테스트 무회귀를 보장한다.

<details>
<summary>에이전트·개발자 정밀 계약 (R6 설정 스키마 · 코드 바인딩 규약)</summary>

- **대상 영역**: `src/core/schema-v3.ts`, `src/core/project.ts`, `src/core/readability-linter.ts`, `src/commands/audit.ts`
- **`.fugue/config.yaml` `okf` 확장**:
  ```yaml
  okf:
    enabled: true
    ui_heading_parity: true
    allowed_req_prefixes: ["공통", "인증"]
    forbidden_title_patterns: []
  ```
- **규칙 코드**: `R6` (`UI_HEADING_MISMATCH`, `severity: 'FAIL'`)

</details>
