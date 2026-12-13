/**
 * fugue graph — OKF v0.1 4-Pillar Graph Indexer & Query CLI (REQ-TRAC-019).
 *
 * Subcommands:
 *   - fugue graph index [--okf-root <dir>] [--json]
 *   - fugue graph show <entity-id> [--depth 1|2|all] [--okf-root <dir>] [--json]
 */

import { Command } from 'commander';
import chalk from 'chalk';
import { requireFugueDir } from '../core/project.js';
import { indexOkfGraph, queryOkfGraph } from '../core/okf-graph.js';
import { printError, printInfo, printSuccess, printWarning } from '../utils/display.js';

export const graphCommand = new Command('graph').description(
  'Index and query OKF v0.1 4-pillar graph (REQ <-> PG <-> SCR <-> TC)',
);

graphCommand
  .command('index')
  .description('Parse specs/ OKF Markdown bundle and write read-only .fugue/graph-cache.json')
  .option('--okf-root <dir>', 'Override OKF specs directory')
  .option('--json', 'Output structured JSON')
  .action(async (opts: { okfRoot?: string; json?: boolean }) => {
    try {
      const fuguePath = requireFugueDir();
      const cache = indexOkfGraph(fuguePath, { okfRoot: opts.okfRoot, writeCache: true });

      if (opts.json) {
        process.stdout.write(`${JSON.stringify(cache, null, 2)}\n`);
        return;
      }

      const nodeCount = Object.keys(cache.nodes).length;
      printSuccess(
        `Indexed ${nodeCount} OKF entities, ${cache.edges.length} edges from ${chalk.cyan(cache.specs_root)}`,
      );
      if (cache.integrity.broken_links.length > 0) {
        printWarning(`Detected ${cache.integrity.broken_links.length} broken link(s):`);
        for (const bl of cache.integrity.broken_links) {
          console.log(
            `  ${chalk.red('BROKEN')} ${bl.from_id} (${bl.source_file}:${bl.line}) -> ${bl.target} (${bl.reason})`,
          );
        }
      }
      if (cache.integrity.orphan_ids.length > 0) {
        printWarning(
          `Detected ${cache.integrity.orphan_ids.length} orphan entity ID(s): ${cache.integrity.orphan_ids.join(', ')}`,
        );
      }
    } catch (err: unknown) {
      printError(err instanceof Error ? err.message : String(err));
      process.exit(1);
    }
  });

graphCommand
  .command('show <entityId>')
  .description('Show N-hop 4-pillar neighbors for an OKF entity ID (REQ/PG/SCR/TC/POL)')
  .option('--depth <depth>', 'Traversal depth (number or "all")', '2')
  .option('--okf-root <dir>', 'Override OKF specs directory')
  .option('--json', 'Output structured JSON')
  .action(
    async (entityId: string, opts: { depth?: string; okfRoot?: string; json?: boolean }) => {
      try {
        const fuguePath = requireFugueDir();
        const depth =
          opts.depth === 'all'
            ? 'all'
            : Math.max(1, Number.parseInt(opts.depth ?? '2', 10) || 2);
        const result = queryOkfGraph(fuguePath, entityId, { depth, okfRoot: opts.okfRoot });

        if (opts.json) {
          process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
          return;
        }

        if (!result.entity) {
          printWarning(`Entity not found in OKF graph: ${entityId}`);
          return;
        }

        console.log();
        printInfo(`${chalk.cyan.bold(result.entity.id)} — ${result.entity.title} [${result.entity.status}]`);
        if (result.entity.summary_human) {
          console.log(`  ${chalk.dim(result.entity.summary_human)}`);
        }
        console.log();
        console.log(`  REQs (${result.neighbors.reqs.length}): ${result.neighbors.reqs.map((n) => `${n.id}: ${n.title}`).join(', ') || '(none)'}`);
        console.log(`  PGs  (${result.neighbors.programs.length}): ${result.neighbors.programs.map((n) => `${n.id}: ${n.title}`).join(', ') || '(none)'}`);
        console.log(`  SCRs (${result.neighbors.screens.length}): ${result.neighbors.screens.map((n) => `${n.id}: ${n.title}`).join(', ') || '(none)'}`);
        console.log(`  TCs  (${result.neighbors.testcases.length}): ${result.neighbors.testcases.map((n) => `${n.id}: ${n.title}`).join(', ') || '(none)'}`);
        if (result.neighbors.policies.length > 0) {
          console.log(`  POLs (${result.neighbors.policies.length}): ${result.neighbors.policies.map((n) => `${n.id}: ${n.title}`).join(', ')}`);
        }
        console.log();
      } catch (err: unknown) {
        printError(err instanceof Error ? err.message : String(err));
        process.exit(1);
      }
    },
  );
