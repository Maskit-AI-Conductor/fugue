/**
 * FUGUE .fugue/ v3 & v3.1 runtime schema types and zero-dependency validators.
 *
 * Covers:
 * - KickoffData (.fugue/kickoff.yaml)
 * - TaskData v3 (.fugue/tasks/TASK-NNN.yaml)
 * - RulePatchData (.fugue/changes/RULE-PATCH-NNN.yaml)
 * - ReqSpec v3.1 (.fugue/specs/REQ-*.yaml — L1~L5 clauses & REA verification_policy)
 * - UnknownData v3.1 (.fugue/unknowns/UNK-NNN.yaml — Fail-Closed residual unknowns ledger)
 */

export interface ValidationResult {
  ok: boolean;
  errors: string[];
}

export interface ValidateOptions {
  throwOnError?: boolean;
}

export class SchemaValidationError extends Error {
  public readonly schemaName: string;
  public readonly errors: string[];

  constructor(schemaName: string, errors: string[]) {
    super(`SchemaValidationError [${schemaName}]: ${errors.join('; ')}`);
    this.name = 'SchemaValidationError';
    this.schemaName = schemaName;
    this.errors = errors;
  }
}

// =============================================
// 1. KickoffData (.fugue/kickoff.yaml)
// =============================================

export const INTAKE_MODES = ['RFP_READY', 'REVERSE_PLAN', 'CONTRACT_PLUS_LEGACY'] as const;
export type IntakeMode = (typeof INTAKE_MODES)[number];

export const SERVICE_TRACKS = ['INTERNAL_SI', 'CTO_ADVISORY', 'DEV_SUBSCRIPTION'] as const;
export type ServiceTrack = (typeof SERVICE_TRACKS)[number];

export const MISSING_ASSET_STATUSES = ['REQUESTED', 'RECEIVED', 'WAIVED'] as const;
export type MissingAssetStatus = (typeof MISSING_ASSET_STATUSES)[number];

export interface WbsMilestone {
  id: string;
  month_code: string;
  title: string;
  progress_pct: number;
  linked_task_ids: string[];
}

export interface MissingClientAsset {
  id: string;
  title: string;
  owner: string;
  blocking_areas: string[];
  status: MissingAssetStatus;
  requested_at: string;
  received_at?: string;
}

export interface KickoffData {
  version: number;
  project_id: string;
  project_name?: string;
  intake_mode: IntakeMode;
  service_track: ServiceTrack;
  sources: {
    contract_doc?: string;
    rfp_doc?: string;
    legacy_site_url?: string;
    snapshot_ref?: string;
  };
  deliverable_profile: {
    standard: string;
    required_deliverables: string[];
  };
  wbs_milestones?: WbsMilestone[];
  missing_client_assets: MissingClientAsset[];
  [key: string]: unknown;
}

// =============================================
// 2. TaskData v3 (.fugue/tasks/TASK-NNN.yaml)
// =============================================

export const TASK_STATUSES_V3 = [
  'DRAFT',
  'OPEN',
  'DECOMPOSED',
  'CONFIRMED',
  'SANDBOX',
  'INTAKE_VALIDATED',
  'OUTLINE_PROPOSED',
  'CROSS_APPROVED',
  'IN_PROGRESS',
  'STAGING_VERIFY',
  'PROD_APPROVED',
  'DELIVERED',
  'DONE',
  'CLOSED',
] as const;

export type TaskStatusV3 = (typeof TASK_STATUSES_V3)[number];

export const ORIGIN_ZONES = ['DIRECT_INTAKE', 'SANDBOX_PROMOTED', 'PR_REVERSE_INTAKE'] as const;
export type OriginZone = (typeof ORIGIN_ZONES)[number];

export const FEASIBILITY_RISKS = ['LOW', 'MEDIUM', 'HIGH'] as const;
export type FeasibilityRisk = (typeof FEASIBILITY_RISKS)[number];

export interface TechFeasibilityOption {
  id: string;
  label: string;
  risk: FeasibilityRisk;
  effort?: string;
}

export interface TechFeasibility {
  evaluated_at: string;
  selected_option: string;
  options_summary: TechFeasibilityOption[];
}

export interface LockedUiAction {
  screen_id: string;
  screen_name?: string;
  actions: string[];
}

export interface ImplOutline {
  generated_by: string;
  summary?: string;
  target_code_refs: string[];
  schema_changes: string[];
  protected_reqs_impacted: string[];
  locked_ui_actions: LockedUiAction[];
}

export const HUMAN_AUTH_CHANNELS = [
  'cli-tty',
  'git-signature',
  'external-attestation',
  'external-web-session',
  'human-gpg-cli',
] as const;
export type HumanAuthChannel = (typeof HUMAN_AUTH_CHANNELS)[number];

/**
 * Legacy external web-session auth channel alias detector (read-only compatibility).
 */
const LEGACY_WEB_SESSION_CHANNEL_RE = /^[a-z0-9]{2,12}-web-session$/;

export function isValidHumanAuthChannel(channel: unknown): channel is string {
  if (typeof channel !== 'string') return false;
  if ((HUMAN_AUTH_CHANNELS as readonly string[]).includes(channel)) return true;
  return LEGACY_WEB_SESSION_CHANNEL_RE.test(channel);
}

export interface ExternalRef {
  system: string;
  id: string;
}

export interface HumanSignatureRecord {
  signed_by: string;
  role?: string;
  auth_channel: HumanAuthChannel;
  signed_at: string;
  verified_checklist: string[];
  comment?: string;
}

export interface TaskHumanSignatures {
  pm_intent_sign?: HumanSignatureRecord | null;
  tech_outline_sign?: HumanSignatureRecord | null;
  final_prod_sign?: HumanSignatureRecord | null;
}

