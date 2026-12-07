/**
 * Deterministic S3 L1~L5 Requirement Tree Importer (`fugue plan import-tree <treeFile>`).
 *
 * Converts bid/proposal S3 requirement trees (`{ area_default?, nodes: [...] }`, including
 * L1/L2 parents, L3 functional specs, L4/L5 structured clauses, and `X-` hidden constraints)
 * into atomic `.fugue/specs/REQ-*.yaml` (or `.fugue/staging/`) and compiles `matrix.yaml` + `MATRIX.md`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { loadYaml } from '../utils/yaml.js';
import {
  CASE_KINDS,
  PROOF_TYPES,
  saveSpec,
  saveStagingSpec,
  saveStagingMeta,
  loadStagingSpecs,
  rebuildMatrixFromSpecs,
  type ReqSpec,
  type ReqClauseL4,
  type ReqClauseL5,
  type ReqDepthLevel,
  type CaseKind,
  type ProofType,
  type ReqVerificationPolicy,
} from './project.js';
import { buildAreaSeqAllocator, deriveAreaPrefix } from './rea-importer.js';

export interface S3TreeNode {
  id?: string;
  level?: number;
  depth_level?: number;
  parent_req?: string;
  area?: string;
  domain?: string;
  title?: string;
  name?: string;
  rule?: string;
  description?: string;
  priority?: string;
  status?: string;
  screen_id?: string;
  locked_actions?: string[];
  case_kind?: string;
  proof_type?: string;
  test_ref?: string;
  evidence_id?: string;
  code_refs?: string[];
  test_refs?: string[];
  policy_ref?: string;
  verification_policy?: ReqVerificationPolicy;
  clauses?: ReqClauseL4[];
  hidden_constraints?: S3TreeNode[];
  items?: S3TreeNode[];
  children?: S3TreeNode[];
  [key: string]: unknown;
}

export interface S3RequirementTreeInput {
  area_default?: string;
  project_name?: string;
  nodes: S3TreeNode[];
  hidden_constraints?: S3TreeNode[];
  [key: string]: unknown;
}

export interface ImportTreeOptions {
  areaPrefix?: string;
  apply?: boolean;
  sourceLabel?: string;
}

export interface ImportTreeResult {
  applied: boolean;
  reqs_imported: number;
  req_ids: string[];
  l4_clauses_total: number;
  l5_items_total: number;
  matrix_markdown_path: string | null;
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

function isHiddenConstraintId(id?: string): boolean {
  return typeof id === 'string' && /^X[-_0-9A-Za-z]/i.test(id.trim()) && id.trim().toUpperCase().startsWith('X-');
}

function isL4OrL5ClauseNode(node: S3TreeNode, fallbackLevel: number): boolean {
  const lvl = typeof node.level === 'number' ? node.level : fallbackLevel;
  if (lvl >= 4) return true;
  const idUpper = (node.id ?? '').trim().toUpperCase();
  if (idUpper.startsWith('L4-') || idUpper.startsWith('L5-')) return true;
  return false;
}

function normalizeCaseKind(raw?: string, isHiddenConstraint = false): CaseKind | undefined {
  if (raw && typeof raw === 'string') {
    const low = raw.trim().toLowerCase();
    if ((CASE_KINDS as readonly string[]).includes(low)) {
      return low as CaseKind;
    }
  }
  return isHiddenConstraint ? 'negative' : undefined;
}

function normalizeProofType(raw?: string): ProofType | undefined {
  if (raw && typeof raw === 'string') {
    const low = raw.trim().toLowerCase();
    if ((PROOF_TYPES as readonly string[]).includes(low)) {
      return low as ProofType;
    }
  }
  return undefined;
}

function clampDepthLevel(lvl: number): ReqDepthLevel {
  if (lvl <= 1) return 1;
  if (lvl === 2) return 2;
  if (lvl === 3) return 3;
  if (lvl === 4) return 4;
  return 5;
}

function normalizePriority(raw?: string): string {
  if (raw && typeof raw === 'string') {
    const up = raw.trim().toUpperCase();
    if (['HIGH', 'MEDIUM', 'LOW'].includes(up)) return up;
  }
  return 'MEDIUM';
}

function parseTreeInput(treeOrPath: string | S3RequirementTreeInput | S3TreeNode[]): {
  tree: S3RequirementTreeInput;
  label: string;
} {
  if (typeof treeOrPath !== 'string') {
    if (Array.isArray(treeOrPath)) {
      return { tree: { nodes: treeOrPath }, label: 's3-inline-tree' };
    }
    return { tree: treeOrPath, label: 's3-inline-tree' };
  }

  const resolved = path.resolve(treeOrPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Requirement tree file not found: ${treeOrPath}`);
  }

  const ext = path.extname(resolved).toLowerCase();
  let parsed: unknown;
  if (ext === '.json') {
    parsed = JSON.parse(fs.readFileSync(resolved, 'utf-8'));
  } else {
    parsed = loadYaml(resolved);
  }

  if (Array.isArray(parsed)) {
    return {
      tree: { nodes: parsed as S3TreeNode[] },
      label: path.basename(resolved),
    };
  }

  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error(`Invalid S3 tree structure in ${treeOrPath}`);
  }

  const obj = parsed as Record<string, unknown>;
  if (!Array.isArray(obj.nodes)) {
    throw new Error(`Invalid S3 tree in ${treeOrPath}: expected "nodes" array`);
  }

  return {
    tree: obj as S3RequirementTreeInput,
    label: path.basename(resolved),
  };
}

function buildL5Item(
  raw: S3TreeNode,
  clauseIdx: number,
  itemIdx: number,
  isHidden = false,
): ReqClauseL5 {
  const defaultId = `L5-${String(clauseIdx + 1).padStart(2, '0')}${alphaSuffix(itemIdx)}`;
  const id = (raw.id && raw.id.trim()) || defaultId;
  const rule =
    (raw.rule ?? raw.title ?? raw.name ?? raw.description ?? '').trim() ||
    `Acceptance criterion ${id}`;
  const caseKind = normalizeCaseKind(raw.case_kind, isHidden);
  const proofType = normalizeProofType(raw.proof_type);

  return {
    id,
    rule,
    ...(caseKind ? { case_kind: caseKind } : {}),
    ...(proofType ? { proof_type: proofType } : {}),
    ...(raw.test_ref?.trim() ? { test_ref: raw.test_ref.trim() } : {}),
    ...(raw.evidence_id?.trim() ? { evidence_id: raw.evidence_id.trim() } : {}),
  };
}

function buildClausesForReqNode(
  node: S3TreeNode,
  inheritedScreenId?: string,
): { clauses: ReqClauseL4[]; clauseTestRefs: string[] } {
  const clauses: ReqClauseL4[] = [];
  const clauseTestRefs: string[] = [];
  const effectiveScreenId = node.screen_id?.trim() || inheritedScreenId;

  // 1. Pre-structured clauses on the node
  if (Array.isArray(node.clauses) && node.clauses.length > 0) {
    node.clauses.forEach((c, cIdx) => {
      const cId = (c.id && c.id.trim()) || `L4-${String(cIdx + 1).padStart(2, '0')}`;
      const items: ReqClauseL5[] = (c.items ?? []).map((it, iIdx) => {
        const built = buildL5Item(it as unknown as S3TreeNode, cIdx, iIdx, isHiddenConstraintId(cId));
        if (built.test_ref) clauseTestRefs.push(built.test_ref);
        return built;
      });
      clauses.push({
        id: cId,
        title: (c.title && c.title.trim()) || node.title || node.name || cId,
        ...(c.screen_id || effectiveScreenId
          ? { screen_id: (c.screen_id || effectiveScreenId)! }
          : {}),
        ...(Array.isArray(c.locked_actions) && c.locked_actions.length > 0
          ? { locked_actions: c.locked_actions }
          : {}),
        items,
      });
    });
  }

  // 2. Child / item L4 -> L5 subtrees
  const subNodes = [...(node.children ?? []), ...(node.items ?? [])];
  if (subNodes.length > 0) {
    // Check if subNodes are directly L5 items (level === 5 or id starts with L5- or has rule without children)
    const allDirectL5 = subNodes.every((sn) => {
      const idUp = (sn.id ?? '').trim().toUpperCase();
      const hasNested = (sn.children?.length ?? 0) > 0 || (sn.items?.length ?? 0) > 0;
      return (sn.level === 5 || idUp.startsWith('L5-') || (Boolean(sn.rule) && !sn.title)) && !hasNested;
    });

    if (allDirectL5) {
      const cIdx = clauses.length;
      const items = subNodes.map((sn, iIdx) => {
        const built = buildL5Item(sn, cIdx, iIdx, isHiddenConstraintId(sn.id));
        if (built.test_ref) clauseTestRefs.push(built.test_ref);
        return built;
      });
      clauses.push({
        id: `L4-${String(cIdx + 1).padStart(2, '0')}`,
        title: (node.title ?? node.name ?? 'Core Behavior').trim(),
        ...(effectiveScreenId ? { screen_id: effectiveScreenId } : {}),
        ...(Array.isArray(node.locked_actions) && node.locked_actions.length > 0
          ? { locked_actions: node.locked_actions }
          : {}),
        items,
      });
    } else {
      for (const sn of subNodes) {
        const cIdx = clauses.length;
        const isHidden = isHiddenConstraintId(sn.id);
        const cId =
          (sn.id && sn.id.trim()) ||
          (isHidden
            ? `L4-X${String(cIdx + 1).padStart(2, '0')}`
            : `L4-${String(cIdx + 1).padStart(2, '0')}`);
        const cTitle =
          (sn.title ?? sn.name ?? sn.rule ?? cId).trim();
        const rawL5List = [...(sn.items ?? []), ...(sn.children ?? [])];
        const items: ReqClauseL5[] =
          rawL5List.length > 0
            ? rawL5List.map((l5, iIdx) => {
                const built = buildL5Item(l5, cIdx, iIdx, isHidden || isHiddenConstraintId(l5.id));
                if (built.test_ref) clauseTestRefs.push(built.test_ref);
                return built;
              })
            : [
                (() => {
                  const single = buildL5Item(
                    {
                      id: `L5-${String(cIdx + 1).padStart(2, '0')}a`,
                      rule: sn.rule ?? sn.description ?? cTitle,
                      case_kind: sn.case_kind,
                      proof_type: sn.proof_type,
                      test_ref: sn.test_ref,
                      evidence_id: sn.evidence_id,
                    },
                    cIdx,
                    0,
                    isHidden,
                  );
                  if (single.test_ref) clauseTestRefs.push(single.test_ref);
                  return single;
                })(),
              ];

        const screenId = sn.screen_id?.trim() || effectiveScreenId;
        const lockedActions =
          Array.isArray(sn.locked_actions) && sn.locked_actions.length > 0
            ? sn.locked_actions
            : undefined;

        clauses.push({
          id: cId,
          title: cTitle,
          ...(screenId ? { screen_id: screenId } : {}),
          ...(lockedActions ? { locked_actions: lockedActions } : {}),
          items,
        });
      }
    }
  }

  // 3. Inline hidden_constraints attached directly to this REQ node
  for (const hc of node.hidden_constraints ?? []) {
    const cIdx = clauses.length;
    const cId = (hc.id && hc.id.trim()) || `L4-X${String(cIdx + 1).padStart(2, '0')}`;
    const cTitle = (hc.title ?? hc.name ?? hc.rule ?? 'Hidden Constraint Guardrail').trim();
    const rawL5 = [...(hc.items ?? []), ...(hc.children ?? [])];
    const items: ReqClauseL5[] =
      rawL5.length > 0
        ? rawL5.map((it, iIdx) => {
            const built = buildL5Item(it, cIdx, iIdx, true);
            if (built.test_ref) clauseTestRefs.push(built.test_ref);
            return built;
          })
        : [
            (() => {
              const single = buildL5Item(
                {
                  id: `L5-${String(cIdx + 1).padStart(2, '0')}a`,
                  rule: hc.rule ?? hc.description ?? cTitle,
                  case_kind: hc.case_kind ?? 'negative',
                  proof_type: hc.proof_type,
                  test_ref: hc.test_ref,
                  evidence_id: hc.evidence_id,
                },
                cIdx,
                0,
                true,
              );
              if (single.test_ref) clauseTestRefs.push(single.test_ref);
              return single;
            })(),
          ];

    clauses.push({
      id: cId,
      title: cTitle,
      ...(hc.screen_id || effectiveScreenId
        ? { screen_id: (hc.screen_id || effectiveScreenId)! }
        : {}),
      ...(Array.isArray(hc.locked_actions) && hc.locked_actions.length > 0
        ? { locked_actions: hc.locked_actions }
        : {}),
      items,
    });
  }

  // 4. If an X-* standalone node had no clauses/children at all, wrap its rule into L4/L5
  if (clauses.length === 0 && (isHiddenConstraintId(node.id) || node.rule)) {
    const single = buildL5Item(
      {
        id: 'L5-01a',
        rule: node.rule ?? node.description ?? node.title ?? 'Verify requirement constraint',
        case_kind: node.case_kind,
        proof_type: node.proof_type,
        test_ref: node.test_ref,
        evidence_id: node.evidence_id,
      },
      0,
      0,
      isHiddenConstraintId(node.id),
    );
    if (single.test_ref) clauseTestRefs.push(single.test_ref);
    clauses.push({
      id: isHiddenConstraintId(node.id) ? node.id!.trim() : 'L4-01',
      title: (node.title ?? node.name ?? node.rule ?? 'Requirement Rule').trim(),
      ...(effectiveScreenId ? { screen_id: effectiveScreenId } : {}),
      ...(Array.isArray(node.locked_actions) && node.locked_actions.length > 0
        ? { locked_actions: node.locked_actions }
        : {}),
      items: [single],
    });
  }

  return { clauses, clauseTestRefs };
}

/**
 * Deterministically import an S3 L1~L5 requirement tree into Fugue specs/staging and compile MATRIX.md.
 */
