/**
 * fugue upsert — Surgical Layer-2 OKF Atomic Upsert CLI (REQ-TRAC-021, REQ-AGNT-014, REQ-AGNT-015).
 *
 * Usage:
 *   fugue upsert --packet <file-or-stdin> [--track <track-id>] [--evidence-only] [--dry-run] [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { Command } from 'commander';
import chalk from 'chalk';
import { requireFugueDir } from '../core/project.js';
import {
  executeOkfUpsert,
  UpsertError,
  type CompletionPacket,
} from '../core/okf-upsert.js';
import { AttestationError } from '../core/attestation.js';
import { printError, printSuccess } from '../utils/display.js';

function readPacketInput(packetArg: string): CompletionPacket {
  let raw: string;
  if (packetArg === '-' || packetArg === 'stdin') {
    raw = fs.readFileSync(0, 'utf-8');
  } else {
    const absPath = path.resolve(packetArg);
    if (!fs.existsSync(absPath)) {
      throw new Error(`Completion packet file not found: ${packetArg}`);
    }
    raw = fs.readFileSync(absPath, 'utf-8');
  }
  return JSON.parse(raw) as CompletionPacket;
}

export const upsertCommand = new Command('upsert')
  .description('Surgically upsert Layer-2 metadata into specs/ OKF Markdown (preserving Layer-1 bytes 100%)')
  .requiredOption('--packet <path>', 'Path to completion packet JSON file (or "-" for stdin)')
  .option('--track <trackId>', 'Governance track profile (e.g. track-h-hotfix, track-f-feature, track-p-policy)')
  .option('--evidence-only', 'Only update code_refs, tests, verified_commit, and updated_at inside <details>')
  .option('--dry-run', 'Validate gates and compute Layer-1 preservation without writing files')
  .option('--caller <caller>', 'Explicit caller channel identifier (e.g. cli-tty, git-signature, mcp)')
  .option('--json', 'Output structured JSON')
  .action(
    async (opts: {
      packet: string;
      track?: string;
      evidenceOnly?: boolean;
      dryRun?: boolean;
      caller?: string;
      json?: boolean;
    }) => {
      try {
        const fuguePath = requireFugueDir();
        const packet = readPacketInput(opts.packet);
        const result = executeOkfUpsert(fuguePath, packet, {
          track: opts.track,
          evidenceOnly: opts.evidenceOnly,
          dryRun: opts.dryRun,
          caller: opts.caller,
        });

        if (opts.json) {
          process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
          return;
        }

        const prefix = opts.dryRun ? chalk.yellow('[dry-run] ') : '';
        printSuccess(
          `${prefix}Upserted ${result.files_updated.length} file(s) in ${result.mode} mode (Layer-1 100% preserved; cache=${result.graph_cache_updated ? 'updated' : 'skipped'})`,
        );
      } catch (err: unknown) {
        if (err instanceof AttestationError || err instanceof UpsertError) {
          if (opts.json) {
            process.stdout.write(`${JSON.stringify(err.toJSON(), null, 2)}\n`);
          } else {
            printError(err.message);
          }
          process.exit(1);
        }
        if (opts.json) {
          process.stdout.write(
            `${JSON.stringify({ status: 500, code: 'UPSERT_ERROR', message: err instanceof Error ? err.message : String(err) }, null, 2)}\n`,
          );
        } else {
          printError(err instanceof Error ? err.message : String(err));
        }
        process.exit(1);
      }
    },
  );