export interface MatoriHandoff {
  target_hub: string;
  dispatched_at: string;
  harness_hash: string;
}

export const SECURITY_HUB_VERDICTS = ['PENDING', 'PASS', 'BLOCKED'] as const;
export type SecurityHubVerdict = (typeof SECURITY_HUB_VERDICTS)[number];

export interface VerificationReport {
  strict_verify_pass: boolean;
  unmapped_code_changes: string[];
  mutated_ui_actions: string[];
  security_hub_verdict: SecurityHubVerdict;
  staging_url?: string | null;
  prod_url?: string | null;
}

export interface TaskEscalationV3 {
  req_id: string;
  reason: string;
  created_at: string;
  resolved: boolean;
}

export interface TaskDataV3 {
  id: string;
  external_req_id?: string;
  external_ticket_id?: string;
  external_ref?: ExternalRef;
  title: string;
  requester?: string;
  assignees?: string[];
  status: TaskStatusV3;
  created_at?: string;
  updated_at?: string;
  plan_file?: string;
  req_ids?: string[];
  spec_refs?: string[];
  escalations?: TaskEscalationV3[];
  validation?: {
    pass: boolean;
    issue_count: number;
    validated_at: string;
  } | null;
  // v3 extensions (100% optional for backward compatibility)
  origin_zone?: OriginZone;
  depends_on_tasks?: string[];
  tech_feasibility?: TechFeasibility | null;
  impl_outline?: ImplOutline | null;
  human_signatures?: TaskHumanSignatures | null;
  matori_handoff?: MatoriHandoff | null;
  verification_report?: VerificationReport | null;
  [key: string]: unknown;
}

// =============================================
// 3. RulePatchData (.fugue/changes/RULE-PATCH-NNN.yaml)
// =============================================

export const ROOT_CAUSE_STAGES = [
  'INTAKE_ATTR_MISSING',
  'OUTLINE_MISALIGNMENT',
  'HARNESS_RULE_GAP',
] as const;
export type RootCauseStage = (typeof ROOT_CAUSE_STAGES)[number];

export const RULE_PATCH_TARGET_TYPES = [
  'POLICY_MD',
  'REQ_AI_CONTEXT',
  'INTAKE_TEMPLATE',
] as const;
export type RulePatchTargetType = (typeof RULE_PATCH_TARGET_TYPES)[number];

export interface AppliedRulePatch {
  target_type: RulePatchTargetType;
  target_path?: string;
  domain_area?: string;
  added_rule?: string;
  added_common_mistake?: string;
  added_mandatory_question?: string;
}

export interface RulePatchData {
  id: string;
  created_at: string;
  triggered_by_task: string;
  triggered_by_req: string;
  symptom: {
    expected_intent: string;
    actual_output: string;
  };
  root_cause_stage: RootCauseStage;
  applied_patches: AppliedRulePatch[];
  verified_by: string;
  [key: string]: unknown;
}

// =============================================
// 4. ReqSpec v3.1 Extensions (L1~L5 Clauses & REA Verification Policy)
// =============================================

export const CASE_KINDS = [
  'positive',
  'negative',
  'malformed',
  'cancellation',
  'teardown',
] as const;
export type CaseKind = (typeof CASE_KINDS)[number];

export const PROOF_TYPES = ['screen', 'api', 'unit', 'e2e', 'doc'] as const;
export type ProofType = (typeof PROOF_TYPES)[number];

export const VERIFIER_AUTHORITIES = [
  'unit',
  'integration',
  'protocol',
  'renderer',
  'e2e',
  'packaged-process',
  'native-abi',
  'live-observation',
  'external',
] as const;
export type VerifierAuthority = (typeof VERIFIER_AUTHORITIES)[number];

export const VERIFICATION_CONFIDENCES = ['observed', 'derived', 'inferred'] as const;
export type VerificationConfidence = (typeof VERIFICATION_CONFIDENCES)[number];

export type ReqDepthLevel = 1 | 2 | 3 | 4 | 5;

export interface ReqClauseL5 {
  id: string;
  rule: string;
  case_kind?: CaseKind;
  proof_type?: ProofType;
  test_ref?: string;
  evidence_id?: string;
}

export interface ReqClauseL4 {
  id: string;
  title: string;
  screen_id?: string;
  locked_actions?: string[];
  items: ReqClauseL5[];
}

export interface ReqVerificationPolicy {
  required_case_kinds?: CaseKind[];
  required_authority?: VerifierAuthority;
  confidence?: VerificationConfidence;
  evidence_ids?: string[];
}

// =============================================
// 5. UnknownData v3.1 (.fugue/unknowns/UNK-NNN.yaml)
// =============================================

export const UNKNOWN_STATUSES = [
  'open',
  'investigating',
  'blocked',
  'contradicted',
  'resolved',
] as const;
export type UnknownStatus = (typeof UNKNOWN_STATUSES)[number];

export const UNKNOWN_SEVERITIES = ['low', 'medium', 'high', 'critical'] as const;
export type UnknownSeverity = (typeof UNKNOWN_SEVERITIES)[number];

export const UNKNOWN_DISPOSITIONS = ['verified', 'withdrawn', 'out-of-scope'] as const;
export type UnknownDisposition = (typeof UNKNOWN_DISPOSITIONS)[number];

export interface RecommendedProbe {
  operation: string;
  rationale: string;
}

export interface UnknownResolution {
  disposition: UnknownDisposition;
  rationale: string;
  evidence_ids: string[];
  resolved_at?: string;
}

export interface UnknownData {
  id: string;
  source_unknown_id?: string;
  question: string;
  status: UnknownStatus;
  severity: UnknownSeverity;
  domain: string;
  blocking_reqs: string[];
  supporting_evidence_ids?: string[];
  contradicting_evidence_ids?: string[];
  required_authority?: string | null;
  recommended_probes?: RecommendedProbe[];
  resolution?: UnknownResolution | null;
  created_at?: string;
  updated_at?: string;
  [key: string]: unknown;
}

