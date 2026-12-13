/**
 * Deterministic REA (Reverse-Engineer-Anything) → Fugue v3.1 Importer.
 *
 * Bridges REA's bottom-up evidence bundle & ReconstructionObligationLedger into:
 *   - .fugue/staging/REQ-{AREA}-{SEQ}.yaml (or .fugue/specs/ when apply=true)
 *   - .fugue/unknowns/UNK-NNN.yaml (with blocking_reqs linked)
 *   - .fugue/kickoff.yaml missing_client_assets (AST-REA-NNN when syncKickoff=true)
 *   - .fugue/matrix/matrix.yaml & MATRIX.md (when apply=true)
 *
 * Zero LLM calls — 100% deterministic transformation.
 */

import fs from 'node:fs';
import path from 'node:path';
import { loadYaml } from '../utils/yaml.js';
import {
  CASE_KINDS,
  VERIFIER_AUTHORITIES,
  UNKNOWN_STATUSES,
  UNKNOWN_SEVERITIES,
  UNKNOWN_DISPOSITIONS,
  loadSpecs,
  loadStagingSpecs,
  saveSpec,
  saveStagingSpec,
  saveStagingMeta,
  loadUnknowns,
  saveUnknown,
  nextUnknownId,
  loadKickoff,
  saveKickoff,
  rebuildMatrixFromSpecs,
  type ReqSpec,
  type ReqClauseL4,
  type ReqClauseL5,
  type ReqVerificationPolicy,
  type CaseKind,
  type ProofType,
  type VerifierAuthority,
  type UnknownData,
  type UnknownStatus,
  type UnknownSeverity,
  type UnknownDisposition,
  type RecommendedProbe,
} from './project.js';
import { extractReqArea } from './matrix.js';

export interface ReaObligationTarget {
  location?: string;
  artifact_sha256?: string;
  [key: string]: unknown;
}

export interface ReaObligationInput {
  obligation_id: string;
  title: string;
  description?: string;
  priority?: string;
  status?: string;
  application_layer?: string;
  family?: string;
  screen_id?: string;
  parent_req?: string;
  target?: ReaObligationTarget;
  required_case_kinds?: string[];
  required_verifier_authority?: string;
  residual_unknown_ids?: string[];
  review_evidence_ids?: string[];
  [key: string]: unknown;
}

export interface ReaBindingOwner {
  module_path?: string;
  symbol?: string;
  owner_sha256?: string;
}

export interface ReaBindingFixture {
  fixture_id: string;
  case_kind?: string;
  authority?: string;
  evidence_ids?: string[];
}

export interface ReaBindingInput {
  obligation_id: string;
  owner?: ReaBindingOwner;
  fixtures?: ReaBindingFixture[];
}

export interface ReaUnknownInput {
  unknown_id?: string;
  id?: string;
  source_unknown_id?: string;
  question?: string;
  title?: string;
  summary?: string;
  status?: string;
  severity?: string;
  domain?: string;
  family?: string;
  application_layer?: string;
  blocking_reqs?: string[];
  blocking_obligations?: string[];
  obligation_ids?: string[];
  supporting_evidence_ids?: string[];
  contradicting_evidence_ids?: string[];
  required_authority?: string | null;
  recommended_probes?: Array<{ operation?: string; rationale?: string }>;
  resolution?: {
    disposition?: string;
    rationale?: string;
    evidence_ids?: string[];
    resolved_at?: string;
  } | null;
  [key: string]: unknown;
}

export interface ReaBundleInput {
  evidence_bundle?: {
    records?: Array<Record<string, unknown>>;
    unknowns?: ReaUnknownInput[];
  };
  records?: Array<Record<string, unknown>>;
  unknowns?: ReaUnknownInput[];
  reviewed_obligations?: ReaObligationInput[];
  obligations?: ReaObligationInput[];
  manifest?: {
    bindings?: ReaBindingInput[];
  };
  bindings?: ReaBindingInput[];
  [key: string]: unknown;
}

export interface ImportReaOptions {
  areaPrefix?: string;
  apply?: boolean;
  syncKickoff?: boolean;
  sourceLabel?: string;
}

export interface ImportReaResult {
  applied: boolean;
  reqs_imported: number;
  req_ids: string[];
  unknowns_imported: number;
  unknown_ids: string[];
  kickoff_synced_assets: string[];
  matrix_markdown_path: string | null;
}

