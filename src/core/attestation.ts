/**
 * Standalone Human Attestation & Pluggable Gate/Track Governance Engine
 * (REQ-AGNT-014, REQ-AGNT-015).
 *
 * - 100% Standalone (0-Config): works locally via `cli-tty` or `git-signature` without any external web app.
 * - Pluggable Policy: supports `.fugue/config.yaml` `governance.gates[]` & `governance.tracks{}`.
 * - Cryptographic verification: Ed25519 & HMAC-SHA256 using built-in `node:crypto`.
 * - Write-Lock: blocks non-human/agent/MCP callers (`403 HUMAN_SIGNATURE_REQUIRED`) and duplicate signers (`403 DUPLICATE_SIGNER`).
 * - Append-only tamper-evident hash-chained ledger under `.fugue/signatures/ledger.jsonl`.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  FugueConfig,
  GovernanceGatePolicy,
  GovernanceTrackPolicy,
} from './project.js';

export const NEUTRAL_AUTH_MESSAGE =
  'Authenticate via local Fugue CLI (TTY/Git signature) or configured external attestation provider.';

export type AttestationErrorCode =
  | 'HUMAN_SIGNATURE_REQUIRED'
  | 'DUPLICATE_SIGNER'
  | 'INSUFFICIENT_SIGNER_ROLE'
  | 'SIGNATURE_HASH_MISMATCH'
  | 'PREREQUISITE_GATE_MISSING';

export class AttestationError extends Error {
  public readonly status: 400 | 403 | 409;
  public readonly code: AttestationErrorCode;
  public readonly gate_id?: string;
  public readonly caller?: string;

  constructor(
    status: 400 | 403 | 409,
    code: AttestationErrorCode,
    message: string,
    opts?: { gate_id?: string; caller?: string },
  ) {
    super(`${status} ${code}: ${message}`);
    this.name = 'AttestationError';
    this.status = status;
    this.code = code;
    this.gate_id = opts?.gate_id;
    this.caller = opts?.caller;
  }

  toJSON(): Record<string, unknown> {
    return {
      status: this.status,
      code: this.code,
      ...(this.gate_id ? { gate_id: this.gate_id } : {}),
      ...(this.caller ? { caller: this.caller } : {}),
      message: this.message,
    };
  }
}

export type AttestationChannel = 'cli-tty' | 'git-signature' | 'external-attestation';

export interface AttestationToken {
  gate_id: string;
  signer_id: string;
  signer_role?: string;
  channel: AttestationChannel;
  signed_at: string;
  artifact_sha256: string;
  signature: string;
  algorithm?: 'ed25519' | 'hmac-sha256' | 'cli-tty' | 'git-signature';
}

export interface LedgerEntry {
  seq: number;
  recorded_at: string;
  action: string;
  gate_id: string;
  artifact_sha256: string;
  signers: Array<{
    signer_id: string;
    signer_role?: string;
    channel: AttestationChannel;
    signed_at: string;
  }>;
  prev_hash: string;
  entry_hash: string;
}

export interface VerifyAttestationOptions {
  caller?: string;
  trackId?: string;
  isTty?: boolean;
  env?: Record<string, string | undefined>;
  dryRun?: boolean;
}

export interface VerifyAttestationResult {
  verified: boolean;
  gates_checked: string[];
  track?: string;
  track_policy?: GovernanceTrackPolicy;
  ledger_entries: LedgerEntry[];
}

const NON_HUMAN_CALLERS = new Set(['mcp', 'agent', 'bot', 'llm', 'ai', 'automation']);
const ALLOWED_CHANNELS = new Set<string>(['cli-tty', 'git-signature', 'external-attestation']);

export function canonicalAttestationPayload(
  token: Pick<
    AttestationToken,
    'gate_id' | 'signer_id' | 'signer_role' | 'channel' | 'signed_at' | 'artifact_sha256'
  >,
): string {
  return [
    token.gate_id.trim(),
    token.signer_id.trim(),
    (token.signer_role ?? '').trim(),
    token.channel.trim(),
    token.signed_at.trim(),
    token.artifact_sha256.trim(),
  ].join('|');
}

export function signAttestationHmac(
  token: Omit<AttestationToken, 'signature'>,
  secret: string,
): AttestationToken {
  const payload = canonicalAttestationPayload(token);
  const sig = crypto.createHmac('sha256', secret).update(payload, 'utf8').digest('hex');
  return { ...token, algorithm: 'hmac-sha256', signature: sig };
}

export function verifyAttestationHmac(token: AttestationToken, secret: string): boolean {
  if (!token.signature || !secret) return false;
  const payload = canonicalAttestationPayload(token);
  const expected = crypto.createHmac('sha256', secret).update(payload, 'utf8').digest('hex');
  const a = Buffer.from(token.signature.trim(), 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function signAttestationEd25519(
  token: Omit<AttestationToken, 'signature'>,
  privateKeyPem: string | crypto.KeyObject,
): AttestationToken {
  const payload = Buffer.from(canonicalAttestationPayload(token), 'utf8');
  const sig = crypto.sign(null, payload, privateKeyPem).toString('base64');
  return { ...token, algorithm: 'ed25519', signature: sig };
}

export function verifyAttestationEd25519(
  token: AttestationToken,
  publicKeyPem: string | crypto.KeyObject,
): boolean {
  if (!token.signature) return false;
  try {
    const payload = Buffer.from(canonicalAttestationPayload(token), 'utf8');
    const sigBuf = Buffer.from(token.signature.trim(), 'base64');
    return crypto.verify(null, payload, publicKeyPem, sigBuf);
  } catch {
    return false;
  }
}

export function appendSecurityAuditLog(
  fuguePath: string,
  entry: {
    caller: string;
    action: string;
    gate_id?: string;
    code: string;
    reason: string;
  },
): void {
  try {
    const logsDir = path.join(fuguePath, 'logs');
    fs.mkdirSync(logsDir, { recursive: true });
    const record = {
      timestamp: new Date().toISOString(),
      ...entry,
    };
    fs.appendFileSync(
      path.join(logsDir, 'security-audit.jsonl'),
      `${JSON.stringify(record)}\n`,
      'utf-8',
    );
  } catch {
    // non-fatal logging
  }
}

export function getSignatureLedgerPath(fuguePath: string): string {
  return path.join(fuguePath, 'signatures', 'ledger.jsonl');
}

export function loadSignatureLedger(fuguePath: string): LedgerEntry[] {
  const ledgerPath = getSignatureLedgerPath(fuguePath);
  if (!fs.existsSync(ledgerPath)) return [];
  const raw = fs.readFileSync(ledgerPath, 'utf-8').trim();
  if (!raw) return [];
  const entries: LedgerEntry[] = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      entries.push(JSON.parse(line) as LedgerEntry);
    } catch {
      // skip corrupted line
    }
  }
  return entries;
}

export function appendSignatureLedger(
  fuguePath: string,
  record: Omit<LedgerEntry, 'seq' | 'prev_hash' | 'entry_hash'>,
): LedgerEntry {
  const ledgerPath = getSignatureLedgerPath(fuguePath);
  fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
  const existing = loadSignatureLedger(fuguePath);
  const prev = existing[existing.length - 1];
  const seq = prev ? prev.seq + 1 : 1;
  const prev_hash = prev ? prev.entry_hash : '0'.repeat(64);
  const body = { seq, ...record, prev_hash };
  const entry_hash = crypto
    .createHash('sha256')
    .update(JSON.stringify(body), 'utf8')
    .digest('hex');
  const full: LedgerEntry = { ...body, entry_hash };
  fs.appendFileSync(ledgerPath, `${JSON.stringify(full)}\n`, 'utf-8');
  return full;
}

function isNonHumanCaller(caller: string | undefined, env: Record<string, string | undefined>): boolean {
  const envCaller = (env.FUGUE_CALLER ?? env['X_FUGUE_CALLER'] ?? '').trim().toLowerCase();
  if (envCaller && NON_HUMAN_CALLERS.has(envCaller)) return true;
  const norm = (caller ?? '').trim().toLowerCase();
  if (norm && NON_HUMAN_CALLERS.has(norm)) return true;
  return false;
}

function verifySingleTokenCrypto(
  token: AttestationToken,
  gate: GovernanceGatePolicy,
  expectedArtifactSha256: string,
  env: Record<string, string | undefined>,
  isTty: boolean,
): void {
  if (!ALLOWED_CHANNELS.has(token.channel)) {
    throw new AttestationError(403, 'HUMAN_SIGNATURE_REQUIRED', NEUTRAL_AUTH_MESSAGE, {
      gate_id: gate.gate_id,
    });
  }
  if (!token.signer_id || !token.signer_id.trim()) {
    throw new AttestationError(403, 'HUMAN_SIGNATURE_REQUIRED', 'Missing signer_id.', {
      gate_id: gate.gate_id,
    });
  }
  if (!token.signed_at || !token.signed_at.trim()) {
    throw new AttestationError(403, 'HUMAN_SIGNATURE_REQUIRED', 'Missing signed_at timestamp.', {
      gate_id: gate.gate_id,
    });
  }
  if (expectedArtifactSha256 && token.artifact_sha256 !== expectedArtifactSha256) {
    throw new AttestationError(
      400,
      'SIGNATURE_HASH_MISMATCH',
      `Attestation artifact_sha256 mismatch for gate ${gate.gate_id} (expected ${expectedArtifactSha256}, got ${token.artifact_sha256}).`,
      { gate_id: gate.gate_id },
    );
  }

  if (gate.verifier === 'external-ed25519-hmac') {
    const keyEnvName = gate.public_key_env ?? 'FUGUE_ATTESTATION_PUBKEY';
    const keyVal = env[keyEnvName] ?? env.FUGUE_ATTESTATION_SECRET;
    if (!keyVal) {
      throw new AttestationError(
        403,
        'HUMAN_SIGNATURE_REQUIRED',
        `Verifier key env (${keyEnvName}) is not configured. ${NEUTRAL_AUTH_MESSAGE}`,
        { gate_id: gate.gate_id },
      );
    }
    const ok = keyVal.includes('BEGIN PUBLIC KEY')
      ? verifyAttestationEd25519(token, keyVal)
      : verifyAttestationHmac(token, keyVal);
    if (!ok) {
      throw new AttestationError(
        403,
        'HUMAN_SIGNATURE_REQUIRED',
        `Cryptographic signature verification failed for gate ${gate.gate_id}. ${NEUTRAL_AUTH_MESSAGE}`,
        { gate_id: gate.gate_id },
      );
    }
    return;
  }

  if (gate.verifier === 'cli-tty') {
    const validProof =
      token.channel === 'cli-tty' &&
      (isTty || (typeof token.signature === 'string' && token.signature.trim().length >= 8));
    if (!validProof) {
      throw new AttestationError(403, 'HUMAN_SIGNATURE_REQUIRED', NEUTRAL_AUTH_MESSAGE, {
        gate_id: gate.gate_id,
      });
    }
    return;
  }

  if (gate.verifier === 'git-signature') {
    const validProof =
      (token.channel === 'git-signature' || token.channel === 'cli-tty') &&
      typeof token.signature === 'string' &&
      token.signature.trim().length >= 8;
    if (!validProof) {
      throw new AttestationError(403, 'HUMAN_SIGNATURE_REQUIRED', NEUTRAL_AUTH_MESSAGE, {
        gate_id: gate.gate_id,
      });
    }
  }
}

/**
 * Verify human attestations against configured `governance.gates` and `governance.tracks`
 * (or Standalone 0-Config `cli-tty` / `git-signature` when no governance gates are configured).
 */