// =============================================
// Internal Validation Helpers
// =============================================

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((item) => typeof item === 'string');
}

function finalizeResult(
  schemaName: string,
  errors: string[],
  opts?: ValidateOptions,
): ValidationResult {
  if (errors.length > 0 && opts?.throwOnError) {
    throw new SchemaValidationError(schemaName, errors);
  }
  return { ok: errors.length === 0, errors };
}

// =============================================
// Runtime Validators
// =============================================

export function validateKickoffData(
  data: unknown,
  opts?: ValidateOptions,
): ValidationResult {
  const errors: string[] = [];

  if (!isPlainObject(data)) {
    return finalizeResult('KickoffData', ['KickoffData must be a non-null object'], opts);
  }

  if (typeof data.version !== 'number' || !Number.isFinite(data.version) || data.version < 1) {
    errors.push('version must be a positive number (expected 3)');
  }
  if (!isNonEmptyString(data.project_id)) {
    errors.push('project_id must be a non-empty string');
  }
  if (data.project_name !== undefined && typeof data.project_name !== 'string') {
    errors.push('project_name must be a string when provided');
  }
  if (
    typeof data.intake_mode !== 'string' ||
    !(INTAKE_MODES as readonly string[]).includes(data.intake_mode)
  ) {
    errors.push(`intake_mode must be one of ${INTAKE_MODES.join(', ')}`);
  }
  if (
    typeof data.service_track !== 'string' ||
    !(SERVICE_TRACKS as readonly string[]).includes(data.service_track)
  ) {
    errors.push(`service_track must be one of ${SERVICE_TRACKS.join(', ')}`);
  }

  if (!isPlainObject(data.sources)) {
    errors.push('sources must be an object');
  } else {
    for (const key of ['contract_doc', 'rfp_doc', 'legacy_site_url', 'snapshot_ref']) {
      if (data.sources[key] !== undefined && typeof data.sources[key] !== 'string') {
        errors.push(`sources.${key} must be a string when provided`);
      }
    }
  }

  if (!isPlainObject(data.deliverable_profile)) {
    errors.push('deliverable_profile must be an object');
  } else {
    if (!isNonEmptyString(data.deliverable_profile.standard)) {
      errors.push('deliverable_profile.standard must be a non-empty string');
    }
    if (!isStringArray(data.deliverable_profile.required_deliverables)) {
      errors.push('deliverable_profile.required_deliverables must be an array of strings');
    }
  }

  if (data.wbs_milestones !== undefined) {
    if (!Array.isArray(data.wbs_milestones)) {
      errors.push('wbs_milestones must be an array when provided');
    } else {
      data.wbs_milestones.forEach((m, idx) => {
        if (!isPlainObject(m)) {
          errors.push(`wbs_milestones[${idx}] must be an object`);
          return;
        }
        if (!isNonEmptyString(m.id)) errors.push(`wbs_milestones[${idx}].id must be a non-empty string`);
        if (!isNonEmptyString(m.month_code)) errors.push(`wbs_milestones[${idx}].month_code must be a non-empty string`);
        if (!isNonEmptyString(m.title)) errors.push(`wbs_milestones[${idx}].title must be a non-empty string`);
        if (typeof m.progress_pct !== 'number' || m.progress_pct < 0 || m.progress_pct > 100) {
          errors.push(`wbs_milestones[${idx}].progress_pct must be a number between 0 and 100`);
        }
        if (!isStringArray(m.linked_task_ids)) {
          errors.push(`wbs_milestones[${idx}].linked_task_ids must be a string array`);
        }
      });
    }
  }

  if (!Array.isArray(data.missing_client_assets)) {
    errors.push('missing_client_assets must be an array');
  } else {
    data.missing_client_assets.forEach((asset, idx) => {
      if (!isPlainObject(asset)) {
        errors.push(`missing_client_assets[${idx}] must be an object`);
        return;
      }
      if (!isNonEmptyString(asset.id)) errors.push(`missing_client_assets[${idx}].id must be a non-empty string`);
      if (!isNonEmptyString(asset.title)) errors.push(`missing_client_assets[${idx}].title must be a non-empty string`);
      if (!isNonEmptyString(asset.owner)) errors.push(`missing_client_assets[${idx}].owner must be a non-empty string`);
      if (!isStringArray(asset.blocking_areas)) {
        errors.push(`missing_client_assets[${idx}].blocking_areas must be a string array`);
      }
      if (
        typeof asset.status !== 'string' ||
        !(MISSING_ASSET_STATUSES as readonly string[]).includes(asset.status)
      ) {
        errors.push(`missing_client_assets[${idx}].status must be one of ${MISSING_ASSET_STATUSES.join(', ')}`);
      }
      if (!isNonEmptyString(asset.requested_at)) {
        errors.push(`missing_client_assets[${idx}].requested_at must be a non-empty string`);
      }
      if (asset.received_at !== undefined && typeof asset.received_at !== 'string') {
        errors.push(`missing_client_assets[${idx}].received_at must be a string when provided`);
      }
    });
  }

  return finalizeResult('KickoffData', errors, opts);
}

export function assertKickoffData(data: unknown): asserts data is KickoffData {
  validateKickoffData(data, { throwOnError: true });
}

