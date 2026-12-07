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
} from '../core/project.js';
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
  .description('Run audit: check REQ coverage, test gaps, symbol code_refs, code changes')
  .option('--quick', 'Quick audit (file-based, no model call)', true)
  .option('--gate', 'Run gate judgment (PASS/CONDITIONAL/FAIL)')
  .action(async (opts: { quick?: boolean; gate?: boolean }) => {
    try {
      const fugueDir = requireFugueDir();
      const { specs: reqs, corrupted_specs } = loadSpecsWithDiagnostics(fugueDir);

      if (corrupted_specs.length > 0) {
        printWarning(
          `Detected ${corrupted_specs.length} corrupted REQ YAML file(s) isolated during load:`,
        );
        for (const c of corrupted_specs) {
          console.log(`  ${chalk.red('CORRUPTED')} ${c.file} — ${c.error}`);
        }
      }

      if (reqs.length === 0) {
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

      console.log();
      console.log(
        `  PASS ${results.pass.length} | WARN ${results.warn.length} | TODO ${results.new.length} | STALE ${results.stale.length}`,
      );

      // Gate judgment
      if (opts.gate) {
        console.log();
        if (results.stale.length > 0 || results.fail.length > 0) {
          console.log(`  ${chalk.red.bold('Gate: FAIL')} — stale or failing items`);
        } else if (results.warn.length > 0 || results.new.length > 0 || corrupted_specs.length > 0) {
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
        ...(corrupted_specs.length > 0 ? { corrupted_specs } : {}),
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
    } catch (err: unknown) {
      printError(err instanceof Error ? err.message : String(err));
      process.exit(1);
    }
  });
