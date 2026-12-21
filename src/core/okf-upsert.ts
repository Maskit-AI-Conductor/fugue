/**
 * Surgical OKF v0.1 4-Pillar Atomic Upsert Engine (REQ-TRAC-021).
 *
 * Guarantees:
 *  - Single Write Primary (`specs/` OKF Markdown)
 *  - Layer 1 (human prose outside `<details>...</details>`) 100% byte-for-byte preserved
 *  - `--evidence-only` updates ONLY `code_refs`, `tests`/`test_refs`, `verified_commit`, `updated_at`
 *  - Blocks empty/missing `code_refs` (`422 EMPTY_CODE_REFS_REJECTED`)
 *  - Blocks excluded/missing `code_refs` (`422 POLLUTED_CODE_REF` / `422 INVALID_CODE_REF`)
 *  - Blocks stale `base_commit` / `spec_hash` (`409 STALE_EVIDENCE`) with 0 bytes written
 *  - Enforces Standalone + Pluggable human attestation (`403 HUMAN_SIGNATURE_REQUIRED`, `403 DUPLICATE_SIGNER`, etc.)
 *  - Exclusive file lock, atomic rollback on error, revision diff recording, auto `.fugue/graph-cache.json` rebuild
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { writeFileAtomic } from '../utils/yaml.js';
import { minimatch } from '../utils/glob.js';
import {
  loadConfig,
  getCodeRefExcludeGlobs,
  evaluateCodeRefs,
  type FugueConfig,
} from './project.js';
import {
  indexOkfGraph,
  stripDetailsBlocks,
  type OkfGraphCache,
} from './okf-graph.js';
import {
  verifyGateAttestations,
  type AttestationToken,
  type VerifyAttestationResult,
} from './attestation.js';

export type UpsertErrorCode =
  | 'EMPTY_CODE_REFS_REJECTED'
  | 'POLLUTED_CODE_REF'
  | 'INVALID_CODE_REF'
  | 'STALE_EVIDENCE'
  | 'FAILED_TEST_EVIDENCE'
  | 'ENTITY_NOT_FOUND'
  | 'LAYER1_INTEGRITY_VIOLATION'
  | 'LOCK_CONFLICT';

export class UpsertError extends Error {
  public readonly status: 409 | 422 | 404 | 500;
  public readonly code: UpsertErrorCode;
  public readonly details?: Record<string, unknown>;

  constructor(
    status: 409 | 422 | 404 | 500,
    code: UpsertErrorCode,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(`${status} ${code}: ${message}`);
    this.name = 'UpsertError';
    this.status = status;
    this.code = code;
    this.details = details;
  }

  toJSON(): Record<string, unknown> {
    return {
      status: this.status,
      code: this.code,
      message: this.message,
      ...(this.details ?? {}),
    };
  }
}

export interface UpsertEntityPatch {
  id: string;
  file?: string;
  base_spec_sha256?: string;
  spec_hash?: string;
  status?: string;
  code_refs?: string[];
  test_refs?: string[];
  tests?: string[];
  verified_commit?: string;
  updated_at?: string;
  revision_note?: string;
  extra_layer2?: Record<string, unknown>;
}

export interface CompletionPacket {
  packet_id?: string;
  track?: string;
  base_commit?: string;
  base_spec_sha256?: string;
  spec_hash?: string;
  caller?: string;
  attestations?: AttestationToken[];
  evidence?: {
    git_head?: string;
    passed?: number;
    failed?: number;
    skipped_required?: number;
  };
  entities: UpsertEntityPatch[];
}

export interface UpsertOptions {
  track?: string;
  evidenceOnly?: boolean;
  dryRun?: boolean;
  caller?: string;
  isTty?: boolean;
  env?: Record<string, string | undefined>;
  skipCodeExistenceCheck?: boolean;
}

export interface UpsertFileDiff {
  file: string;
  entity_ids: string[];
  before_sha256: string;
  after_sha256: string;
  layer1_sha256: string;
  layer1_preserved: boolean;
}

export interface UpsertResult {
  ok: true;
  mode: 'evidence-only' | 'surgical-details' | 'full-upsert';
  dry_run: boolean;
  track?: string;
  attestation: VerifyAttestationResult;
  files_updated: UpsertFileDiff[];
  diff_record_path?: string;
  graph_cache_updated: boolean;
}

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}

function getCurrentGitHead(projectRoot: string): string | null {
  try {
    return execSync('git rev-parse HEAD', {
      cwd: projectRoot,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

export function isCodeRefExcluded(rawRef: string, excludeGlobs: string[]): boolean {
  const hashIdx = rawRef.indexOf('#');
  const filePart = (hashIdx >= 0 ? rawRef.slice(0, hashIdx) : rawRef)
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '');
  if (!filePart) return true;
  for (const glob of excludeGlobs) {
    const g = glob.trim();
    if (!g) continue;
    if (minimatch(filePart, g)) return true;
    if (g.startsWith('**/') && minimatch(filePart, g.slice(3))) return true;
  }
  return false;
}