function validateHumanSignatureRecord(
  sig: unknown,
  label: string,
  errors: string[],
): void {
  if (sig === undefined || sig === null) return;
  if (!isPlainObject(sig)) {
    errors.push(`${label} must be an object or null`);
    return;
  }
  if (!isNonEmptyString(sig.signed_by)) {
    errors.push(`${label}.signed_by must be a non-empty string`);
  }
  if (!isValidHumanAuthChannel(sig.auth_channel)) {
    errors.push(`${label}.auth_channel must be one of ${HUMAN_AUTH_CHANNELS.join(', ')}`);
  }
  if (!isNonEmptyString(sig.signed_at)) {
    errors.push(`${label}.signed_at must be a non-empty string`);
  }
  if (!isStringArray(sig.verified_checklist)) {
    errors.push(`${label}.verified_checklist must be an array of strings`);
  }
  if (sig.role !== undefined && typeof sig.role !== 'string') {
    errors.push(`${label}.role must be a string when provided`);
  }
  if (sig.comment !== undefined && typeof sig.comment !== 'string') {
    errors.push(`${label}.comment must be a string when provided`);
  }
}

export function validateTaskDataV3(
  data: unknown,
  opts?: ValidateOptions,
): ValidationResult {
  const errors: string[] = [];

  if (!isPlainObject(data)) {
    return finalizeResult('TaskDataV3', ['TaskData must be a non-null object'], opts);
  }

  if (!isNonEmptyString(data.id)) {
    errors.push('id must be a non-empty string');
  }
  if (
    data.external_req_id !== undefined &&
    data.external_req_id !== null &&
    typeof data.external_req_id !== 'string'
  ) {
    errors.push('external_req_id must be a string when provided');
  }
  if (
    data.external_ticket_id !== undefined &&
    data.external_ticket_id !== null &&
    typeof data.external_ticket_id !== 'string'
  ) {
    errors.push('external_ticket_id must be a string when provided');
  }
  if (data.external_ref !== undefined && data.external_ref !== null) {
    if (!isPlainObject(data.external_ref)) {
      errors.push('external_ref must be an object when provided');
    } else {
      if (!isNonEmptyString(data.external_ref.system)) {
        errors.push('external_ref.system must be a non-empty string');
      }
      if (!isNonEmptyString(data.external_ref.id)) {
        errors.push('external_ref.id must be a non-empty string');
      }
    }
  }
  // Backward-compatible validation for legacy *_req_id string keys in older workspaces
  for (const key of Object.keys(data)) {
    if (key !== 'external_req_id' && /^[a-z]{2,8}_req_id$/.test(key)) {
      const val = data[key];
      if (val !== undefined && val !== null && typeof val !== 'string') {
        errors.push(`${key} must be a string when provided`);
      }
    }
  }
  if (!isNonEmptyString(data.title)) {
    errors.push('title must be a non-empty string');
  }
  if (
    typeof data.status !== 'string' ||
    !(TASK_STATUSES_V3 as readonly string[]).includes(data.status)
  ) {
    errors.push(`status must be one of ${TASK_STATUSES_V3.join(', ')}`);
  }
  if (data.assignees !== undefined && !isStringArray(data.assignees)) {
    errors.push('assignees must be a string array when provided');
  }
  if (data.created_at !== undefined && typeof data.created_at !== 'string') {
    errors.push('created_at must be a string when provided');
  }
  if (data.req_ids !== undefined && !isStringArray(data.req_ids)) {
    errors.push('req_ids must be a string array when provided');
  }
  if (data.spec_refs !== undefined && !isStringArray(data.spec_refs)) {
    errors.push('spec_refs must be a string array when provided');
  }
  if (data.escalations !== undefined && !Array.isArray(data.escalations)) {
    errors.push('escalations must be an array when provided');
  }

  if (data.origin_zone !== undefined && data.origin_zone !== null) {
    if (
      typeof data.origin_zone !== 'string' ||
      !(ORIGIN_ZONES as readonly string[]).includes(data.origin_zone)
    ) {
      errors.push(`origin_zone must be one of ${ORIGIN_ZONES.join(', ')}`);
    }
  }

  if (data.depends_on_tasks !== undefined && !isStringArray(data.depends_on_tasks)) {
    errors.push('depends_on_tasks must be a string array when provided');
  }

  if (data.tech_feasibility !== undefined && data.tech_feasibility !== null) {
    if (!isPlainObject(data.tech_feasibility)) {
      errors.push('tech_feasibility must be an object');
    } else {
      if (!isNonEmptyString(data.tech_feasibility.evaluated_at)) {
        errors.push('tech_feasibility.evaluated_at must be a non-empty string');
      }
      if (!isNonEmptyString(data.tech_feasibility.selected_option)) {
        errors.push('tech_feasibility.selected_option must be a non-empty string');
      }
      if (!Array.isArray(data.tech_feasibility.options_summary)) {
        errors.push('tech_feasibility.options_summary must be an array');
      } else {
        data.tech_feasibility.options_summary.forEach((opt, idx) => {
          if (!isPlainObject(opt)) {
            errors.push(`tech_feasibility.options_summary[${idx}] must be an object`);
            return;
          }
          if (!isNonEmptyString(opt.id)) {
            errors.push(`tech_feasibility.options_summary[${idx}].id must be a non-empty string`);
          }
          if (!isNonEmptyString(opt.label)) {
            errors.push(`tech_feasibility.options_summary[${idx}].label must be a non-empty string`);
          }
          if (
            typeof opt.risk !== 'string' ||
            !(FEASIBILITY_RISKS as readonly string[]).includes(opt.risk)
          ) {
            errors.push(
              `tech_feasibility.options_summary[${idx}].risk must be one of ${FEASIBILITY_RISKS.join(', ')}`,
            );
          }
        });
      }
    }
  }

  if (data.impl_outline !== undefined && data.impl_outline !== null) {
    if (!isPlainObject(data.impl_outline)) {
      errors.push('impl_outline must be an object');
    } else {
      if (!isNonEmptyString(data.impl_outline.generated_by)) {
        errors.push('impl_outline.generated_by must be a non-empty string');
      }
      if (data.impl_outline.target_code_refs !== undefined && !isStringArray(data.impl_outline.target_code_refs)) {
        errors.push('impl_outline.target_code_refs must be a string array');
      }
      if (data.impl_outline.schema_changes !== undefined && !isStringArray(data.impl_outline.schema_changes)) {
        errors.push('impl_outline.schema_changes must be a string array');
      }
      if (data.impl_outline.protected_reqs_impacted !== undefined && !isStringArray(data.impl_outline.protected_reqs_impacted)) {
        errors.push('impl_outline.protected_reqs_impacted must be a string array');
      }
      if (data.impl_outline.locked_ui_actions !== undefined) {
        if (!Array.isArray(data.impl_outline.locked_ui_actions)) {
          errors.push('impl_outline.locked_ui_actions must be an array');
        } else {
          data.impl_outline.locked_ui_actions.forEach((act, idx) => {
            if (!isPlainObject(act)) {
              errors.push(`impl_outline.locked_ui_actions[${idx}] must be an object`);
              return;
            }
            if (!isNonEmptyString(act.screen_id)) {
              errors.push(`impl_outline.locked_ui_actions[${idx}].screen_id must be a non-empty string`);
            }
            if (!isStringArray(act.actions)) {
              errors.push(`impl_outline.locked_ui_actions[${idx}].actions must be a string array`);
            }
          });
        }
      }
    }
  }

  if (data.human_signatures !== undefined && data.human_signatures !== null) {
    if (!isPlainObject(data.human_signatures)) {
      errors.push('human_signatures must be an object');
    } else {
      validateHumanSignatureRecord(
        data.human_signatures.pm_intent_sign,
        'human_signatures.pm_intent_sign',
        errors,
      );
      validateHumanSignatureRecord(
        data.human_signatures.tech_outline_sign,
        'human_signatures.tech_outline_sign',
        errors,
      );
      validateHumanSignatureRecord(
        data.human_signatures.final_prod_sign,
        'human_signatures.final_prod_sign',
        errors,
      );
    }
  }

  if (data.matori_handoff !== undefined && data.matori_handoff !== null) {
    if (!isPlainObject(data.matori_handoff)) {
      errors.push('matori_handoff must be an object');
    } else {
      if (!isNonEmptyString(data.matori_handoff.target_hub)) {
        errors.push('matori_handoff.target_hub must be a non-empty string');
      }
      if (!isNonEmptyString(data.matori_handoff.dispatched_at)) {
        errors.push('matori_handoff.dispatched_at must be a non-empty string');
      }
      if (!isNonEmptyString(data.matori_handoff.harness_hash)) {
        errors.push('matori_handoff.harness_hash must be a non-empty string');
      }
    }
  }

  if (data.verification_report !== undefined && data.verification_report !== null) {
    if (!isPlainObject(data.verification_report)) {
      errors.push('verification_report must be an object');
    } else {
      if (typeof data.verification_report.strict_verify_pass !== 'boolean') {
        errors.push('verification_report.strict_verify_pass must be a boolean');
      }
      if (!isStringArray(data.verification_report.unmapped_code_changes)) {
        errors.push('verification_report.unmapped_code_changes must be a string array');
      }
      if (!isStringArray(data.verification_report.mutated_ui_actions)) {
        errors.push('verification_report.mutated_ui_actions must be a string array');
      }
      if (
        typeof data.verification_report.security_hub_verdict !== 'string' ||
        !(SECURITY_HUB_VERDICTS as readonly string[]).includes(
          data.verification_report.security_hub_verdict,
        )
      ) {
        errors.push(
          `verification_report.security_hub_verdict must be one of ${SECURITY_HUB_VERDICTS.join(', ')}`,
        );
      }
    }
  }

  return finalizeResult('TaskDataV3', errors, opts);
}

