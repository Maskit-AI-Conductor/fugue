/**
 * fugue export — Pluggable deliverable exporter (REQ-DLVR-009).
 *
 * Subcommands:
 *   - fugue export rtm [--template <name-or-path>] [--format csv|json|md] [--output <path>] [--no-strict]
 */

import { Command } from 'commander';
import chalk from 'chalk';
import { requireFugueDir } from '../core/project.js';
import {
  exportRtm,
  RtmExportError,
  type RtmExportFormat,
} from '../core/rtm-export.js';
import { printError, printSuccess } from '../utils/display.js';

export const exportCommand = new Command('export').description(
  'Export traceability deliverables using pluggable templates',
);

exportCommand
  .command('rtm')
  .description('Export Requirements Traceability Matrix (RTM) with built-in or custom YAML template')
  .option('--template <nameOrPath>', 'Template name (default: standard-okf-4pillar) or YAML path', 'standard-okf-4pillar')
  .option('--format <format>', 'Output format: csv, json, or md', 'csv')
  .option('--output <path>', 'Write output to file path instead of stdout')
  .option('--no-strict', 'Disable strict pollution/missing code_refs blocking')
  .action(
    async (opts: {
      template?: string;
      format?: string;
      output?: string;
      strict?: boolean;
    }) => {
      try {
        const fuguePath = requireFugueDir();
        const fmt = (opts.format ?? 'csv').toLowerCase() as RtmExportFormat;
        if (!['csv', 'json', 'md'].includes(fmt)) {
          throw new Error(`Unsupported format "${opts.format}". Expected csv, json, or md.`);
        }

        const result = exportRtm(fuguePath, {
          template: opts.template,
          format: fmt,
          output: opts.output,
          strict: opts.strict !== false,
        });

        if (result.output_path) {
          printSuccess(
            `Exported RTM (${result.row_count} rows, template=${result.template_name}, format=${result.format}) → ${chalk.cyan(result.output_path)}`,
          );
        } else {
          process.stdout.write(result.rendered);
        }
      } catch (err: unknown) {
        if (err instanceof RtmExportError) {
          printError(err.message);
          process.exit(1);
        }
        printError(err instanceof Error ? err.message : String(err));
        process.exit(1);
      }
    },
  );