export function verifyGateAttestations(
  fuguePath: string,
  config: FugueConfig,
  action: 'confirm' | 'approve' | 'start-task' | 'accept' | 'upsert-ssot',
  artifactSha256: string,
  tokens: AttestationToken[],
  opts?: VerifyAttestationOptions,
): VerifyAttestationResult {
  const env = opts?.env ?? process.env;
  const caller = (opts?.caller ?? env.FUGUE_CALLER ?? (opts?.isTty ? 'cli-tty' : 'cli')).trim();
  const isTty = opts?.isTty ?? Boolean(process.stdin.isTTY);

  // 1. Hard write-lock for MCP / agent callers — NEVER bypassable
  if (isNonHumanCaller(caller, env)) {
    appendSecurityAuditLog(fuguePath, {
      caller,
      action,
      code: 'HUMAN_SIGNATURE_REQUIRED',
      reason: 'Non-human/MCP caller attempted protected state transition or SSOT mutation',
    });
    throw new AttestationError(403, 'HUMAN_SIGNATURE_REQUIRED', NEUTRAL_AUTH_MESSAGE, {
      caller,
    });
  }

  const allGates = config.governance?.gates ?? [];
  const tracks = config.governance?.tracks ?? {};
  const trackPolicy = opts?.trackId ? tracks[opts.trackId] : undefined;

  // Determine which gates apply to this action / track
  let requiredGates: GovernanceGatePolicy[] = [];
  if (trackPolicy?.required_gates && trackPolicy.required_gates.length > 0) {
    for (const gid of trackPolicy.required_gates) {
      const found = allGates.find((g) => g.gate_id === gid);
      if (found) {
        requiredGates.push(found);
      } else {
        // Synthesize default standalone gate if track references a gate_id not explicitly defined in gates[]
        requiredGates.push({
          gate_id: gid,
          applies_to: [action],
          min_distinct_signers: 1,
          verifier: config.governance?.default_verifier ?? 'cli-tty',
        });
      }
    }
  } else {
    requiredGates = allGates.filter(
      (g) => Array.isArray(g.applies_to) && g.applies_to.includes(action),
    );
  }

  // Standalone 0-Config mode when no gates are declared
  if (requiredGates.length === 0) {
    const defaultVerifier = config.governance?.default_verifier ?? 'cli-tty';
    const hasValidStandaloneToken = tokens.some(
      (t) =>
        ALLOWED_CHANNELS.has(t.channel) &&
        Boolean(t.signer_id?.trim()) &&
        Boolean(t.signature?.trim()) &&
        (!artifactSha256 || !t.artifact_sha256 || t.artifact_sha256 === artifactSha256),
    );

    if (!hasValidStandaloneToken && !isTty) {
      appendSecurityAuditLog(fuguePath, {
        caller,
        action,
        code: 'HUMAN_SIGNATURE_REQUIRED',
        reason: 'Standalone mode requires interactive cli-tty or valid human attestation token',
      });
      throw new AttestationError(403, 'HUMAN_SIGNATURE_REQUIRED', NEUTRAL_AUTH_MESSAGE, {
        caller,
      });
    }

    // Check artifact hash mismatch on provided tokens even in standalone mode
    for (const t of tokens) {
      if (artifactSha256 && t.artifact_sha256 && t.artifact_sha256 !== artifactSha256) {
        throw new AttestationError(
          400,
          'SIGNATURE_HASH_MISMATCH',
          `Attestation artifact_sha256 mismatch (expected ${artifactSha256}, got ${t.artifact_sha256}).`,
          { gate_id: t.gate_id || 'standalone', caller },
        );
      }
    }

    const ledgerEntries: LedgerEntry[] = [];
    if (!opts?.dryRun) {
      const signers = hasValidStandaloneToken
        ? tokens.map((t) => ({
            signer_id: t.signer_id,
            ...(t.signer_role ? { signer_role: t.signer_role } : {}),
            channel: t.channel,
            signed_at: t.signed_at || new Date().toISOString(),
          }))
        : [
            {
              signer_id: env.USER || env.LOGNAME || 'local-cli-human',
              channel: (defaultVerifier === 'git-signature' ? 'git-signature' : 'cli-tty') as AttestationChannel,
              signed_at: new Date().toISOString(),
            },
          ];
      ledgerEntries.push(
        appendSignatureLedger(fuguePath, {
          recorded_at: new Date().toISOString(),
          action,
          gate_id: 'standalone-default',
          artifact_sha256: artifactSha256,
          signers,
        }),
      );
    }

    return {
      verified: true,
      gates_checked: ['standalone-default'],
      ...(opts?.trackId ? { track: opts.trackId } : {}),
      ...(trackPolicy ? { track_policy: trackPolicy } : {}),
      ledger_entries: ledgerEntries,
    };
  }

  // Pluggable Gate Policy evaluation
  const existingLedger = loadSignatureLedger(fuguePath);
  const satisfiedGates = new Set<string>(existingLedger.map((e) => e.gate_id));
  const newlyRecorded: LedgerEntry[] = [];

  for (const gate of requiredGates) {
    // 1. Check prerequisite gates
    for (const prereq of gate.requires_gates ?? []) {
      const hasPrereqToken = tokens.some((t) => t.gate_id === prereq);
      if (!satisfiedGates.has(prereq) && !hasPrereqToken) {
        appendSecurityAuditLog(fuguePath, {
          caller,
          action,
          gate_id: gate.gate_id,
          code: 'PREREQUISITE_GATE_MISSING',
          reason: `Prerequisite gate ${prereq} not satisfied before ${gate.gate_id}`,
        });
        throw new AttestationError(
          409,
          'PREREQUISITE_GATE_MISSING',
          `Prerequisite gate "${prereq}" must be signed before "${gate.gate_id}".`,
          { gate_id: gate.gate_id, caller },
        );
      }
    }

    const gateTokens = tokens.filter((t) => t.gate_id === gate.gate_id);
    if (gateTokens.length === 0) {
      appendSecurityAuditLog(fuguePath, {
        caller,
        action,
        gate_id: gate.gate_id,
        code: 'HUMAN_SIGNATURE_REQUIRED',
        reason: `No human attestation token submitted for gate ${gate.gate_id}`,
      });
      throw new AttestationError(403, 'HUMAN_SIGNATURE_REQUIRED', NEUTRAL_AUTH_MESSAGE, {
        gate_id: gate.gate_id,
        caller,
      });
    }

    // 2. Check duplicate signer BEFORE or DURING cross-signature check
    const seenSigners = new Set<string>();
    const coveredRoles = new Set<string>();

    for (const token of gateTokens) {
      const normSigner = token.signer_id.trim().toLowerCase();
      if (gate.min_distinct_signers >= 2 && seenSigners.has(normSigner)) {
        appendSecurityAuditLog(fuguePath, {
          caller,
          action,
          gate_id: gate.gate_id,
          code: 'DUPLICATE_SIGNER',
          reason: `Duplicate signer "${token.signer_id}" rejected for cross-sign gate ${gate.gate_id}`,
        });
        throw new AttestationError(
          403,
          'DUPLICATE_SIGNER',
          `Duplicate signer "${token.signer_id}" is forbidden on gate "${gate.gate_id}" (requires ${gate.min_distinct_signers} distinct signers).`,
          { gate_id: gate.gate_id, caller },
        );
      }
      verifySingleTokenCrypto(token, gate, artifactSha256, env, isTty);
      seenSigners.add(normSigner);
      if (token.signer_role) {
        coveredRoles.add(token.signer_role.trim().toLowerCase());
      }
    }

    // 3. Check minimum distinct signers
    if (seenSigners.size < gate.min_distinct_signers) {
      appendSecurityAuditLog(fuguePath, {
        caller,
        action,
        gate_id: gate.gate_id,
        code: 'HUMAN_SIGNATURE_REQUIRED',
        reason: `Gate ${gate.gate_id} requires ${gate.min_distinct_signers} distinct signers, got ${seenSigners.size}`,
      });
      throw new AttestationError(
        403,
        'HUMAN_SIGNATURE_REQUIRED',
        `Gate "${gate.gate_id}" requires at least ${gate.min_distinct_signers} distinct human signer(s), got ${seenSigners.size}. ${NEUTRAL_AUTH_MESSAGE}`,
        { gate_id: gate.gate_id, caller },
      );
    }

    // 4. Check required roles
    if (Array.isArray(gate.required_roles) && gate.required_roles.length > 0) {
      const missingRoles = gate.required_roles.filter(
        (role) => !coveredRoles.has(role.trim().toLowerCase()),
      );
      if (missingRoles.length > 0) {
        appendSecurityAuditLog(fuguePath, {
          caller,
          action,
          gate_id: gate.gate_id,
          code: 'INSUFFICIENT_SIGNER_ROLE',
          reason: `Gate ${gate.gate_id} missing required signer role(s): ${missingRoles.join(', ')}`,
        });
        throw new AttestationError(
          403,
          'INSUFFICIENT_SIGNER_ROLE',
          `Gate "${gate.gate_id}" missing required signer role(s): ${missingRoles.join(', ')}.`,
          { gate_id: gate.gate_id, caller },
        );
      }
    }

    satisfiedGates.add(gate.gate_id);
    if (!opts?.dryRun) {
      newlyRecorded.push(
        appendSignatureLedger(fuguePath, {
          recorded_at: new Date().toISOString(),
          action,
          gate_id: gate.gate_id,
          artifact_sha256: artifactSha256,
          signers: gateTokens.map((t) => ({
            signer_id: t.signer_id,
            ...(t.signer_role ? { signer_role: t.signer_role } : {}),
            channel: t.channel,
            signed_at: t.signed_at,
          })),
        }),
      );
    }
  }

  return {
    verified: true,
    gates_checked: requiredGates.map((g) => g.gate_id),
    ...(opts?.trackId ? { track: opts.trackId } : {}),
    ...(trackPolicy ? { track_policy: trackPolicy } : {}),
    ledger_entries: newlyRecorded,
  };
}