export function assertTaskDataV3(data: unknown): asserts data is TaskDataV3 {
  validateTaskDataV3(data, { throwOnError: true });
}

export function validateRulePatchData(
  data: unknown,
  opts?: ValidateOptions,
): ValidationResult {
  const errors: string[] = [];

  if (!isPlainObject(data)) {
    return finalizeResult('RulePatchData', ['RulePatchData must be a non-null object'], opts);
  }

  if (!isNonEmptyString(data.id)) {
    errors.push('id must be a non-empty string');
  }
  if (!isNonEmptyString(data.created_at)) {
    errors.push('created_at must be a non-empty string');
  }
  if (!isNonEmptyString(data.triggered_by_task)) {
    errors.push('triggered_by_task must be a non-empty string');
  }
  if (!isNonEmptyString(data.triggered_by_req)) {
    errors.push('triggered_by_req must be a non-empty string');
  }

  if (!isPlainObject(data.symptom)) {
    errors.push('symptom must be an object');
  } else {
    if (!isNonEmptyString(data.symptom.expected_intent)) {
      errors.push('symptom.expected_intent must be a non-empty string');
    }
    if (!isNonEmptyString(data.symptom.actual_output)) {
      errors.push('symptom.actual_output must be a non-empty string');
    }
  }

  if (
    typeof data.root_cause_stage !== 'string' ||
    !(ROOT_CAUSE_STAGES as readonly string[]).includes(data.root_cause_stage)
  ) {
    errors.push(`root_cause_stage must be one of ${ROOT_CAUSE_STAGES.join(', ')}`);
  }

  if (!Array.isArray(data.applied_patches) || data.applied_patches.length === 0) {
    errors.push('applied_patches must be a non-empty array');
  } else {
    data.applied_patches.forEach((p, idx) => {
      if (!isPlainObject(p)) {
        errors.push(`applied_patches[${idx}] must be an object`);
        return;
      }
      if (
        typeof p.target_type !== 'string' ||
        !(RULE_PATCH_TARGET_TYPES as readonly string[]).includes(p.target_type)
      ) {
        errors.push(
          `applied_patches[${idx}].target_type must be one of ${RULE_PATCH_TARGET_TYPES.join(', ')}`,
        );
      }
      const hasPayload =
        isNonEmptyString(p.added_rule) ||
        isNonEmptyString(p.added_common_mistake) ||
        isNonEmptyString(p.added_mandatory_question);
      if (!hasPayload) {
        errors.push(
          `applied_patches[${idx}] must specify at least one of added_rule, added_common_mistake, or added_mandatory_question`,
        );
      }
    });
  }

  if (!isNonEmptyString(data.verified_by)) {
    errors.push('verified_by must be a non-empty string');
  }

  return finalizeResult('RulePatchData', errors, opts);
}

