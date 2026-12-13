/**
 * Pluggable RTM (Requirements Traceability Matrix) Export Template Engine
 * (REQ-DLVR-009).
 *
 * - Built-in vendor-neutral template: `standard-okf-4pillar`
 * - External YAML templates: `.fugue/templates/<name>.yaml` or explicit path
 * - Strict mode (default) blocks non-code / excluded / missing `code_refs` pollution
 * - Supports CSV, JSON, and Markdown formats
 */

import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import {
  loadConfig,
  loadSpecs,
  getCodeRefExcludeGlobs,
  evaluateCodeRefs,
  type FugueConfig,
} from './project.js';
import { indexOkfGraph, type OkfGraphNode } from './okf-graph.js';
import { isCodeRefExcluded } from './okf-upsert.js';

export type RtmExportFormat = 'csv' | 'json' | 'md';

export interface RtmTemplateColumn {
  key: string;
  label: string;
}

export interface RtmTemplateDefinition {
  name: string;
  format?: RtmExportFormat[];
  columns: RtmTemplateColumn[];
}

export interface RtmPollutionFinding {
  req_id: string;
  reason: string;
  refs: string[];
}

export class RtmExportError extends Error {
  public readonly code: 'POLLUTED_CODE_REF' | 'TEMPLATE_NOT_FOUND' | 'INVALID_TEMPLATE';
  public readonly findings?: RtmPollutionFinding[];

  constructor(
    code: 'POLLUTED_CODE_REF' | 'TEMPLATE_NOT_FOUND' | 'INVALID_TEMPLATE',
    message: string,
    findings?: RtmPollutionFinding[],
  ) {
    super(`${code}: ${message}`);
    this.name = 'RtmExportError';
    this.code = code;
    this.findings = findings;
  }
}

export const STANDARD_OKF_4PILLAR_TEMPLATE: RtmTemplateDefinition = {
  name: 'standard-okf-4pillar',
  format: ['csv', 'json', 'md'],
  columns: [
    { key: 'req.id', label: 'REQ_ID' },
    { key: 'req.chapter', label: 'CHAPTER' },
    { key: 'req.title', label: 'TITLE' },
    { key: 'req.summary_human', label: 'SUMMARY' },
    { key: 'req.priority', label: 'PRIORITY' },
    { key: 'req.status', label: 'STATUS' },
    { key: 'links.programs_labeled', label: 'PROGRAMS' },
    { key: 'links.screens_labeled', label: 'SCREENS' },
    { key: 'req.code_refs', label: 'CODE_REFS' },
    { key: 'links.testcases_labeled', label: 'TESTCASES' },
    { key: 'verify.evidence_summary', label: 'VERIFY_EVIDENCE' },
    { key: 'req.revision_note', label: 'REVISION_NOTE' },
  ],
};

export interface RtmExportOptions {
  template?: string;
  format?: RtmExportFormat;
  output?: string;
  strict?: boolean;
}

export interface RtmExportResult {
  template_name: string;
  format: RtmExportFormat;
  row_count: number;
  columns: RtmTemplateColumn[];
  rows: Array<Record<string, string>>;
  rendered: string;
  output_path?: string;
}

