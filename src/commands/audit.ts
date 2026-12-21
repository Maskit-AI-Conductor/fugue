/**
 * fugue audit — Run audit (gap detection, symbol-aware code_refs validation, gate judgment).
 */

import fs from 'node:fs';
import path from 'node:path';
import { Command } from 'commander';
import chalk from 'chalk';
import {
  requireFugueDir,
  loadConfig,
  loadSpecsWithDiagnostics,
  loadMatrix,
  loadModels,
  loadUnknowns,
  evaluateCodeRefs,
  evaluateReqV31Warnings,
  isOkfEnabled,
} from '../core/project.js';
import { runReadabilityLint, type ReadabilityLintResult } from '../core/readability-linter.js';
import { runOkfStrictVerify, type OkfStrictVerifyReport } from '../core/okf-verify.js';
import { getConductorAdapter } from '../models/registry.js';
import { AUDIT_SYSTEM_PROMPT, buildAuditPrompt } from '../prompts/audit.js';
import { appendAgentLog } from '../agents/runner.js';
import { printError, printWarning, printInfo, createSpinner } from '../utils/display.js';
import { saveYaml } from '../utils/yaml.js';
import { emitEvent } from '../notifications/index.js';

interface AuditResult {
  id: string;
  title: string;
  detail: string;
}