export function assertRulePatchData(data: unknown): asserts data is RulePatchData {
  validateRulePatchData(data, { throwOnError: true });
}

export function validateReqSpec(
  data: unknown,
  opts?: ValidateOptions,
): ValidationResult {
  const errors: string[] = [];

  if (!isPlainObject(data)) {
    return finalizeResult('ReqSpec', ['ReqSpec must be a non-null object'], opts);
  }

  if (!isNonEmptyString(data.id)) {
    errors.push('id must be a non-empty string');
  }
  if (!isNonEmptyString(data.title)) {
    errors.push('title must be a non-empty string');
  }
  if (!isNonEmptyString(data.priority)) {
    errors.push('priority must be a non-empty string');
  }
  if (data.description !== undefined && typeof data.description !== 'string') {
    errors.push('description must be a string when provided');
  }
  if (!isNonEmptyString(data.status)) {
    errors.push('status must be a non-empty string');
  }
  if (data.created !== undefined && typeof data.created !== 'string') {
    errors.push('created must be a string when provided');
  }
  if (data.code_refs !== undefined && !isStringArray(data.code_refs)) {
    errors.push('code_refs must be a string array when provided');
  }
  if (data.test_refs !== undefined && !isStringArray(data.test_refs)) {
    errors.push('test_refs must be a string array when provided');
  }
  if (data.ai_context !== undefined && data.ai_context !== null) {
    if (!isPlainObject(data.ai_context)) {
      errors.push('ai_context must be an object or null');
    } else {
      if (typeof data.ai_context.summary !== 'string') {
        errors.push('ai_context.summary must be a string');
      }
      if (!isStringArray(data.ai_context.key_rules)) {
        errors.push('ai_context.key_rules must be a string array');
      }
      if (!isStringArray(data.ai_context.common_mistakes)) {
        errors.push('ai_context.common_mistakes must be a string array');
      }
    }
  }
  if (data.history !== undefined && !Array.isArray(data.history)) {
    errors.push('history must be an array when provided');
  }

  // v3.1 optional fields: parent_req, depth_level, clauses, verification_policy
  if (data.parent_req !== undefined && data.parent_req !== null) {
    if (!isNonEmptyString(data.parent_req)) {
      errors.push('parent_req must be a non-empty string when provided');
    }
  }

  if (data.depth_level !== undefined && data.depth_level !== null) {
    if (
      typeof data.depth_level !== 'number' ||
      !Number.isInteger(data.depth_level) ||
      data.depth_level < 1 ||
      data.depth_level > 5
    ) {
      errors.push('depth_level must be an integer between 1 and 5 when provided');
    }
  }

  if (data.clauses !== undefined && data.clauses !== null) {
    if (!Array.isArray(data.clauses)) {
      errors.push('clauses must be an array when provided');
    } else {
      data.clauses.forEach((clause, idx) => {
        if (!isPlainObject(clause)) {
          errors.push(`clauses[${idx}] must be an object`);
          return;
        }
        if (!isNonEmptyString(clause.id)) {
          errors.push(`clauses[${idx}].id must be a non-empty string`);
        }
        if (!isNonEmptyString(clause.title)) {
          errors.push(`clauses[${idx}].title must be a non-empty string`);
        }
        if (clause.screen_id !== undefined && clause.screen_id !== null && typeof clause.screen_id !== 'string') {
          errors.push(`clauses[${idx}].screen_id must be a string when provided`);
        }
        if (clause.locked_actions !== undefined && !isStringArray(clause.locked_actions)) {
          errors.push(`clauses[${idx}].locked_actions must be a string array when provided`);
        }
        if (!Array.isArray(clause.items)) {
          errors.push(`clauses[${idx}].items must be an array`);
        } else {
          clause.items.forEach((item, j) => {
            if (!isPlainObject(item)) {
              errors.push(`clauses[${idx}].items[${j}] must be an object`);
              return;
            }
            if (!isNonEmptyString(item.id)) {
              errors.push(`clauses[${idx}].items[${j}].id must be a non-empty string`);
            }
            if (!isNonEmptyString(item.rule)) {
              errors.push(`clauses[${idx}].items[${j}].rule must be a non-empty string`);
            }
            if (
              item.case_kind !== undefined &&
              (typeof item.case_kind !== 'string' ||
                !(CASE_KINDS as readonly string[]).includes(item.case_kind))
            ) {
              errors.push(
                `clauses[${idx}].items[${j}].case_kind must be one of ${CASE_KINDS.join(', ')}`,
              );
            }
            if (
              item.proof_type !== undefined &&
              (typeof item.proof_type !== 'string' ||
                !(PROOF_TYPES as readonly string[]).includes(item.proof_type))
            ) {
              errors.push(
                `clauses[${idx}].items[${j}].proof_type must be one of ${PROOF_TYPES.join(', ')}`,
              );
            }
            if (item.test_ref !== undefined && typeof item.test_ref !== 'string') {
              errors.push(`clauses[${idx}].items[${j}].test_ref must be a string when provided`);
            }
            if (item.evidence_id !== undefined && typeof item.evidence_id !== 'string') {
              errors.push(`clauses[${idx}].items[${j}].evidence_id must be a string when provided`);
            }
          });
        }
      });
    }
  }

  if (data.verification_policy !== undefined && data.verification_policy !== null) {
    if (!isPlainObject(data.verification_policy)) {
      errors.push('verification_policy must be an object when provided');
    } else {
      const vp = data.verification_policy;
      if (vp.required_case_kinds !== undefined) {
        if (
          !Array.isArray(vp.required_case_kinds) ||
          !vp.required_case_kinds.every(
            (k) => typeof k === 'string' && (CASE_KINDS as readonly string[]).includes(k),
          )
        ) {
          errors.push(
            `verification_policy.required_case_kinds must be an array of [${CASE_KINDS.join(', ')}]`,
          );
        }
      }
      if (
        vp.required_authority !== undefined &&
        (typeof vp.required_authority !== 'string' ||
          !(VERIFIER_AUTHORITIES as readonly string[]).includes(vp.required_authority))
      ) {
        errors.push(
          `verification_policy.required_authority must be one of ${VERIFIER_AUTHORITIES.join(', ')}`,
        );
      }
      if (
        vp.confidence !== undefined &&
        (typeof vp.confidence !== 'string' ||
          !(VERIFICATION_CONFIDENCES as readonly string[]).includes(vp.confidence))
      ) {
        errors.push(
          `verification_policy.confidence must be one of ${VERIFICATION_CONFIDENCES.join(', ')}`,
        );
      }
      if (vp.evidence_ids !== undefined && !isStringArray(vp.evidence_ids)) {
        errors.push('verification_policy.evidence_ids must be a string array when provided');
      }
    }
  }

  return finalizeResult('ReqSpec', errors, opts);
}