export function loadRtmTemplate(
  fuguePath: string,
  templateArg?: string,
): RtmTemplateDefinition {
  const nameOrPath = (templateArg ?? 'standard-okf-4pillar').trim();
  if (!nameOrPath || nameOrPath === 'standard-okf-4pillar') {
    return STANDARD_OKF_4PILLAR_TEMPLATE;
  }

  const projectRoot = path.dirname(fuguePath);
  const candidates = [
    path.isAbsolute(nameOrPath) ? nameOrPath : path.resolve(projectRoot, nameOrPath),
    path.join(fuguePath, 'templates', `${nameOrPath}.yaml`),
    path.join(fuguePath, 'templates', `${nameOrPath}.yml`),
    path.join(fuguePath, 'templates', nameOrPath),
  ];

  const foundPath = candidates.find((p) => fs.existsSync(p) && fs.statSync(p).isFile());
  if (!foundPath) {
    throw new RtmExportError(
      'TEMPLATE_NOT_FOUND',
      `RTM export template "${nameOrPath}" not found (checked direct path and .fugue/templates/).`,
    );
  }

  let parsed: unknown;
  try {
    parsed = yaml.load(fs.readFileSync(foundPath, 'utf-8'));
  } catch (err) {
    throw new RtmExportError(
      'INVALID_TEMPLATE',
      `Failed to parse template YAML ${foundPath}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new RtmExportError('INVALID_TEMPLATE', `Template ${foundPath} must be a YAML mapping.`);
  }
  const obj = parsed as Record<string, unknown>;
  if (!Array.isArray(obj.columns) || obj.columns.length === 0) {
    throw new RtmExportError(
      'INVALID_TEMPLATE',
      `Template ${foundPath} must define a non-empty "columns" array.`,
    );
  }

  const columns: RtmTemplateColumn[] = obj.columns.map((c, idx) => {
    if (!c || typeof c !== 'object') {
      throw new RtmExportError('INVALID_TEMPLATE', `columns[${idx}] must be an object with key and label.`);
    }
    const rec = c as Record<string, unknown>;
    if (typeof rec.key !== 'string' || typeof rec.label !== 'string') {
      throw new RtmExportError('INVALID_TEMPLATE', `columns[${idx}] requires string "key" and "label".`);
    }
    return { key: rec.key.trim(), label: rec.label.trim() };
  });

  return {
    name: typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : nameOrPath,
    format: Array.isArray(obj.format) ? (obj.format as RtmExportFormat[]) : undefined,
    columns,
  };
}

function getByDotPath(record: Record<string, unknown>, dotKey: string): string {
  const parts = dotKey.split('.');
  let cur: unknown = record;
  for (const part of parts) {
    if (cur && typeof cur === 'object' && part in (cur as Record<string, unknown>)) {
      cur = (cur as Record<string, unknown>)[part];
    } else {
      return '';
    }
  }
  if (cur === null || cur === undefined) return '';
  if (Array.isArray(cur)) return cur.map(String).join('; ');
  return String(cur);
}

function escapeCsvCell(val: string): string {
  const s = val.replace(/\r\n/g, ' ').replace(/\n/g, ' ');
  if (/[",]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function escapeMdCell(val: string): string {
  return val.replace(/\r\n/g, ' ').replace(/\n/g, ' ').replace(/\|/g, '\\|').trim();
}

function formatLabeledNodes(nodes: OkfGraphNode[]): string {
  return nodes
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((n) => `[${n.id}: ${n.title}]`)
    .join('; ');
}

export function exportRtm(
  fuguePath: string,
  opts?: RtmExportOptions,
): RtmExportResult {
  const projectRoot = path.dirname(fuguePath);
  const config: FugueConfig = loadConfig(fuguePath);
  const template = loadRtmTemplate(fuguePath, opts?.template);
  const format: RtmExportFormat = opts?.format ?? 'csv';
  const strict = opts?.strict !== false;

  const excludeGlobs = getCodeRefExcludeGlobs(config);
  const graph = indexOkfGraph(fuguePath, { writeCache: false, config });
  const yamlSpecs = loadSpecs(fuguePath);

  // Build adjacency map for OKF graph
  const adj = new Map<string, Set<string>>();
  for (const edge of graph.edges) {
    if (!adj.has(edge.from)) adj.set(edge.from, new Set());
    if (!adj.has(edge.to)) adj.set(edge.to, new Set());
    adj.get(edge.from)!.add(edge.to);
    adj.get(edge.to)!.add(edge.from);
  }

  // Merge OKF REQ nodes + YAML REQ specs (OKF takes precedence as Single Write Primary)
  interface ExportReqRecord {
    id: string;
    chapter: string;
    title: string;
    summary_human: string;
    priority: string;
    status: string;
    code_refs: string[];
    test_refs: string[];
    verified_commit: string;
    revision_note: string;
    programs: OkfGraphNode[];
    screens: OkfGraphNode[];
    testcases: OkfGraphNode[];
  }

  const reqMap = new Map<string, ExportReqRecord>();

  for (const node of Object.values(graph.nodes)) {
    if (node.pillar !== 'REQ') continue;
    const neighbors = [...(adj.get(node.id) ?? [])]
      .map((id) => graph.nodes[id])
      .filter((n): n is OkfGraphNode => Boolean(n));
    reqMap.set(node.id, {
      id: node.id,
      chapter: node.chapter ?? '',
      title: node.title,
      summary_human: node.summary_human,
      priority: node.priority ?? 'MEDIUM',
      status: node.status,
      code_refs: [...node.code_refs],
      test_refs: [...node.test_refs],
      verified_commit: node.verified_commit ?? '',
      revision_note: node.revision_note ?? '',
      programs: neighbors.filter((n) => n.pillar === 'PG'),
      screens: neighbors.filter((n) => n.pillar === 'SCR'),
      testcases: neighbors.filter((n) => n.pillar === 'TC'),
    });
  }

  for (const spec of yamlSpecs) {
    if (reqMap.has(spec.id)) continue;
    reqMap.set(spec.id, {
      id: spec.id,
      chapter: spec.source?.section ?? '',
      title: spec.title,
      summary_human:
        typeof spec.summary_human === 'string' && spec.summary_human.trim()
          ? spec.summary_human.trim()
          : (spec.description ?? '').split('\n')[0]?.trim() ?? '',
      priority: spec.priority ?? 'MEDIUM',
      status: spec.status,
      code_refs: [...(spec.code_refs ?? [])],
      test_refs: [...(spec.test_refs ?? [])],
      verified_commit: '',
      revision_note: '',
      programs: [],
      screens: [],
      testcases: [],
    });
  }

  const sortedReqs = [...reqMap.values()].sort((a, b) => a.id.localeCompare(b.id));

  // Strict non-code / excluded / missing code_ref check
  if (strict) {
    const fileCache = new Map<string, string | null>();
    const findings: RtmPollutionFinding[] = [];
    for (const r of sortedReqs) {
      if (r.status === 'DEPRECATED') continue;
      const polluted = r.code_refs.filter((ref) => isCodeRefExcluded(ref, excludeGlobs));
      if (polluted.length > 0) {
        findings.push({
          req_id: r.id,
          reason: 'Contains non-code or excluded code_refs',
          refs: polluted,
        });
        continue;
      }
      if (r.code_refs.length > 0) {
        const evalRes = evaluateCodeRefs(projectRoot, r.code_refs, fileCache);
        if (!evalRes.valid) {
          findings.push({
            req_id: r.id,
            reason: `Missing code file or symbol (${evalRes.detail})`,
            refs: [...evalRes.missingFiles, ...evalRes.missingSymbols],
          });
        }
      }
    }
    if (findings.length > 0) {
      throw new RtmExportError(
        'POLLUTED_CODE_REF',
        `Blocked RTM export due to ${findings.length} polluted/invalid code_ref finding(s): ${findings.map((f) => `${f.req_id} (${f.refs.join(', ')})`).join('; ')}`,
        findings,
      );
    }
  }

  const rows: Array<Record<string, string>> = sortedReqs.map((r) => {
    const context: Record<string, unknown> = {
      req: {
        id: r.id,
        chapter: r.chapter,
        title: r.title,
        summary_human: r.summary_human,
        priority: r.priority,
        status: r.status,
        code_refs: r.code_refs,
        test_refs: r.test_refs,
        revision_note: r.revision_note,
      },
      links: {
        programs_labeled: formatLabeledNodes(r.programs),
        screens_labeled: formatLabeledNodes(r.screens),
        testcases_labeled: formatLabeledNodes(r.testcases),
        programs_ids: r.programs.map((n) => n.id),
        screens_ids: r.screens.map((n) => n.id),
        testcases_ids: r.testcases.map((n) => n.id),
      },
      verify: {
        verified_commit: r.verified_commit,
        evidence_summary: r.verified_commit
          ? `verified@${r.verified_commit.slice(0, 8)} (${r.testcases.length || r.test_refs.length} TCs)`
          : r.testcases.length > 0 || r.test_refs.length > 0
            ? `${r.testcases.length || r.test_refs.length} TCs linked`
            : 'unverified',
      },
    };

    const row: Record<string, string> = {};
    for (const col of template.columns) {
      row[col.label] = getByDotPath(context, col.key);
    }
    return row;
  });

  let rendered: string;
  if (format === 'json') {
    rendered = `${JSON.stringify(
      {
        template: template.name,
        columns: template.columns,
        row_count: rows.length,
        rows,
      },
      null,
      2,
    )}\n`;
  } else if (format === 'md') {
    const header = `| ${template.columns.map((c) => escapeMdCell(c.label)).join(' | ')} |`;
    const sep = `| ${template.columns.map(() => '---').join(' | ')} |`;
    const body = rows.map(
      (row) => `| ${template.columns.map((c) => escapeMdCell(row[c.label] ?? '')).join(' | ')} |`,
    );
    rendered = [
      `# Requirements Traceability Matrix (${template.name})`,
      '',
      header,
      sep,
      ...body,
      '',
    ].join('\n');
  } else {
    const header = template.columns.map((c) => escapeCsvCell(c.label)).join(',');
    const body = rows.map((row) =>
      template.columns.map((c) => escapeCsvCell(row[c.label] ?? '')).join(','),
    );
    rendered = `${[header, ...body].join('\n')}\n`;
  }

  let outputPath: string | undefined;
  if (opts?.output) {
    outputPath = path.isAbsolute(opts.output)
      ? opts.output
      : path.resolve(projectRoot, opts.output);
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, rendered, 'utf-8');
  }

  return {
    template_name: template.name,
    format,
    row_count: rows.length,
    columns: template.columns,
    rows,
    rendered,
    ...(outputPath ? { output_path: outputPath } : {}),
  };
}