/**
 * Derive a 3~5 letter uppercase English domain area prefix.
 */
export function deriveAreaPrefix(
  explicitPrefix?: string,
  ...fallbacks: Array<string | undefined>
): string {
  if (explicitPrefix && explicitPrefix.trim().length > 0) {
    const cleaned = explicitPrefix.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (cleaned.length >= 2) {
      return cleaned.slice(0, 6);
    }
  }

  for (const candidate of fallbacks) {
    if (!candidate || typeof candidate !== 'string') continue;
    const tokens = candidate
      .split(/[^A-Za-z]+/)
      .map((t) => t.trim().toUpperCase())
      .filter((t) => t.length > 0);
    if (tokens.length === 0) continue;

    const first = tokens[0];
    if (first.length >= 3 && first.length <= 5) {
      return first;
    }
    if (first.length > 5) {
      return first.slice(0, 4);
    }
    const combined = tokens.join('');
    if (combined.length >= 3) {
      return combined.slice(0, 4);
    }
  }

  return 'REA';
}

export function buildAreaSeqAllocator(fuguePath: string): (area: string) => string {
  const maxSeqByArea = new Map<string, number>();
  const allExisting = [...loadSpecs(fuguePath), ...loadStagingSpecs(fuguePath)];

  for (const spec of allExisting) {
    const m = spec.id.match(/^REQ-([A-Za-z0-9]+)-(\d+)$/);
    if (m) {
      const area = m[1].toUpperCase();
      const seq = parseInt(m[2], 10);
      if (Number.isFinite(seq)) {
        maxSeqByArea.set(area, Math.max(maxSeqByArea.get(area) ?? 0, seq));
      }
    }
  }

  return (area: string): string => {
    const normArea = area.toUpperCase();
    const next = (maxSeqByArea.get(normArea) ?? 0) + 1;
    maxSeqByArea.set(normArea, next);
    return `REQ-${normArea}-${String(next).padStart(3, '0')}`;
  };
}

function normalizeVerifierAuthority(raw?: string): VerifierAuthority | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().toLowerCase();
  if ((VERIFIER_AUTHORITIES as readonly string[]).includes(trimmed)) {
    return trimmed as VerifierAuthority;
  }
  const aliasMap: Record<string, VerifierAuthority> = {
    'controlled-replay': 'live-observation',
    runtime: 'live-observation',
    live: 'live-observation',
    browser: 'renderer',
    ui: 'renderer',
    api: 'protocol',
    http: 'protocol',
    native: 'native-abi',
    packaged: 'packaged-process',
    process: 'packaged-process',
  };
  return aliasMap[trimmed];
}

function inferProofTypeFromAuthority(authority?: VerifierAuthority): ProofType | undefined {
  if (!authority) return undefined;
  switch (authority) {
    case 'renderer':
      return 'screen';
    case 'protocol':
    case 'integration':
      return 'api';
    case 'e2e':
    case 'live-observation':
    case 'packaged-process':
      return 'e2e';
    case 'unit':
    case 'native-abi':
      return 'unit';
    default:
      return undefined;
  }
}

function normalizePriority(raw?: string, caseCount = 0): string {
  if (raw && typeof raw === 'string') {
    const up = raw.trim().toUpperCase();
    if (['HIGH', 'MEDIUM', 'LOW'].includes(up)) return up;
  }
  return caseCount >= 2 ? 'HIGH' : 'MEDIUM';
}