export const auditCommand = new Command('audit')
  .description('Run audit: check REQ coverage, test gaps, symbol code_refs, readability (R1~R6), and opt-in OKF gates')
  .option('--quick', 'Quick audit (file-based, no model call)', true)
  .option('--gate', 'Run gate judgment (PASS/CONDITIONAL/FAIL)')
  .option('--readability', 'Run deterministic human readability, pure ASCII H3 anchor & UI heading parity linter (R1~R6)')
  .option('--readability-warn-only', 'Report readability violations as warnings instead of Gate FAIL')
  .option('--json', 'Output audit result as structured JSON')
  .action(
    async (opts: {
      quick?: boolean;
      gate?: boolean;
      readability?: boolean;
      readabilityWarnOnly?: boolean;
      json?: boolean;
    }) => {
      try {
        const fugueDir = requireFugueDir();
        const config = loadConfig(fugueDir);
        const okfEnabled = isOkfEnabled(config);

        // Standalone --readability run (also works on OKF-only specs/ workspaces without .fugue/specs/*.yaml)
        if (opts.readability && !opts.gate) {
          const lint = runReadabilityLint(fugueDir, { config });
          if (opts.json) {
            process.stdout.write(`${JSON.stringify(lint, null, 2)}\n`);
            if (!lint.passed && !opts.readabilityWarnOnly) process.exit(1);
            return;
          }
          console.log();
          if (lint.violations.length === 0) {
            printInfo(`Readability lint PASS (${lint.files_scanned} file(s) scanned, 0 violations)`);
          } else {
            for (const v of lint.violations) {
              const tag = v.severity === 'FAIL' ? chalk.red(v.rule) : chalk.yellow(v.rule);
              console.log(`  ${tag} [${v.code}] ${v.file}:${v.line} — ${v.message}`);
              console.log(`     ${chalk.dim(`→ ${v.guide}`)}`);
            }
            console.log();
            console.log(
              `  R1:${lint.counts.R1} | R2:${lint.counts.R2} | R3:${lint.counts.R3} | R4:${lint.counts.R4} | R5:${lint.counts.R5} | R6:${lint.counts.R6}`,
            );
            if (!lint.passed && !opts.readabilityWarnOnly) {
              process.exit(1);
            }
          }
          return;
        }

        const { specs: reqs, corrupted_specs } = loadSpecsWithDiagnostics(fugueDir);

        if (corrupted_specs.length > 0 && !opts.json) {
          printWarning(
            `Detected ${corrupted_specs.length} corrupted REQ YAML file(s) isolated during load:`,
          );
          for (const c of corrupted_specs) {
            console.log(`  ${chalk.red('CORRUPTED')} ${c.file} — ${c.error}`);
          }
        }

        if (reqs.length === 0 && !okfEnabled) {
          if (opts.json) {
            process.stdout.write(`${JSON.stringify({ summary: { pass: 0, warn: 0, new: 0, stale: 0, fail: 0 }, details: {} }, null, 2)}\n`);
            return;
          }
          printWarning('No valid requirements to audit. Run `fugue plan import` or `fugue snapshot` first.');
          return;
        }

      const matrix = loadMatrix(fugueDir);
      const unknowns = loadUnknowns(fugueDir);
      const entries = matrix?.entries ?? {};
      const root = path.dirname(fugueDir);
      const fileCache = new Map<string, string | null>();

      const results: Record<string, AuditResult[]> = {
        pass: [],
        warn: [],
        new: [],
        stale: [],
        fail: [],
      };

      for (const req of reqs) {
        if (req.status === 'DEPRECATED') continue;

        const entry = entries[req.id] ?? {};
        const codeRefs = entry.code_refs ?? req.code_refs ?? [];
        const testRefs = entry.test_refs ?? req.test_refs ?? [];

        const codeEval = evaluateCodeRefs(root, codeRefs, fileCache);
        const hasClauseTest =
          Array.isArray(req.clauses) &&
          req.clauses.some(
            (c) =>
              Array.isArray(c.items) &&
              c.items.some((it) => typeof it.test_ref === 'string' && it.test_ref.trim().length > 0),
          );
        const hasTest = testRefs.length > 0 || hasClauseTest;
        const v31Warnings = evaluateReqV31Warnings(req, unknowns);

        if (!codeEval.hasCode) {
          if (v31Warnings.length > 0) {
            const baseDetail = ['CONFIRMED', 'DRAFT'].includes(req.status)
              ? 'not implemented'
              : 'no code mapped';
            results.warn.push({
              id: req.id,
              title: req.title,
              detail: `${baseDetail}; ${v31Warnings.join('; ')}`,
            });
          } else if (['CONFIRMED', 'DRAFT'].includes(req.status)) {
            results.new.push({ id: req.id, title: req.title, detail: 'not implemented' });
          } else {
            results.warn.push({ id: req.id, title: req.title, detail: 'no code mapped' });
          }
        } else if (!codeEval.valid) {
          results.stale.push({ id: req.id, title: req.title, detail: codeEval.detail });
        } else if (!hasTest) {
          const detail =
            v31Warnings.length > 0 ? `no tests; ${v31Warnings.join('; ')}` : 'no tests';
          results.warn.push({ id: req.id, title: req.title, detail });
        } else if (v31Warnings.length > 0) {
          results.warn.push({
            id: req.id,
            title: req.title,
            detail: v31Warnings.join('; '),
          });
        } else {
          results.pass.push({ id: req.id, title: req.title, detail: 'ok' });
        }
      }

      // If --gate and not --quick, use conductor for deeper analysis
      if (opts.gate && !opts.quick) {
        const config = loadConfig(fugueDir);
        const registry = loadModels(fugueDir);
        try {
          const adapter = getConductorAdapter(config.conductor, registry);
          const spinner = createSpinner('Running deep audit with conductor...');
          spinner.start();

          const prompt = buildAuditPrompt(reqs);
          const deepResult = await adapter.generateJSON<{
            findings?: Array<{ req_id: string; severity: string; message: string }>;
            gate?: string;
            summary?: string;
          }>(prompt, {
            system: AUDIT_SYSTEM_PROMPT,
            maxTokens: 4096,
          });

          spinner.succeed('Deep audit complete');

          if (deepResult.summary) {
            printInfo(`Conductor: ${deepResult.summary}`);
          }

          appendAgentLog(fugueDir, {
            agent: 'auditor',
            action: 'deep-audit',
            model: adapter.name,
            started_at: new Date().toISOString(),
            completed_at: new Date().toISOString(),
            status: 'success',
            output_summary: deepResult.summary ?? 'audit complete',
          });
        } catch {
          printInfo('Deep audit skipped (conductor not available)');
        }
      }

      // Opt-in OKF strict verification & readability linter (REQ-VRFY-004/005, REQ-PDET-014)
      let okfVerify: OkfStrictVerifyReport | null = null;
      let readability: ReadabilityLintResult | null = null;
      if (okfEnabled) {
        okfVerify = runOkfStrictVerify(fugueDir, { config });
        for (const v of okfVerify.violations) {
          results.fail.push({
            id: v.entity_id,
            title: v.code,
            detail: v.message,
          });
        }
      }
      if (okfEnabled || opts.readability) {
        readability = runReadabilityLint(fugueDir, { config });
        if (okfEnabled && !opts.readabilityWarnOnly) {
          for (const v of readability.violations) {
            if (v.severity === 'FAIL') {
              results.fail.push({
                id: `${v.file}:${v.line}`,
                title: `${v.rule} ${v.code}`,
                detail: v.message,
              });
            }
          }
        }
      }

      // Compute gate verdict
      let gateVerdict: 'PASS' | 'CONDITIONAL PASS' | 'FAIL' | undefined;
      if (opts.gate) {
        if (results.stale.length > 0 || results.fail.length > 0) {
          gateVerdict = 'FAIL';
        } else if (results.warn.length > 0 || results.new.length > 0 || corrupted_specs.length > 0) {
          gateVerdict = 'CONDITIONAL PASS';
        } else {
          gateVerdict = 'PASS';
        }
      }

      if (opts.json) {
        process.stdout.write(
          `${JSON.stringify(
            {
              okf_enabled: okfEnabled,
              summary: Object.fromEntries(
                Object.entries(results).map(([k, v]) => [k, v.length]),
              ),
              details: results,
              ...(gateVerdict ? { gate: gateVerdict } : {}),
              ...(corrupted_specs.length > 0 ? { corrupted_specs } : {}),
              ...(okfVerify ? { okf_verify: okfVerify } : {}),
              ...(readability
                ? {
                    readability,
                    ...(opts.readabilityWarnOnly ? { readability_warn_only: true } : {}),
                  }
                : {}),
            },
            null,
            2,
          )}\n`,
        );
        if (opts.gate && gateVerdict === 'FAIL') {
          process.exit(1);
        }
        return;
      }

      // Display results
      console.log();

      for (const r of results.pass) {
        console.log(`  ${chalk.green('PASS')}  ${r.id}: ${r.title}`);
      }
      for (const r of results.warn) {
        console.log(`  ${chalk.yellow('WARN')}  ${r.id}: ${r.title} — ${r.detail}`);
      }
      for (const r of results.new) {
        console.log(`  ${chalk.blue('TODO')}  ${r.id}: ${r.title} — ${r.detail}`);
      }
      for (const r of results.stale) {
        console.log(`  ${chalk.red('STALE')} ${r.id}: ${r.title} — ${r.detail}`);
      }
      for (const r of results.fail) {
        console.log(`  ${chalk.red('FAIL')}  ${r.id}: ${r.title} — ${r.detail}`);
      }

      console.log();
      console.log(
        `  PASS ${results.pass.length} | WARN ${results.warn.length} | TODO ${results.new.length} | STALE ${results.stale.length} | FAIL ${results.fail.length}`,
      );

      // Gate judgment
      if (opts.gate) {
        console.log();
        if (gateVerdict === 'FAIL') {
          console.log(`  ${chalk.red.bold('Gate: FAIL')} — stale or failing items`);
        } else if (gateVerdict === 'CONDITIONAL PASS') {
          console.log(`  ${chalk.yellow.bold('Gate: CONDITIONAL PASS')} — warnings/todos remain`);
        } else {
          console.log(`  ${chalk.green.bold('Gate: PASS')}`);
        }
      }

      // Save audit result
      const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const auditResult: Record<string, unknown> = {
        timestamp: new Date().toISOString(),
        summary: Object.fromEntries(
          Object.entries(results).map(([k, v]) => [k, v.length]),
        ),
        details: results,
        ...(gateVerdict ? { gate: gateVerdict } : {}),
        ...(corrupted_specs.length > 0 ? { corrupted_specs } : {}),
        ...(readability ? { readability_counts: readability.counts } : {}),
        ...(opts.readabilityWarnOnly ? { readability_warn_only: true } : {}),
      };
      const reportsDir = path.join(fugueDir, 'reports');
      fs.mkdirSync(reportsDir, { recursive: true });
      saveYaml(path.join(reportsDir, `audit-${ts}.yaml`), auditResult);

      console.log();
      console.log(`  ${chalk.dim(`Saved to .fugue/reports/audit-${ts}.yaml`)}`);

      // Emit notification
      const summaryObj = auditResult.summary as Record<string, number>;
      const totalIssues = Object.values(summaryObj).reduce((a, b) => a + b, 0);
      await emitEvent(fugueDir, 'audit.complete', `Audit complete`, {
        Summary: Object.entries(summaryObj).map(([k, v]) => `${k}:${v}`).join(' '),
        'Total Items': String(totalIssues),
      });

      if (opts.gate && gateVerdict === 'FAIL' && okfEnabled) {
        process.exit(1);
      }
    } catch (err: unknown) {
      printError(err instanceof Error ? err.message : String(err));
      process.exit(1);
    }
  });
