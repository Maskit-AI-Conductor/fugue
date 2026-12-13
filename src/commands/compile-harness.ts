/**
 * fugue compile-harness — Compile deterministic AGENTS.md harness from .fugue/ SSOT or check drift.
 */

import { Command } from 'commander';
import chalk from 'chalk';
import { requireFugueDir } from '../core/project.js';
import {
  compileHarness,
  writeCompiledHarness,
  checkHarnessDrift,
} from '../core/harness.js';
import { printSuccess, printError, printWarning, printInfo } from '../utils/display.js';

export const compileHarnessCommand = new Command('compile-harness')
  .description('Compile deterministic AGENTS.md harness from .fugue/ SSOT or check for drift')
  .option('--task <taskId>', 'Compile task-scoped harness for TASK-NNN')
  .option('--out <filepath>', 'Output file path (default: <projectRoot>/AGENTS.md)')
  .option('--check', 'Check whether target harness file is in sync without overwriting')
  .option('--stdout', 'Print compiled harness markdown to stdout')
  .action(
    async (opts: {
      task?: string;
      out?: string;
      check?: boolean;
      stdout?: boolean;
    }) => {
      try {
        const fugueDir = requireFugueDir();

        if (opts.check) {
          const drift = checkHarnessDrift(fugueDir, {
            taskId: opts.task,
            outPath: opts.out,
          });

          if (drift.inSync) {
            printSuccess(
              `HARNESS_IN_SYNC (${drift.targetPath}) [sha256:${drift.expectedHash.slice(0, 12)}]`,
            );
            process.exit(0);
          } else {
            printWarning(
              `HARNESS_DRIFT_DETECTED (${drift.targetPath}): ${drift.reason ?? 'content mismatch'}`,
            );
            printInfo(`Expected sha256: ${drift.expectedHash}`);
            if (drift.existingHash) {
              printInfo(`Existing sha256: ${drift.existingHash}`);
            }
            process.exit(1);
          }
        }

        if (opts.stdout && !opts.out) {
          const compiled = compileHarness(fugueDir, { taskId: opts.task });
          process.stdout.write(compiled.markdown);
          return;
        }

        const { outPath, compiled } = writeCompiledHarness(fugueDir, {
          taskId: opts.task,
          outPath: opts.out,
        });

        if (opts.stdout) {
          process.stdout.write(compiled.markdown);
        } else {
          printSuccess(`Compiled AGENTS.md harness → ${chalk.cyan(outPath)}`);
          console.log(
            `  ${chalk.dim('sha256:')} ${compiled.hash} ${chalk.dim(
              `| policies: ${compiled.stats.policies_count}, reqs: ${compiled.stats.reqs_count}, rule_patches: ${compiled.stats.rule_patches_count}`,
            )}`,
          );
        }
      } catch (err: unknown) {
        printError(err instanceof Error ? err.message : String(err));
        process.exit(1);
      }
    },
  );