function formatMetaValue(val: unknown): string {
  if (Array.isArray(val)) {
    if (val.length === 0) return '[]';
    return val.map((v) => `\`${String(v)}\``).join(', ');
  }
  return `\`${String(val)}\``;
}

/**
 * Surgically patch key-value metadata lines inside a `<details>...</details>` body
 * while leaving everything outside `<details>` 100% untouched byte-for-byte.
 */
function patchDetailsInnerBody(
  innerBody: string,
  updates: Record<string, unknown>,
): string {
  const lines = innerBody.split('\n');
  const handled = new Set<string>();

  const updatedLines = lines.map((line) => {
    const match = line.match(
      /^(\s*-\s+)(?:\*\*([a-zA-Z0-9_-]+)\*\*|`([a-zA-Z0-9_-]+)`|([a-zA-Z0-9_-]+))(\s*:\s*).*$/,
    );
    if (!match) return line;
    const prefix = match[1];
    const key = (match[2] ?? match[3] ?? match[4]).trim();
    const sep = match[5];
    if (Object.prototype.hasOwnProperty.call(updates, key)) {
      handled.add(key);
      return `${prefix}**${key}**${sep}${formatMetaValue(updates[key])}`;
    }
    return line;
  });

  // Append any new keys right before trailing blank lines
  const toInsert: string[] = [];
  for (const [key, val] of Object.entries(updates)) {
    if (!handled.has(key) && val !== undefined) {
      toInsert.push(`- **${key}**: ${formatMetaValue(val)}`);
    }
  }

  if (toInsert.length > 0) {
    let insertAt = updatedLines.length;
    while (insertAt > 0 && updatedLines[insertAt - 1].trim() === '') {
      insertAt--;
    }
    updatedLines.splice(insertAt, 0, ...toInsert);
  }

  return updatedLines.join('\n');
}

/**
 * Locate entity H3 section and surgically splice ONLY inside its `<details>...</details>` block.
 * Layer 1 outside `<details>...</details>` is guaranteed 100% byte-for-byte identical.
 */