export function assertReqSpec(data: unknown): asserts data is Record<string, unknown> {
  validateReqSpec(data, { throwOnError: true });
}

export function validateUnknownData(
  data: unknown,
  opts?: ValidateOptions,
): ValidationResult {
  const errors: string[] = [];

  if (!isPlainObject(data)) {
    return finalizeResult('UnknownData', ['UnknownData must be a non-null object'], opts);
  }

  if (!isNonEmptyString(data.id)) {
    errors.push('id must be a non-empty string');
  }
  if (data.source_unknown_id !== undefined && typeof data.source_unknown_id !== 'string') {
    errors.push('source_unknown_id must be a string when provided');
  }
  if (!isNonEmptyString(data.question)) {
    errors.push('question must be a non-empty string');
  }
  if (
    typeof data.status !== 'string' ||
    !(UNKNOWN_STATUSES as readonly string[]).includes(data.status)
  ) {
    errors.push(`status must be one of ${UNKNOWN_STATUSES.join(', ')}`);
  }
  if (
    typeof data.severity !== 'string' ||
    !(UNKNOWN_SEVERITIES as readonly string[]).includes(data.severity)
  ) {
    errors.push(`severity must be one of ${UNKNOWN_SEVERITIES.join(', ')}`);
  }
  if (!isNonEmptyString(data.domain)) {
    errors.push('domain must be a non-empty string');
  }
  if (!isStringArray(data.blocking_reqs)) {
    errors.push('blocking_reqs must be a string array');
  }
  if (data.supporting_evidence_ids !== undefined && !isStringArray(data.supporting_evidence_ids)) {
    errors.push('supporting_evidence_ids must be a string array when provided');
  }
  if (
    data.contradicting_evidence_ids !== undefined &&
    !isStringArray(data.contradicting_evidence_ids)
  ) {
    errors.push('contradicting_evidence_ids must be a string array when provided');
  }
  if (
    data.required_authority !== undefined &&
    data.required_authority !== null &&
    typeof data.required_authority !== 'string'
  ) {
    errors.push('required_authority must be a string or null when provided');
  }

  if (data.recommended_probes !== undefined) {
    if (!Array.isArray(data.recommended_probes)) {
      errors.push('recommended_probes must be an array when provided');
    } else {
      data.recommended_probes.forEach((probe, idx) => {
        if (!isPlainObject(probe)) {
          errors.push(`recommended_probes[${idx}] must be an object`);
          return;
        }
        if (!isNonEmptyString(probe.operation)) {
          errors.push(`recommended_probes[${idx}].operation must be a non-empty string`);
        }
        if (!isNonEmptyString(probe.rationale)) {
          errors.push(`recommended_probes[${idx}].rationale must be a non-empty string`);
        }
      });
    }
  }

  if (data.created_at !== undefined && typeof data.created_at !== 'string') {
    errors.push('created_at must be a string when provided');
  }
  if (data.updated_at !== undefined && typeof data.updated_at !== 'string') {
    errors.push('updated_at must be a string when provided');
  }

  // Fail-Closed resolution validation
  if (data.status === 'resolved' && (data.resolution === undefined || data.resolution === null)) {
    errors.push('Fail-closed: resolution object is required when status is resolved');
  }

  if (data.resolution !== undefined && data.resolution !== null) {
    if (!isPlainObject(data.resolution)) {
      errors.push('resolution must be an object or null');
    } else {
      const res = data.resolution;
      if (
        typeof res.disposition !== 'string' ||
        !(UNKNOWN_DISPOSITIONS as readonly string[]).includes(res.disposition)
      ) {
        errors.push(`resolution.disposition must be one of ${UNKNOWN_DISPOSITIONS.join(', ')}`);
      }
      if (!isNonEmptyString(res.rationale)) {
        errors.push('resolution.rationale must be a non-empty string');
      }
      if (!isStringArray(res.evidence_ids)) {
        errors.push('resolution.evidence_ids must be a string array');
      } else if (res.disposition === 'verified') {
        const validEvidenceIds = res.evidence_ids.filter((id) => isNonEmptyString(id));
        if (validEvidenceIds.length < 1) {
          errors.push(
            'Fail-closed: resolution.evidence_ids must contain at least one observed evidence ID when disposition is verified',
          );
        }
      }
      if (res.resolved_at !== undefined && typeof res.resolved_at !== 'string') {
        errors.push('resolution.resolved_at must be a string when provided');
      }
    }
  }

  return finalizeResult('UnknownData', errors, opts);
}