export function importTreeToFugue(
  fuguePath: string,
  treeOrPath: string | S3RequirementTreeInput | S3TreeNode[],
  opts?: ImportTreeOptions,
): ImportTreeResult {
  const { tree, label } = parseTreeInput(treeOrPath);
  const sourceLabel = opts?.sourceLabel ?? label;
  const apply = opts?.apply === true;
  const now = new Date().toISOString();

  const defaultArea = deriveAreaPrefix(opts?.areaPrefix, tree.area_default, 'GEN');
  const allocateReqId = buildAreaSeqAllocator(fuguePath);
  const createdReqs: ReqSpec[] = [];

  function emitReqFromNode(
    node: S3TreeNode,
    inferredDepth: number,
    parentReqId: string | undefined,
    inheritedArea: string,
    inheritedScreenId?: string,
  ): void {
    const area = deriveAreaPrefix(
      opts?.areaPrefix,
      node.area,
      node.domain,
      inheritedArea,
      defaultArea,
    );
    const rawNodeId = node.id?.trim();
    const reqId =
      rawNodeId && /^REQ-[A-Z0-9]+-\d{3,}$/.test(rawNodeId)
        ? rawNodeId
        : allocateReqId(area);

    const effectiveParent =
      node.parent_req?.trim() ||
      parentReqId ||
      (rawNodeId && rawNodeId !== reqId ? rawNodeId : undefined);

    const depth = clampDepthLevel(
      typeof node.depth_level === 'number'
        ? node.depth_level
        : typeof node.level === 'number'
          ? node.level
          : inferredDepth,
    );

    const title = (node.title ?? node.name ?? node.rule ?? reqId).trim();
    const { clauses, clauseTestRefs } = buildClausesForReqNode(node, inheritedScreenId);

    const codeRefs = Array.isArray(node.code_refs)
      ? [...new Set(node.code_refs.map((r) => String(r).trim()).filter(Boolean))]
      : [];
    const testRefs = [
      ...new Set([
        ...(Array.isArray(node.test_refs)
          ? node.test_refs.map((r) => String(r).trim()).filter(Boolean)
          : []),
        ...clauseTestRefs,
      ]),
    ];

    const description =
      node.description?.trim() ||
      node.rule?.trim() ||
      (clauses.length > 0
        ? `${title} (${clauses.length} L4 clauses)`
        : title);

    const reqSpec: ReqSpec = {
      id: reqId,
      title,
      priority: normalizePriority(node.priority),
      description,
      status: node.status?.trim().toUpperCase() || 'DRAFT',
      created: now,
      code_refs: codeRefs,
      test_refs: testRefs,
      source: {
        file: sourceLabel,
        section: rawNodeId ?? title,
      },
      detail_level: clauses.length > 0 ? 2 : 1,
      depth_level: depth,
      ...(effectiveParent ? { parent_req: effectiveParent } : {}),
      ...(node.policy_ref ? { policy_ref: node.policy_ref } : {}),
      ...(clauses.length > 0 ? { clauses } : {}),
      ...(node.verification_policy ? { verification_policy: node.verification_policy } : {}),
      origin: isHiddenConstraintId(rawNodeId) ? 'S3_HIDDEN_CONSTRAINT' : 'S3_TREE',
    };

    createdReqs.push(reqSpec);
  }

  function walkNode(
    node: S3TreeNode,
    currentDepth: number,
    parentReqId: string | undefined,
    inheritedArea: string,
    inheritedScreenId?: string,
  ): void {
    if (!node || typeof node !== 'object') return;

    const nextArea = node.area?.trim() || node.domain?.trim() || inheritedArea;
    const nextScreen = node.screen_id?.trim() || inheritedScreenId;

    // Standalone X-* hidden constraint at L1/L2/root level -> emit atomic guardrail REQ
    if (isHiddenConstraintId(node.id)) {
      emitReqFromNode(node, 3, parentReqId, nextArea, nextScreen);
      return;
    }

    const lvl = typeof node.level === 'number' ? node.level : currentDepth;
    if (Array.isArray(node.clauses) && node.clauses.length > 0) {
      emitReqFromNode(node, lvl, parentReqId, nextArea, nextScreen);
      return;
    }

    if (lvl >= 3) {
      emitReqFromNode(node, lvl, parentReqId, nextArea, nextScreen);
      return;
    }

    // L1 or L2 node: inspect children to decide whether to recurse into L2/L3 or emit directly
    const subNodes = [...(node.children ?? []), ...(node.items ?? [])];
    if (subNodes.length === 0) {
      emitReqFromNode(node, lvl, parentReqId, nextArea, nextScreen);
      return;
    }

    const nonHiddenChildren = subNodes.filter((c) => !isHiddenConstraintId(c.id));
    const hasFunctionalL2OrL3Children =
      nonHiddenChildren.length > 0 &&
      nonHiddenChildren.some((c) => !isL4OrL5ClauseNode(c, lvl + 1));

    if (hasFunctionalL2OrL3Children) {
      const containerId = node.id?.trim() || parentReqId;
      for (const child of subNodes) {
        walkNode(child, lvl + 1, containerId, nextArea, nextScreen);
      }
      for (const hc of node.hidden_constraints ?? []) {
        emitReqFromNode(hc, 3, containerId, hc.area?.trim() || nextArea, hc.screen_id?.trim() || nextScreen);
      }
    } else {
      emitReqFromNode(node, lvl, parentReqId, nextArea, nextScreen);
    }
  }

  for (const rootNode of tree.nodes) {
    walkNode(rootNode, 1, undefined, defaultArea, undefined);
  }

  for (const topHc of tree.hidden_constraints ?? []) {
    emitReqFromNode(topHc, 3, undefined, topHc.area?.trim() || defaultArea, topHc.screen_id);
  }

  let l4Total = 0;
  let l5Total = 0;
  for (const r of createdReqs) {
    if (Array.isArray(r.clauses)) {
      l4Total += r.clauses.length;
      for (const c of r.clauses) {
        l5Total += Array.isArray(c.items) ? c.items.length : 0;
      }
    }
  }

  let matrixMarkdownPath: string | null = null;
  if (apply) {
    for (const req of createdReqs) {
      saveSpec(fuguePath, req, 'tree-importer', `Imported from S3 tree (${sourceLabel})`);
    }
    const rebuilt = rebuildMatrixFromSpecs(fuguePath);
    matrixMarkdownPath = rebuilt.outPath;
  } else {
    for (const req of createdReqs) {
      saveStagingSpec(fuguePath, req);
    }
    const totalStaged = loadStagingSpecs(fuguePath).length;
    saveStagingMeta(fuguePath, {
      timestamp: now,
      conductor: 'tree-importer',
      model_assignments: [],
      total_reqs: totalStaged,
    });
  }

  return {
    applied: apply,
    reqs_imported: createdReqs.length,
    req_ids: createdReqs.map((r) => r.id),
    l4_clauses_total: l4Total,
    l5_items_total: l5Total,
    matrix_markdown_path: matrixMarkdownPath,
  };
}