function applySurgicalEntityPatch(
  fileContent: string,
  entityId: string,
  updates: Record<string, unknown>,
): string {
  // Find exact heading start index (`### ENTITY-ID`)
  const headingRe = new RegExp(`^###[ \\t]+${entityId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:[ \\t]*$|\\b.*$)`, 'm');
  const headingMatch = headingRe.exec(fileContent);
  if (!headingMatch || headingMatch.index === undefined) {
    throw new UpsertError(404, 'ENTITY_NOT_FOUND', `Entity heading "### ${entityId}" not found in target file.`);
  }

  const sectionStart = headingMatch.index;
  // Find next H1/H2/H3 heading after sectionStart
  const restAfterHeading = fileContent.slice(sectionStart + headingMatch[0].length);
  const nextHeadingRe = /\n#{1,3}[ \t]+/;
  const nextHeadingMatch = nextHeadingRe.exec(restAfterHeading);
  const sectionEnd = nextHeadingMatch
    ? sectionStart + headingMatch[0].length + nextHeadingMatch.index
    : fileContent.length;

  const sectionSlice = fileContent.slice(sectionStart, sectionEnd);

  // Locate `<details>...</details>` inside this section
  const detailsRe = /(<details\b[^>]*>[\s\S]*?<summary\b[^>]*>[\s\S]*?<\/summary>)([\s\S]*?)(<\/details>)/i;
  const detailsMatch = detailsRe.exec(sectionSlice);

  if (detailsMatch && detailsMatch.index !== undefined) {
    const detailsOpenAndSummary = detailsMatch[1];
    const detailsBody = detailsMatch[2];
    const detailsClose = detailsMatch[3];
    const patchedBody = patchDetailsInnerBody(detailsBody, updates);
    const patchedDetails = `${detailsOpenAndSummary}${patchedBody}${detailsClose}`;

    const absDetailsStart = sectionStart + detailsMatch.index;
    const absDetailsEnd = absDetailsStart + detailsMatch[0].length;
    return (
      fileContent.slice(0, absDetailsStart) +
      patchedDetails +
      fileContent.slice(absDetailsEnd)
    );
  }

  // Fallback: if `<details>` exists without `<summary>`
  const bareDetailsRe = /(<details\b[^>]*>)([\s\S]*?)(<\/details>)/i;
  const bareMatch = bareDetailsRe.exec(sectionSlice);
  if (bareMatch && bareMatch.index !== undefined) {
    const patchedBody = patchDetailsInnerBody(bareMatch[2], updates);
    const absStart = sectionStart + bareMatch.index;
    const absEnd = absStart + bareMatch[0].length;
    return (
      fileContent.slice(0, absStart) +
      `${bareMatch[1]}${patchedBody}${bareMatch[3]}` +
      fileContent.slice(absEnd)
    );
  }

  // If no `<details>` block exists yet, append a new Layer 2 `<details>` block at end of section
  // (Note: stripping `<details>...</details>` still yields identical Layer 1!)
  const newLines = Object.entries(updates)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `- **${k}**: ${formatMetaValue(v)}`);
  const newBlock = `\n<details>\n<summary>에이전트·개발자 정밀 계약</summary>\n\n${newLines.join('\n')}\n\n</details>`;
  return fileContent.slice(0, sectionEnd) + newBlock + fileContent.slice(sectionEnd);
}

/**
 * Execute a surgical, atomic OKF upsert from a completion packet.
 */