export function assertUnknownData(data: unknown): asserts data is UnknownData {
  validateUnknownData(data, { throwOnError: true });
}

// =============================================
// 6. OKF v0.1 4-Pillar Entities & Governance Config (REQ-CORE-008, REQ-AGNT-014, REQ-TRAC-021)
// =============================================

export const OKF_PILLARS = ['REQ', 'PG', 'SCR', 'TC'] as const;
export type OkfPillar = (typeof OKF_PILLARS)[number];

export const OKF_PROGRAM_KINDS = [
  'api',
  'service',
  'batch',
  'ddl',
  'lock',
  'worker',
  'cli',
  'library',
  'other',
] as const;
export type OkfProgramKind = (typeof OKF_PROGRAM_KINDS)[number];

export const OKF_ENTITY_PATTERNS: Record<OkfPillar | 'POL', RegExp> = {
  REQ: /^REQ-[A-Z0-9]+-\d{3,}$/,
  PG: /^PG-[A-Z0-9]+-\d{3,}$/,
  SCR: /^SCR-[A-Z0-9]+-\d{3,}$/,
  TC: /^TC-(?:[A-Z0-9]+-\d{3,}|E2E-\d{3,})$/,
  POL: /^POL-[A-Z0-9]+-\d{3,}$/,
};

export function classifyOkfPillar(id: string): OkfPillar | 'POL' | null {
  const trimmed = id.trim();
  if (OKF_ENTITY_PATTERNS.REQ.test(trimmed)) return 'REQ';
  if (OKF_ENTITY_PATTERNS.PG.test(trimmed)) return 'PG';
  if (OKF_ENTITY_PATTERNS.SCR.test(trimmed)) return 'SCR';
  if (OKF_ENTITY_PATTERNS.TC.test(trimmed)) return 'TC';
  if (OKF_ENTITY_PATTERNS.POL.test(trimmed)) return 'POL';
  return null;
}

export function isOkfEntityId(id: string): boolean {
  return classifyOkfPillar(id) !== null;
}

export interface OkfProgramEntity {
  id: string;
  title: string;
  summary_human: string;
  kind: string;
  endpoints_or_symbols: string[];
  tables: string[];
  linked_reqs: string[];
  linked_scrs: string[];
  linked_tcs: string[];
  code_refs: string[];
  status?: string;
}

export interface OkfScreenEntity {
  id: string;
  title: string;
  summary_human: string;
  route?: string;
  linked_reqs: string[];
  linked_pgs: string[];
  linked_tcs: string[];
  locked_ui_actions?: string[];
  status?: string;
}

export interface OkfTestcaseEntity {
  id: string;
  title: string;
  summary_human: string;
  tc_category?: string;
  linked_reqs: string[];
  linked_pgs: string[];
  linked_scrs: string[];
  test_refs: string[];
  status?: string;
}

export interface OkfPillarsConfig {
  matrix?: string;
  requirements?: string;
  programs?: string;
  screens?: string;
  testcases?: string;
}

export interface OkfConfig {
  enabled?: boolean;
  root?: string;
  specs_dir?: string;
  cache_path?: string;
  pillars?: OkfPillarsConfig;
  ui_heading_parity?: boolean;
  allowed_req_prefixes?: string[];
  forbidden_title_patterns?: string[];
}

export const GOVERNANCE_VERIFIERS = [
  'cli-tty',
  'git-signature',
  'external-ed25519-hmac',
] as const;
export type GovernanceVerifier = (typeof GOVERNANCE_VERIFIERS)[number];

export interface GovernanceGatePolicy {
  gate_id: string;
  applies_to: string[];
  requires_gates?: string[];
  min_distinct_signers: number;
  required_roles?: string[];
  verifier: GovernanceVerifier;
  public_key_env?: string;
}

export type GovernanceTrackMode = 'evidence-only' | 'surgical-details' | 'full-upsert';

export interface GovernanceTrackPolicy {
  mode: GovernanceTrackMode;
  required_gates?: string[];
  require_impact_check?: boolean;
  require_e2e?: boolean;
}

export interface GovernanceConfig {
  default_verifier?: GovernanceVerifier;
  gates?: GovernanceGatePolicy[];
  tracks?: Record<string, GovernanceTrackPolicy>;
}

export function validateOkfProgramEntity(
  data: unknown,
  opts?: ValidateOptions,
): ValidationResult {
  const errors: string[] = [];
  if (!isPlainObject(data)) {
    return finalizeResult('OkfProgramEntity', ['OkfProgramEntity must be a non-null object'], opts);
  }
  if (!isNonEmptyString(data.id) || !OKF_ENTITY_PATTERNS.PG.test(data.id)) {
    errors.push('id must match PG-<AREA>-<NNN> (e.g. PG-ORDER-001)');
  }
  if (!isNonEmptyString(data.title)) errors.push('title must be a non-empty string');
  if (!isNonEmptyString(data.summary_human)) errors.push('summary_human must be a non-empty string');
  if (!isNonEmptyString(data.kind)) errors.push('kind must be a non-empty string');
  for (const field of ['endpoints_or_symbols', 'tables', 'linked_reqs', 'linked_scrs', 'linked_tcs', 'code_refs'] as const) {
    if (data[field] !== undefined && !isStringArray(data[field])) {
      errors.push(`${field} must be a string array`);
    }
  }
  return finalizeResult('OkfProgramEntity', errors, opts);
}