function alphaSuffix(index: number): string {
  let n = index;
  let out = '';
  do {
    out = String.fromCharCode(97 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

function parseBundleInput(bundleOrPath: string | ReaBundleInput): {
  bundle: ReaBundleInput;
  label: string;
} {
  if (typeof bundleOrPath !== 'string') {
    return { bundle: bundleOrPath, label: 'rea-inline-bundle' };
  }

  const resolved = path.resolve(bundleOrPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`REA bundle file not found: ${bundleOrPath}`);
  }

  const ext = path.extname(resolved).toLowerCase();
  const rawText = fs.readFileSync(resolved, 'utf-8');
  let parsed: unknown;
  if (ext === '.yaml' || ext === '.yml') {
    parsed = loadYaml<ReaBundleInput>(resolved);
  } else {
    parsed = JSON.parse(rawText);
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`Invalid REA bundle structure in ${bundleOrPath} (expected JSON/YAML object)`);
  }

  return {
    bundle: parsed as ReaBundleInput,
    label: path.basename(resolved),
  };
}

/**
 * Deterministically import an REA obligation/evidence bundle into Fugue specs/staging, unknowns, and kickoff.
 */
export function importReaBundleToFugue(
  fuguePath: string,
  bundleOrPath: string | ReaBundleInput,
  opts?: ImportReaOptions,
): ImportReaResult {
  const { bundle, label } = parseBundleInput(bundleOrPath);
  const sourceLabel = opts?.sourceLabel ?? label;
  const apply = opts?.apply === true;
  const syncKickoff = opts?.syncKickoff === true;
  const now = new Date().toISOString();

  const obligations: ReaObligationInput[] = Array.isArray(bundle.reviewed_obligations)
    ? bundle.reviewed_obligations
    : Array.isArray(bundle.obligations)
      ? bundle.obligations
      : [];

  const allBindings: ReaBindingInput[] = [
    ...(Array.isArray(bundle.manifest?.bindings) ? bundle.manifest!.bindings! : []),
    ...(Array.isArray(bundle.bindings) ? bundle.bindings : []),
  ];

  const bindingsByObligation = new Map<string, ReaBindingInput[]>();
  for (const b of allBindings) {
    if (!b || typeof b.obligation_id !== 'string') continue;
    if (!bindingsByObligation.has(b.obligation_id)) {
      bindingsByObligation.set(b.obligation_id, []);
    }
    bindingsByObligation.get(b.obligation_id)!.push(b);
  }

  const allocateReqId = buildAreaSeqAllocator(fuguePath);
  const obligationToReqId = new Map<string, string>();
  const sourceUnkToBlockingReqs = new Map<string, Set<string>>();
  const createdReqs: ReqSpec[] = [];

  for (const obl of obligations) {
    if (!obl || typeof obl.title !== 'string' || !obl.title.trim()) continue;
    const oblId = String(obl.obligation_id ?? '').trim() || `obl_${createdReqs.length + 1}`;
    const area = deriveAreaPrefix(opts?.areaPrefix, obl.family, obl.application_layer);
    const reqId = allocateReqId(area);
    obligationToReqId.set(oblId, reqId);

    const matchedBindings = bindingsByObligation.get(oblId) ?? [];

    // 1. Symbol-precise code_refs from manifest.bindings[].owner
    const codeRefs: string[] = [];
    const allFixtures: ReaBindingFixture[] = [];
    for (const b of matchedBindings) {
      if (b.owner?.module_path) {
        const modPath = b.owner.module_path.trim();
        const sym = b.owner.symbol?.trim();
        const formatted = sym ? `${modPath}#${sym}` : modPath;
        if (formatted && !codeRefs.includes(formatted)) {
          codeRefs.push(formatted);
        }
      }
      if (Array.isArray(b.fixtures)) {
        allFixtures.push(...b.fixtures);
      }
    }
    if (codeRefs.length === 0 && obl.target?.location?.trim()) {
      codeRefs.push(obl.target.location.trim());
    }

    // 2. Normalize required_case_kinds & authority
    const validCaseKinds: CaseKind[] = (obl.required_case_kinds ?? []).filter(
      (k): k is CaseKind =>
        typeof k === 'string' && (CASE_KINDS as readonly string[]).includes(k),
    );
    const authority = normalizeVerifierAuthority(obl.required_verifier_authority);
    const defaultProofType = inferProofTypeFromAuthority(authority);

    // 3. Build L4-01 -> L5-01a, L5-01b... structured clauses & link fixtures
    const l5Items: ReqClauseL5[] = [];
    const testRefsSet = new Set<string>();

    const effectiveCaseKinds: CaseKind[] =
      validCaseKinds.length > 0 ? validCaseKinds : ['positive'];

    effectiveCaseKinds.forEach((ck, idx) => {
      const l5Id = `L5-01${alphaSuffix(idx)}`;
      const matchedFixture = allFixtures.find((f) => f.case_kind === ck);
      const evidenceId =
        matchedFixture &&
        Array.isArray(matchedFixture.evidence_ids) &&
        matchedFixture.evidence_ids.length > 0 &&
        typeof matchedFixture.evidence_ids[0] === 'string' &&
        matchedFixture.evidence_ids[0].trim().length > 0
          ? matchedFixture.evidence_ids[0].trim()
          : undefined;

      if (matchedFixture?.fixture_id?.trim()) {
        testRefsSet.add(matchedFixture.fixture_id.trim());
      }

      l5Items.push({
        id: l5Id,
        rule: `Verify "${obl.title.trim()}" satisfies ${ck} obligation behavior`,
        case_kind: ck,
        ...(defaultProofType ? { proof_type: defaultProofType } : {}),
        ...(matchedFixture?.fixture_id?.trim()
          ? { test_ref: matchedFixture.fixture_id.trim() }
          : {}),
        ...(evidenceId ? { evidence_id: evidenceId } : {}),
      });
    });

    for (const f of allFixtures) {
      if (f?.fixture_id?.trim()) {
        testRefsSet.add(f.fixture_id.trim());
      }
    }

    const l4Clause: ReqClauseL4 = {
      id: 'L4-01',
      title: obl.title.trim(),
      ...(obl.screen_id ? { screen_id: obl.screen_id } : {}),
      items: l5Items,
    };

    const reviewEvidenceIds = Array.isArray(obl.review_evidence_ids)
      ? obl.review_evidence_ids.filter((e): e is string => typeof e === 'string' && e.trim().length > 0)
      : [];

    const verificationPolicy: ReqVerificationPolicy = {
      ...(validCaseKinds.length > 0 ? { required_case_kinds: validCaseKinds } : {}),
      ...(authority ? { required_authority: authority } : {}),
      confidence: 'observed',
      evidence_ids: reviewEvidenceIds,
    };

    // Track residual_unknown_ids -> reqId reverse link
    for (const unkRef of obl.residual_unknown_ids ?? []) {
      if (typeof unkRef !== 'string' || !unkRef.trim()) continue;
      const key = unkRef.trim();
      if (!sourceUnkToBlockingReqs.has(key)) {
        sourceUnkToBlockingReqs.set(key, new Set());
      }
      sourceUnkToBlockingReqs.get(key)!.add(reqId);
    }

    const reqSpec: ReqSpec = {
      id: reqId,
      title: obl.title.trim(),
      priority: normalizePriority(obl.priority, validCaseKinds.length),
      description:
        obl.description?.trim() ||
        `Reverse-engineered REA obligation (${oblId}): ${obl.title.trim()}`,
      status: obl.status?.trim().toUpperCase() || 'DRAFT',
      created: now,
      code_refs: codeRefs,
      test_refs: [...testRefsSet],
      source: {
        file: sourceLabel,
        section: oblId,
      },
      detail_level: 2,
      depth_level: 3,
      ...(obl.parent_req ? { parent_req: obl.parent_req } : {}),
      clauses: [l4Clause],
      verification_policy: verificationPolicy,
      origin: 'REA_OBLIGATION',
    };

    createdReqs.push(reqSpec);
  }

  // Persist REQs to specs/ (when apply=true) or staging/ (default)
  if (apply) {
    for (const req of createdReqs) {
      saveSpec(fuguePath, req, 'rea-importer', `Imported from REA bundle (${sourceLabel})`);
    }
  } else {
    for (const req of createdReqs) {
      saveStagingSpec(fuguePath, req);
    }
    const totalStaged = loadStagingSpecs(fuguePath).length;
    saveStagingMeta(fuguePath, {
      timestamp: now,
      conductor: 'rea-importer',
      model_assignments: [],
      total_reqs: totalStaged,
    });
  }

  // 4. Convert REA unknowns -> .fugue/unknowns/UNK-NNN.yaml
  const rawUnknownList: ReaUnknownInput[] = [
    ...(Array.isArray(bundle.evidence_bundle?.unknowns) ? bundle.evidence_bundle!.unknowns! : []),
    ...(Array.isArray(bundle.unknowns) ? bundle.unknowns : []),
  ];

  // Ensure any residual_unknown_ids referenced by obligations but omitted from unknowns[] are still materialized
  const seenRawUnkKeys = new Set<string>();
  const dedupedRawUnknowns: ReaUnknownInput[] = [];
  for (const u of rawUnknownList) {
    if (!u || typeof u !== 'object') continue;
    const key = String(u.unknown_id ?? u.source_unknown_id ?? u.id ?? '').trim();
    if (key) {
      if (seenRawUnkKeys.has(key)) continue;
      seenRawUnkKeys.add(key);
    }
    dedupedRawUnknowns.push(u);
  }

  for (const [refUnkId] of sourceUnkToBlockingReqs) {
    if (!seenRawUnkKeys.has(refUnkId)) {
      seenRawUnkKeys.add(refUnkId);
      dedupedRawUnknowns.push({
        unknown_id: refUnkId,
        question: `Residual unknown ${refUnkId} referenced by REA obligation ledger`,
        status: 'open',
        severity: 'high',
      });
    }
  }

  const existingUnknowns = loadUnknowns(fuguePath);
  const existingBySourceId = new Map<string, UnknownData>();
  for (const ext of existingUnknowns) {
    if (ext.source_unknown_id) {
      existingBySourceId.set(ext.source_unknown_id, ext);
    }
  }

  const savedUnknowns: UnknownData[] = [];

  for (const rawUnk of dedupedRawUnknowns) {
    const sourceId = String(
      rawUnk.unknown_id ?? rawUnk.source_unknown_id ?? rawUnk.id ?? '',
    ).trim();
    const existingUnk = sourceId ? existingBySourceId.get(sourceId) : undefined;
    const unkId =
      existingUnk?.id ??
      (rawUnk.id && /^UNK-\d+$/.test(rawUnk.id.trim())
        ? rawUnk.id.trim()
        : nextUnknownId(fuguePath));

    const blockingSet = new Set<string>(existingUnk?.blocking_reqs ?? []);
    if (sourceId && sourceUnkToBlockingReqs.has(sourceId)) {
      for (const rid of sourceUnkToBlockingReqs.get(sourceId)!) {
        blockingSet.add(rid);
      }
    }
    for (const ref of [
      ...(rawUnk.blocking_reqs ?? []),
      ...(rawUnk.blocking_obligations ?? []),
      ...(rawUnk.obligation_ids ?? []),
    ]) {
      if (typeof ref !== 'string' || !ref.trim()) continue;
      const mapped = obligationToReqId.get(ref.trim()) ?? ref.trim();
      blockingSet.add(mapped);
    }

    const blockingReqs = [...blockingSet].sort();
    const inferredDomain =
      blockingReqs.length > 0 && blockingReqs[0].startsWith('REQ-')
        ? extractReqArea(blockingReqs[0])
        : deriveAreaPrefix(
            opts?.areaPrefix,
            rawUnk.domain,
            rawUnk.family,
            rawUnk.application_layer,
          );

    const rawStatus = String(rawUnk.status ?? 'open').trim().toLowerCase();
    let status: UnknownStatus = (UNKNOWN_STATUSES as readonly string[]).includes(rawStatus)
      ? (rawStatus as UnknownStatus)
      : 'open';

    const rawSeverity = String(rawUnk.severity ?? 'high').trim().toLowerCase();
    const severity: UnknownSeverity = (UNKNOWN_SEVERITIES as readonly string[]).includes(
      rawSeverity,
    )
      ? (rawSeverity as UnknownSeverity)
      : 'high';

    const question =
      (rawUnk.question ?? rawUnk.title ?? rawUnk.summary ?? '').trim() ||
      `Unresolved legacy behavior (${sourceId || unkId})`;

    const probes: RecommendedProbe[] | undefined = Array.isArray(rawUnk.recommended_probes)
      ? rawUnk.recommended_probes
          .filter(
            (p) =>
              p &&
              typeof p.operation === 'string' &&
              p.operation.trim().length > 0 &&
              typeof p.rationale === 'string' &&
              p.rationale.trim().length > 0,
          )
          .map((p) => ({
            operation: p.operation!.trim(),
            rationale: p.rationale!.trim(),
          }))
      : undefined;

    let resolution: UnknownData['resolution'] = undefined;
    if (rawUnk.resolution && typeof rawUnk.resolution === 'object') {
      const disp = String(rawUnk.resolution.disposition ?? '').trim().toLowerCase();
      const rat = String(rawUnk.resolution.rationale ?? '').trim();
      const evIds = Array.isArray(rawUnk.resolution.evidence_ids)
        ? rawUnk.resolution.evidence_ids.filter(
            (e): e is string => typeof e === 'string' && e.trim().length > 0,
          )
        : [];
      const dispValid = (UNKNOWN_DISPOSITIONS as readonly string[]).includes(disp);
      const failClosedOk = disp !== 'verified' || evIds.length >= 1;
      if (dispValid && rat && failClosedOk) {
        resolution = {
          disposition: disp as UnknownDisposition,
          rationale: rat,
          evidence_ids: evIds,
          ...(rawUnk.resolution.resolved_at
            ? { resolved_at: String(rawUnk.resolution.resolved_at) }
            : {}),
        };
      } else if (status === 'resolved') {
        // Fail-closed: never mark resolved without valid disposition + evidence
        status = 'open';
      }
    } else if (status === 'resolved') {
      status = 'open';
    }

    const unknownRecord: UnknownData = {
      id: unkId,
      ...(sourceId ? { source_unknown_id: sourceId } : {}),
      question,
      status,
      severity,
      domain: inferredDomain,
      blocking_reqs: blockingReqs,
      ...(Array.isArray(rawUnk.supporting_evidence_ids)
        ? { supporting_evidence_ids: rawUnk.supporting_evidence_ids.map(String) }
        : {}),
      ...(Array.isArray(rawUnk.contradicting_evidence_ids)
        ? { contradicting_evidence_ids: rawUnk.contradicting_evidence_ids.map(String) }
        : {}),
      ...(rawUnk.required_authority !== undefined
        ? { required_authority: rawUnk.required_authority }
        : {}),
      ...(probes && probes.length > 0 ? { recommended_probes: probes } : {}),
      ...(resolution ? { resolution } : {}),
      created_at: existingUnk?.created_at ?? now,
      updated_at: now,
    };

    saveUnknown(fuguePath, unknownRecord);
    if (sourceId) {
      existingBySourceId.set(sourceId, unknownRecord);
    }
    savedUnknowns.push(unknownRecord);
  }

  // 5. Optional syncKickoff: mirror unresolved unknowns into kickoff.missing_client_assets as AST-REA-NNN
  const kickoffSyncedAssets: string[] = [];
  if (syncKickoff) {
    const kickoff = loadKickoff(fuguePath);
    if (kickoff) {
      kickoff.missing_client_assets = Array.isArray(kickoff.missing_client_assets)
        ? kickoff.missing_client_assets
        : [];

      let maxAstSeq = kickoff.missing_client_assets.reduce((max, asset) => {
        const m = asset.id.match(/^AST-REA-(\d+)$/);
        return m ? Math.max(max, parseInt(m[1], 10)) : max;
      }, 0);

      const allActiveUnknowns = loadUnknowns(fuguePath).filter(
        (u) => u.status !== 'resolved',
      );

      for (const unk of allActiveUnknowns) {
        const markerTag = `[${unk.id}]`;
        const alreadyExists = kickoff.missing_client_assets.some(
          (a) =>
            a.title.includes(markerTag) ||
            (unk.source_unknown_id && a.title.includes(unk.source_unknown_id)),
        );
        if (alreadyExists) continue;

        maxAstSeq += 1;
        const assetId = `AST-REA-${String(maxAstSeq).padStart(3, '0')}`;
        const blockingAreas = [
          ...new Set(
            unk.blocking_reqs.length > 0
              ? unk.blocking_reqs.map((r) => extractReqArea(r))
              : [unk.domain],
          ),
        ];

        kickoff.missing_client_assets.push({
          id: assetId,
          title: `${markerTag} ${unk.question}`,
          owner: '발주처 / 현행 시스템 담당자',
          blocking_areas: blockingAreas,
          status: 'REQUESTED',
          requested_at: now,
        });
        kickoffSyncedAssets.push(assetId);
      }

      if (kickoffSyncedAssets.length > 0) {
        saveKickoff(fuguePath, kickoff);
      }
    }
  }

  // 6. Rebuild matrix.yaml and MATRIX.md immediately when apply=true
  let matrixMarkdownPath: string | null = null;
  if (apply) {
    const rebuilt = rebuildMatrixFromSpecs(fuguePath);
    matrixMarkdownPath = rebuilt.outPath;
  }

  return {
    applied: apply,
    reqs_imported: createdReqs.length,
    req_ids: createdReqs.map((r) => r.id),
    unknowns_imported: savedUnknowns.length,
    unknown_ids: savedUnknowns.map((u) => u.id),
    kickoff_synced_assets: kickoffSyncedAssets,
    matrix_markdown_path: matrixMarkdownPath,
  };
}