export function executeOkfUpsert(
  fuguePath: string,
  packet: CompletionPacket,
  opts?: UpsertOptions,
): UpsertResult {
  const projectRoot = path.dirname(fuguePath);
  const config: FugueConfig = loadConfig(fuguePath);
  const trackId = opts?.track ?? packet.track;
  const trackPolicy = trackId ? config.governance?.tracks?.[trackId] : undefined;

  const evidenceOnly =
    opts?.evidenceOnly === true || trackPolicy?.mode === 'evidence-only';
  const effectiveMode: 'evidence-only' | 'surgical-details' | 'full-upsert' = evidenceOnly
    ? 'evidence-only'
    : trackPolicy?.mode ?? 'surgical-details';

  if (!Array.isArray(packet.entities) || packet.entities.length === 0) {
    throw new UpsertError(422, 'EMPTY_CODE_REFS_REJECTED', 'Completion packet must contain at least one entity.');
  }

  // 1. Validate test evidence if provided
  if (packet.evidence) {
    const { passed, failed, skipped_required } = packet.evidence;
    if (
      (typeof failed === 'number' && failed > 0) ||
      (typeof passed === 'number' && passed <= 0) ||
      (typeof skipped_required === 'number' && skipped_required > 0)
    ) {
      throw new UpsertError(
        422,
        'FAILED_TEST_EVIDENCE',
        `Test evidence did not pass (passed=${passed}, failed=${failed}, skipped_required=${skipped_required}).`,
      );
    }
  }

  // 2. Validate code_refs non-empty & non-polluted & existing BEFORE any writes
  const excludeGlobs = getCodeRefExcludeGlobs(config);
  const fileCache = new Map<string, string | null>();
  for (const entity of packet.entities) {
    const entityUpper = entity.id.trim().toUpperCase();
    const isCodeBearing = entityUpper.startsWith('REQ-') || entityUpper.startsWith('PG-');
    if (isCodeBearing) {
      const refs = Array.isArray(entity.code_refs)
        ? entity.code_refs.map((r) => String(r).trim()).filter(Boolean)
        : [];
      if (refs.length === 0) {
        throw new UpsertError(
          422,
          'EMPTY_CODE_REFS_REJECTED',
          `Entity ${entity.id} has empty or missing code_refs.`,
          { entity_id: entity.id },
        );
      }
      const polluted = refs.filter((r) => isCodeRefExcluded(r, excludeGlobs));
      if (polluted.length > 0) {
        throw new UpsertError(
          422,
          'POLLUTED_CODE_REF',
          `Entity ${entity.id} contains non-code or excluded code_refs: ${polluted.join(', ')}`,
          { entity_id: entity.id, polluted_refs: polluted },
        );
      }
      if (!opts?.skipCodeExistenceCheck) {
        const evalRes = evaluateCodeRefs(projectRoot, refs, fileCache);
        if (!evalRes.valid) {
          throw new UpsertError(
            422,
            'INVALID_CODE_REF',
            `Entity ${entity.id} has invalid/missing code_refs: ${evalRes.detail}`,
            { entity_id: entity.id, missing_files: evalRes.missingFiles, missing_symbols: evalRes.missingSymbols },
          );
        }
      }
    }
  }

  // 3. Check git HEAD staleness (`409 STALE_EVIDENCE`)
  const currentHead = getCurrentGitHead(projectRoot);
  const expectedHead = packet.base_commit ?? packet.evidence?.git_head;
  if (expectedHead && currentHead && expectedHead.trim() !== currentHead) {
    throw new UpsertError(
      409,
      'STALE_EVIDENCE',
      `Target evidence commit (${expectedHead}) is stale relative to current repository HEAD (${currentHead}).`,
      { expected_commit: expectedHead, actual_commit: currentHead },
    );
  }

  // 4. Resolve target files via current OKF graph
  const currentGraph: OkfGraphCache = indexOkfGraph(fuguePath, { writeCache: false, config });
  const patchesByFile = new Map<string, UpsertEntityPatch[]>();

  for (const entity of packet.entities) {
    const idUpper = entity.id.trim().toUpperCase();
    const graphNode = currentGraph.nodes[idUpper];
    const relFile = entity.file
      ? toPosix(entity.file)
      : graphNode?.file;
    if (!relFile) {
      throw new UpsertError(
        404,
        'ENTITY_NOT_FOUND',
        `Cannot locate OKF Markdown file for entity ${idUpper}.`,
        { entity_id: idUpper },
      );
    }
    const absFile = path.resolve(projectRoot, relFile);
    if (!fs.existsSync(absFile)) {
      throw new UpsertError(
        404,
        'ENTITY_NOT_FOUND',
        `Target OKF Markdown file does not exist: ${relFile}`,
        { entity_id: idUpper, file: relFile },
      );
    }
    if (!patchesByFile.has(relFile)) patchesByFile.set(relFile, []);
    patchesByFile.get(relFile)!.push(entity);
  }

  // 5. Check spec_hash / base_spec_sha256 staleness (`409 STALE_EVIDENCE`)
  const beforeContents = new Map<string, string>();
  const targetRelFiles = [...patchesByFile.keys()].sort();
  for (const relFile of targetRelFiles) {
    const absFile = path.resolve(projectRoot, relFile);
    const content = fs.readFileSync(absFile, 'utf-8');
    beforeContents.set(relFile, content);
    const actualFileSha = sha256(content);
    const actualNormalizedSha = sha256(content.replace(/\r\n/g, '\n'));

    const filePatches = patchesByFile.get(relFile)!;
    for (const p of filePatches) {
      const expectedSpecHash =
        p.base_spec_sha256 ?? p.spec_hash ?? packet.base_spec_sha256 ?? packet.spec_hash;
      if (expectedSpecHash) {
        const node = currentGraph.nodes[p.id.trim().toUpperCase()];
        const matchesFile =
          expectedSpecHash === actualFileSha || expectedSpecHash === actualNormalizedSha;
        const matchesSection = node && expectedSpecHash === node.section_sha256;
        if (!matchesFile && !matchesSection) {
          throw new UpsertError(
            409,
            'STALE_EVIDENCE',
            `Target OKF spec ${relFile}#${p.id.toLowerCase()} is stale relative to base_spec_sha256/spec_hash.`,
            {
              target: `${relFile}#${p.id.toLowerCase()}`,
              expected_sha256: expectedSpecHash,
              actual_sha256: actualFileSha,
            },
          );
        }
      }
    }
  }

  // 6. Compute deterministic artifact hash & verify Human Attestation Gate
  const artifactPayload = JSON.stringify({
    track: trackId ?? null,
    mode: effectiveMode,
    entities: packet.entities.map((e) => ({
      id: e.id,
      code_refs: e.code_refs ?? [],
      tests: e.tests ?? e.test_refs ?? [],
      verified_commit: e.verified_commit ?? null,
    })),
  });
  const artifactSha256 = sha256(artifactPayload);
  const tokens = Array.isArray(packet.attestations) ? packet.attestations : [];
  // Allow tokens that signed either packet artifact hash or target file sha256
  const primaryFileSha = targetRelFiles.length === 1 ? sha256(beforeContents.get(targetRelFiles[0])!) : '';
  const effectiveArtifactSha =
    tokens.length > 0 && primaryFileSha && tokens[0].artifact_sha256 === primaryFileSha
      ? primaryFileSha
      : tokens.length > 0 && tokens[0].artifact_sha256 === (packet.base_spec_sha256 ?? packet.spec_hash)
        ? tokens[0].artifact_sha256
        : artifactSha256;

  const attestation = verifyGateAttestations(
    fuguePath,
    config,
    'upsert-ssot',
    effectiveArtifactSha,
    tokens,
    {
      caller: opts?.caller ?? packet.caller,
      trackId,
      isTty: opts?.isTty,
      env: opts?.env,
      dryRun: opts?.dryRun,
    },
  );

  // 7. Compute surgical patches in memory and verify 100% Layer-1 byte preservation
  const afterContents = new Map<string, string>();
  const diffs: UpsertFileDiff[] = [];
  const nowIso = new Date().toISOString();

  for (const relFile of targetRelFiles) {
    const before = beforeContents.get(relFile)!;
    let working = before;
    const entityIds: string[] = [];

    for (const patch of patchesByFile.get(relFile)!) {
      entityIds.push(patch.id);
      const mergedTests = patch.tests ?? patch.test_refs;
      const updates: Record<string, unknown> = {};

      if (evidenceOnly) {
        // Strictly evidence-only keys: code_refs, tests/test_refs, verified_commit, updated_at
        if (patch.code_refs !== undefined) updates.code_refs = patch.code_refs;
        if (mergedTests !== undefined) {
          if (working.includes('**test_refs**') || working.includes('- test_refs:')) {
            updates.test_refs = mergedTests;
          } else {
            updates.tests = mergedTests;
          }
        }
        if (patch.verified_commit !== undefined) {
          updates.verified_commit = patch.verified_commit;
        } else if (currentHead) {
          updates.verified_commit = currentHead;
        }
        updates.updated_at = patch.updated_at ?? nowIso;
      } else {
        if (patch.status !== undefined) updates.status = patch.status;
        if (patch.code_refs !== undefined) updates.code_refs = patch.code_refs;
        if (mergedTests !== undefined) {
          if (working.includes('**test_refs**') || working.includes('- test_refs:')) {
            updates.test_refs = mergedTests;
          } else {
            updates.tests = mergedTests;
          }
        }
        if (patch.verified_commit !== undefined) updates.verified_commit = patch.verified_commit;
        updates.updated_at = patch.updated_at ?? nowIso;
        if (patch.revision_note !== undefined) updates.revision_note = patch.revision_note;
        if (patch.extra_layer2 && typeof patch.extra_layer2 === 'object') {
          for (const [k, v] of Object.entries(patch.extra_layer2)) {
            updates[k] = v;
          }
        }
      }

      working = applySurgicalEntityPatch(working, patch.id, updates);
    }

    // Mathematical Layer-1 byte-preservation assertion
    const beforeLayer1 = stripDetailsBlocks(before);
    const afterLayer1 = stripDetailsBlocks(working);
    const beforeL1Hash = sha256(beforeLayer1);
    const afterL1Hash = sha256(afterLayer1);
    if (beforeL1Hash !== afterL1Hash) {
      throw new UpsertError(
        500,
        'LAYER1_INTEGRITY_VIOLATION',
        `Surgical upsert violated Layer-1 byte preservation on ${relFile}`,
        { file: relFile, before_layer1_sha256: beforeL1Hash, after_layer1_sha256: afterL1Hash },
      );
    }

    afterContents.set(relFile, working);
    diffs.push({
      file: relFile,
      entity_ids: entityIds,
      before_sha256: sha256(before),
      after_sha256: sha256(working),
      layer1_sha256: beforeL1Hash,
      layer1_preserved: true,
    });
  }

  if (opts?.dryRun) {
    return {
      ok: true,
      mode: effectiveMode,
      dry_run: true,
      ...(trackId ? { track: trackId } : {}),
      attestation,
      files_updated: diffs,
      graph_cache_updated: false,
    };
  }

  // 8. Acquire exclusive lockfile, atomically write all files with full rollback on error
  const lockPath = path.join(fuguePath, '.upsert.lock');
  let lockFd: number | null = null;
  try {
    lockFd = fs.openSync(lockPath, 'wx');
    fs.writeFileSync(lockFd, `${process.pid}\n${nowIso}\n`, 'utf-8');
  } catch {
    throw new UpsertError(
      409,
      'LOCK_CONFLICT',
      `Another fugue upsert operation holds exclusive lock at ${lockPath}`,
    );
  }

  const writtenFiles: string[] = [];
  try {
    for (const relFile of targetRelFiles) {
      const absFile = path.resolve(projectRoot, relFile);
      writeFileAtomic(absFile, afterContents.get(relFile)!);
      writtenFiles.push(relFile);
    }

    // Record revision diff
    const changesDir = path.join(fuguePath, 'changes');
    fs.mkdirSync(changesDir, { recursive: true });
    const tsSlug = nowIso.replace(/[:.]/g, '-').slice(0, 19);
    const diffPath = path.join(changesDir, `upsert-${tsSlug}.json`);
    writeFileAtomic(
      diffPath,
      `${JSON.stringify(
        {
          recorded_at: nowIso,
          packet_id: packet.packet_id ?? null,
          track: trackId ?? null,
          mode: effectiveMode,
          gates_checked: attestation.gates_checked,
          files_updated: diffs,
        },
        null,
        2,
      )}\n`,
    );

    // Automatically rebuild `.fugue/graph-cache.json`
    indexOkfGraph(fuguePath, { writeCache: true, config });

    return {
      ok: true,
      mode: effectiveMode,
      dry_run: false,
      ...(trackId ? { track: trackId } : {}),
      attestation,
      files_updated: diffs,
      diff_record_path: toPosix(path.relative(projectRoot, diffPath)),
      graph_cache_updated: true,
    };
  } catch (err) {
    // Atomic rollback of any already-written files
    for (const relFile of writtenFiles) {
      const orig = beforeContents.get(relFile);
      if (orig !== undefined) {
        try {
          writeFileAtomic(path.resolve(projectRoot, relFile), orig);
        } catch {
          // best-effort rollback
        }
      }
    }
    throw err;
  } finally {
    if (lockFd !== null) {
      try {
        fs.closeSync(lockFd);
      } catch {
        // ignore
      }
    }
    try {
      fs.unlinkSync(lockPath);
    } catch {
      // ignore
    }
  }
}
