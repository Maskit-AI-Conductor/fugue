/**
 * OKF v0.1 4-Pillar Markdown Graph Parser, Indexer & Derived Read-Only Cache
 * (REQ-CORE-008, REQ-TRAC-019).
 *
 * 100% deterministic, zero-LLM, local file I/O only.
 * Single Write Primary: `specs/` (or `okf.specs_dir` / `okf.root`)
 * Read-Only Derived Cache: `.fugue/graph-cache.json` (or `okf.cache_path`)
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import { writeFileAtomic } from '../utils/yaml.js';
import {
  loadConfig,
  resolveOkfSpecsDir,
  resolveOkfCachePath,
  classifyOkfPillar,
  type FugueConfig,
  type OkfPillar,
} from './project.js';

export type OkfNodePillar = OkfPillar | 'POL';

export interface OkfParsedLink {
  raw: string;
  label: string;
  target: string;
  targetFile: string;
  targetAnchor: string;
  targetId: string | null;
  isBare: boolean;
  line: number;
}

export interface OkfLockedUiActionMeta {
  screen_id: string;
  action: string;
  reason?: string;
}

export interface OkfInvariantMeta {
  id: string;
  rule: string;
  owner_req?: string;
}

export interface OkfGraphNode {
  id: string;
  pillar: OkfNodePillar;
  anchor: string;
  title: string;
  summary_human: string;
  status: string;
  priority?: string;
  chapter?: string;
  file: string;
  line: number;
  kind?: string;
  tc_category?: string;
  code_refs: string[];
  test_refs: string[];
  tables: string[];
  endpoints_or_symbols: string[];
  rules: string[];
  invariants: OkfInvariantMeta[];
  locked_ui_actions: OkfLockedUiActionMeta[];
  verified_commit?: string;
  updated_at?: string;
  revision_note?: string;
  layer1_sha256: string;
  section_sha256: string;
  raw_layer2_meta?: Record<string, unknown>;
}

export interface OkfGraphEdge {
  from: string;
  to: string;
  type: 'link' | 'meta_ref';
  source_file: string;
  line: number;
}

export interface OkfBrokenLink {
  from_id: string;
  source_file: string;
  line: number;
  target: string;
  reason: string;
}

export interface OkfGraphIntegrity {
  broken_links: OkfBrokenLink[];
  orphan_ids: string[];
}

export interface OkfGraphCache {
  schema_version: 'okf-4pillar/v1';
  read_only_derived_cache: true;
  generated_at: string;
  specs_root: string;
  source_hashes: Record<string, string>;
  nodes: Record<string, OkfGraphNode>;
  edges: OkfGraphEdge[];
  integrity: OkfGraphIntegrity;
}

export interface OkfGraphQueryResult {
  schema_version: 'okf-4pillar/v1';
  entity: OkfGraphNode | null;
  neighbors: {
    reqs: OkfGraphNode[];
    programs: OkfGraphNode[];
    screens: OkfGraphNode[];
    testcases: OkfGraphNode[];
    policies: OkfGraphNode[];
  };
  integrity: OkfGraphIntegrity;
  warnings?: string[];
}

const ENTITY_ID_IN_HEADING_RE = /\b((?:REQ|PG|SCR|TC|POL)-[A-Z0-9-]+)\b/;
const PURE_ASCII_H3_RE = /^###\s+((?:REQ|PG|SCR|TC|POL)-[A-Z0-9-]+)\s*$/;
const MARKDOWN_LINK_RE = /(?<!\\)\[([^\]]+)\]\(([^)\n]+)\)/g;
const BARE_ID_LABEL_RE = /^(?:REQ|PG|SCR|TC|POL)-[A-Z0-9-]+$/;
const LABELED_ID_PREFIX_RE = /^((?:REQ|PG|SCR|TC|POL)-[A-Z0-9-]+)(?:\s*:\s*(.+))?$/;

function compareLex(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}

/**
 * Recursively collect all .md files under a directory in deterministic POSIX order.
 */
export function collectMarkdownFiles(rootDir: string): string[] {
  if (!fs.existsSync(rootDir)) return [];
  const results: string[] = [];

  function walk(dir: string): void {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        results.push(full);
      }
    }
  }

  walk(rootDir);
  results.sort((a, b) => compareLex(toPosix(a), toPosix(b)));
  return results;
}

/**
 * Strip `<details>...</details>` blocks to isolate Layer 1 human prose verbatim.
 */
export function stripDetailsBlocks(markdown: string): string {
  return markdown.replace(/<details\b[^>]*>[\s\S]*?<\/details>/gi, '');
}

/**
 * Extract all `<details>...</details>` inner bodies from a section.
 */
function extractDetailsBodies(sectionText: string): string[] {
  const bodies: string[] = [];
  const re = /<details\b[^>]*>([\s\S]*?)<\/details>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sectionText)) !== null) {
    let body = m[1];
    body = body.replace(/<summary\b[^>]*>[\s\S]*?<\/summary>/i, '');
    bodies.push(body);
  }
  return bodies;
}

function parseStringListValue(val: unknown): string[] {
  if (Array.isArray(val)) {
    return val
      .map((item) => (typeof item === 'string' ? item.trim() : String(item ?? '').trim()))
      .filter(Boolean);
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed || trimmed === '[]' || trimmed === 'none' || trimmed === '—') return [];
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      try {
        const parsed = yaml.load(trimmed);
        if (Array.isArray(parsed)) return parseStringListValue(parsed);
      } catch {
        // fallback comma split
      }
      return trimmed
        .slice(1, -1)
        .split(',')
        .map((s) => s.trim().replace(/^['"`]|['"`]$/g, ''))
        .filter(Boolean);
    }
    return trimmed
      .split(/[,;]/)
      .map((s) => s.trim().replace(/^['"`]|['"`]$/g, ''))
      .filter(Boolean);
  }
  return [];
}

/**
 * Parse structured Layer 2 metadata from `<details>` blocks (supports YAML code fences
 * AND markdown key-value bullet lists like `- **code_refs**: \`src/a.ts#fn\`` or `- code_refs: [...]`).
 */
export function parseLayer2Metadata(detailsBodies: string[]): Record<string, unknown> {
  const meta: Record<string, unknown> = {};

  for (const body of detailsBodies) {
    // 1. Parse fenced yaml / yml / json blocks inside <details>
    const fenceRe = /```(?:yaml|yml|json)\s*\n([\s\S]*?)```/gi;
    let fm: RegExpExecArray | null;
    while ((fm = fenceRe.exec(body)) !== null) {
      try {
        const parsed = yaml.load(fm[1]);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          Object.assign(meta, parsed as Record<string, unknown>);
        }
      } catch {
        // ignore unparseable example blocks
      }
    }

    // 2. Parse bullet key-value lines outside code fences
    const withoutFences = body.replace(/```[\s\S]*?```/g, '');
    const lines = withoutFences.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const kvMatch = line.match(
        /^\s*-\s+(?:\*\*([a-zA-Z0-9_-]+)\*\*|`([a-zA-Z0-9_-]+)`|([a-zA-Z0-9_-]+))\s*:\s*(.*)$/,
      );
      if (!kvMatch) continue;
      const key = (kvMatch[1] ?? kvMatch[2] ?? kvMatch[3]).trim();
      const rawVal = (kvMatch[4] ?? '').trim();

      if (rawVal.length > 0) {
        // Check if value is backtick list or YAML inline array or scalar
        if (rawVal.startsWith('[') && rawVal.endsWith(']')) {
          meta[key] = parseStringListValue(rawVal);
        } else if (rawVal.includes('`')) {
          const ticks = [...rawVal.matchAll(/`([^`]+)`/g)].map((x) => x[1].trim()).filter(Boolean);
          if (
            [
              'code_refs',
              'test_refs',
              'tests',
              'tables',
              'endpoints_or_symbols',
              'endpoints',
              'linked_reqs',
              'linked_pgs',
              'linked_scrs',
              'linked_tcs',
              'locked_ui_actions',
            ].includes(key)
          ) {
            meta[key] = ticks.length > 0 ? ticks : parseStringListValue(rawVal);
          } else {
            meta[key] = ticks.length === 1 ? ticks[0] : rawVal.replace(/^`|`$/g, '');
          }
        } else {
          meta[key] = rawVal.replace(/^['"]|['"]$/g, '');
        }
      } else {
        // Collect indented sub-bullets
        const subItems: string[] = [];
        let j = i + 1;
        while (j < lines.length) {
          const subMatch = lines[j].match(/^\s{2,}-\s+(.+)$/);
          if (!subMatch) break;
          subItems.push(subMatch[1].trim().replace(/^['"`]|['"`]$/g, ''));
          j++;
        }
        if (subItems.length > 0) {
          meta[key] = subItems;
          i = j - 1;
        }
      }
    }
  }

  return meta;
}

function extractSummaryHuman(layer1Lines: string[]): string {
  // Look for explicit "무슨 기능인가" bullet or paragraph
  const joined = layer1Lines.join('\n');
  const narrativeMatch = joined.match(
    /(?:^|\n)\s*(?:-\s*)?\*\*무슨 기능인가[^*]*\*\*\s*:?\s*([\s\S]*?)(?=\n\s*-\s*\*\*|\n#{1,6}\s|$)/,
  );
  if (narrativeMatch) {
    const cleaned = narrativeMatch[1]
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .join(' ')
      .trim();
    if (cleaned.length > 0) return cleaned;
  }

  // Fallback: first plain paragraph after heading & bold title
  const paraLines: string[] = [];
  let started = false;
  for (let i = 1; i < layer1Lines.length; i++) {
    const trimmed = layer1Lines[i].trim();
    if (!started) {
      if (!trimmed) continue;
      if (/^\*\*[^*]+\*\*$/.test(trimmed)) continue; // bold title line
      if (trimmed.startsWith('|') || trimmed.startsWith('```')) break;
      started = true;
      paraLines.push(trimmed.replace(/^-\s*/, ''));
    } else {
      if (!trimmed || trimmed.startsWith('```') || trimmed.startsWith('|')) break;
      paraLines.push(trimmed);
    }
  }
  return paraLines.join(' ').trim();
}

function extractMarkdownLinks(
  lines: string[],
  startLine1Based: number,
): OkfParsedLink[] {
  const links: OkfParsedLink[] = [];
  let inFence = false;
  let fenceChar = '';

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    const fence = line.match(/^\s*(`{3,}|~{3,})/);
    if (fence) {
      const ch = fence[1][0];
      if (!inFence) {
        inFence = true;
        fenceChar = ch;
      } else if (ch === fenceChar) {
        inFence = false;
        fenceChar = '';
      }
      continue;
    }
    if (inFence) continue;

    MARKDOWN_LINK_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = MARKDOWN_LINK_RE.exec(line)) !== null) {
      const label = m[1].trim();
      const target = m[2].trim();
      if (/^https?:\/\//i.test(target) || target.startsWith('mailto:')) continue;

      const hashIdx = target.indexOf('#');
      const targetFile = hashIdx >= 0 ? target.slice(0, hashIdx).trim() : target;
      const targetAnchor = hashIdx >= 0 ? target.slice(hashIdx + 1).trim() : '';

      let targetId: string | null = null;
      const labelIdMatch = label.match(LABELED_ID_PREFIX_RE);
      if (labelIdMatch && classifyOkfPillar(labelIdMatch[1])) {
        targetId = labelIdMatch[1];
      } else if (targetAnchor) {
        const upperAnchor = targetAnchor.toUpperCase();
        if (classifyOkfPillar(upperAnchor)) {
          targetId = upperAnchor;
        }
      }

      links.push({
        raw: m[0],
        label,
        target,
        targetFile,
        targetAnchor,
        targetId,
        isBare: BARE_ID_LABEL_RE.test(label),
        line: startLine1Based + idx,
      });
    }
  }

  return links;
}

interface ParsedFileResult {
  relFile: string;
  sha256: string;
  nodes: OkfGraphNode[];
  anchors: Set<string>;
  linksByNode: Map<string, OkfParsedLink[]>;
}

function slugifyAsciiAnchor(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[`*_~[\]()]/g, '')
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-');
}

export function parseOkfMarkdownFile(
  projectRoot: string,
  absFilePath: string,
): ParsedFileResult {
  const raw = fs.readFileSync(absFilePath, 'utf-8').replace(/\r\n/g, '\n');
  const relFile = toPosix(path.relative(projectRoot, absFilePath));
  const fileHash = sha256(raw);
  const lines = raw.split('\n');

  // Parse optional YAML frontmatter
  let frontmatter: Record<string, unknown> = {};
  let bodyStartIdx = 0;
  if (lines[0] === '---') {
    for (let i = 1; i < lines.length; i++) {
      if (lines[i] === '---') {
        try {
          const parsed = yaml.load(lines.slice(1, i).join('\n'));
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            frontmatter = parsed as Record<string, unknown>;
          }
        } catch {
          // ignore malformed frontmatter
        }
        bodyStartIdx = i + 1;
        break;
      }
    }
  }

  const anchors = new Set<string>();
  const nodes: OkfGraphNode[] = [];
  const linksByNode = new Map<string, OkfParsedLink[]>();

  // Identify heading boundaries (ignore fenced code blocks)
  interface HeadingPos {
    lineIdx: number;
    level: number;
    text: string;
  }
  const headings: HeadingPos[] = [];
  let inFence = false;
  let fenceChar = '';

  for (let i = bodyStartIdx; i < lines.length; i++) {
    const line = lines[i];
    const fence = line.match(/^\s*(`{3,}|~{3,})/);
    if (fence) {
      const ch = fence[1][0];
      if (!inFence) {
        inFence = true;
        fenceChar = ch;
      } else if (ch === fenceChar) {
        inFence = false;
        fenceChar = '';
      }
      continue;
    }
    if (inFence) continue;

    const hm = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (hm) {
      const level = hm[1].length;
      const text = hm[2].trim();
      headings.push({ lineIdx: i, level, text });
      anchors.add(slugifyAsciiAnchor(text));
    }
  }

  let currentChapter = typeof frontmatter.chapter === 'string' ? frontmatter.chapter : '';

  for (let hIdx = 0; hIdx < headings.length; hIdx++) {
    const h = headings[hIdx];
    if (h.level === 2) {
      currentChapter = h.text;
      continue;
    }
    if (h.level !== 3) continue;

    const pureMatch = h.text.match(/^((?:REQ|PG|SCR|TC|POL)-[A-Z0-9-]+)$/);
    const anyIdMatch = h.text.match(ENTITY_ID_IN_HEADING_RE);
    const entityId = pureMatch ? pureMatch[1] : anyIdMatch ? anyIdMatch[1] : null;
    if (!entityId) continue;

    const pillar = classifyOkfPillar(entityId);
    if (!pillar) continue;

    // Determine end of this H3 section (before next H1/H2/H3)
    let endIdx = lines.length;
    for (let next = hIdx + 1; next < headings.length; next++) {
      if (headings[next].level <= 3) {
        endIdx = headings[next].lineIdx;
        break;
      }
    }

    const sectionLines = lines.slice(h.lineIdx, endIdx);
    const sectionText = sectionLines.join('\n');
    const layer1Text = stripDetailsBlocks(sectionText);
    const layer1Lines = layer1Text.split('\n');

    // Determine title: next non-empty line if `**...**`, else heading remainder
    let title = '';
    for (let j = 1; j < Math.min(sectionLines.length, 5); j++) {
      const candidate = sectionLines[j].trim();
      if (!candidate) continue;
      const boldMatch = candidate.match(/^\*\*(.+?)\*\*$/);
      if (boldMatch) {
        title = boldMatch[1].trim();
      }
      break;
    }
    if (!title && !PURE_ASCII_H3_RE.test(lines[h.lineIdx])) {
      title = h.text
        .replace(entityId, '')
        .replace(/^[\s:\-\[\]]+/, '')
        .trim();
    }
    if (!title) title = entityId;

    const detailsBodies = extractDetailsBodies(sectionText);
    const meta = parseLayer2Metadata(detailsBodies);

    const codeRefs = parseStringListValue(meta.code_refs);
    const testRefs = [
      ...new Set([
        ...parseStringListValue(meta.test_refs),
        ...parseStringListValue(meta.tests),
      ]),
    ];
    const tables = parseStringListValue(meta.tables);
    const endpointsOrSymbols = [
      ...new Set([
        ...parseStringListValue(meta.endpoints_or_symbols),
        ...parseStringListValue(meta.endpoints),
      ]),
    ];

    // Status: check Layer 2 meta or Layer 1 `- **상태**: DONE` / `status: DONE`
    let status = typeof meta.status === 'string' && meta.status.trim() ? meta.status.trim().toUpperCase() : '';
    if (!status) {
      const stMatch = layer1Text.match(/(?:status|상태)\*{0,2}\s*:\s*`?([A-Z_]+)`?/i);
      if (stMatch) status = stMatch[1].toUpperCase();
    }
    if (!status && typeof frontmatter.status === 'string') {
      status = frontmatter.status.toUpperCase();
    }
    if (!status) status = 'CONFIRMED';

    let priority = typeof meta.priority === 'string' ? meta.priority.toUpperCase() : undefined;
    if (!priority) {
      const prMatch = layer1Text.match(/(?:priority|우선순위)\*{0,2}\s*:\s*`?(HIGH|MEDIUM|LOW)`?/i);
      if (prMatch) priority = prMatch[1].toUpperCase();
    }

    const summaryHuman =
      typeof meta.summary_human === 'string' && meta.summary_human.trim()
        ? meta.summary_human.trim()
        : extractSummaryHuman(layer1Lines);

    // Rules (for POL-*)
    const rules = parseStringListValue(meta.rules);
    if (pillar === 'POL' && rules.length === 0) {
      for (const l of layer1Lines.slice(1)) {
        const bm = l.match(/^\s*(?:-\s+|\d+\.\s+)(.+)$/);
        if (bm && !bm[1].startsWith('**무슨 기능인가') && !bm[1].startsWith('**연결')) {
          rules.push(bm[1].trim());
        }
      }
    }

    // Invariants
    const invariants: OkfInvariantMeta[] = [];
    if (Array.isArray(meta.invariants)) {
      meta.invariants.forEach((inv, idx) => {
        if (typeof inv === 'string') {
          invariants.push({
            id: `INV-${entityId}-${String(idx + 1).padStart(2, '0')}`,
            rule: inv,
            owner_req: pillar === 'REQ' ? entityId : undefined,
          });
        } else if (inv && typeof inv === 'object') {
          const obj = inv as Record<string, unknown>;
          invariants.push({
            id: String(obj.id ?? `INV-${entityId}-${String(idx + 1).padStart(2, '0')}`),
            rule: String(obj.rule ?? ''),
            owner_req: typeof obj.owner_req === 'string' ? obj.owner_req : pillar === 'REQ' ? entityId : undefined,
          });
        }
      });
    }

    // Locked UI actions
    const lockedUiActions: OkfLockedUiActionMeta[] = [];
    if (Array.isArray(meta.locked_ui_actions)) {
      for (const item of meta.locked_ui_actions) {
        if (typeof item === 'string' && item.trim()) {
          lockedUiActions.push({
            screen_id: pillar === 'SCR' ? entityId : String(meta.screen_id ?? entityId),
            action: item.trim(),
            reason: typeof meta.lock_reason === 'string' ? meta.lock_reason : undefined,
          });
        } else if (item && typeof item === 'object') {
          const obj = item as Record<string, unknown>;
          lockedUiActions.push({
            screen_id: String(obj.screen_id ?? (pillar === 'SCR' ? entityId : entityId)),
            action: String(obj.action ?? ''),
            reason: typeof obj.reason === 'string' ? obj.reason : undefined,
          });
        }
      }
    }

    const node: OkfGraphNode = {
      id: entityId,
      pillar,
      anchor: entityId.toLowerCase(),
      title,
      summary_human: summaryHuman,
      status,
      ...(priority ? { priority } : {}),
      ...(currentChapter ? { chapter: currentChapter } : {}),
      file: relFile,
      line: h.lineIdx + 1,
      ...(typeof meta.kind === 'string' ? { kind: meta.kind } : {}),
      ...(typeof meta.tc_category === 'string' ? { tc_category: meta.tc_category } : {}),
      code_refs: codeRefs,
      test_refs: testRefs,
      tables,
      endpoints_or_symbols: endpointsOrSymbols,
      rules,
      invariants,
      locked_ui_actions: lockedUiActions,
      ...(typeof meta.verified_commit === 'string' ? { verified_commit: meta.verified_commit } : {}),
      ...(typeof meta.updated_at === 'string' ? { updated_at: meta.updated_at } : {}),
      ...(typeof meta.revision_note === 'string' ? { revision_note: meta.revision_note } : {}),
      layer1_sha256: sha256(layer1Text),
      section_sha256: sha256(sectionText),
      raw_layer2_meta: meta,
    };

    anchors.add(entityId.toLowerCase());
    nodes.push(node);
    linksByNode.set(entityId, extractMarkdownLinks(sectionLines, h.lineIdx + 1));
  }

  return { relFile, sha256: fileHash, nodes, anchors, linksByNode };
}

/**
 * Parse `specs/` OKF v0.1 bundle and build the deterministic 4-Pillar graph.
 * Atomically writes the read-only derived cache `.fugue/graph-cache.json`.
 */
export function indexOkfGraph(
  fuguePath: string,
  opts?: { okfRoot?: string; writeCache?: boolean; config?: FugueConfig },
): OkfGraphCache {
  const projectRoot = path.dirname(fuguePath);
  const config = opts?.config ?? loadConfig(fuguePath);
  const specsDir = opts?.okfRoot
    ? path.isAbsolute(opts.okfRoot)
      ? opts.okfRoot
      : path.resolve(projectRoot, opts.okfRoot)
    : resolveOkfSpecsDir(fuguePath, config);
  const cachePath = resolveOkfCachePath(fuguePath, config);

  const mdFiles = collectMarkdownFiles(specsDir);
  const sourceHashes: Record<string, string> = {};
  const nodeMap = new Map<string, OkfGraphNode>();
  const fileAnchors = new Map<string, Set<string>>();
  const allParsedFiles: ParsedFileResult[] = [];

  for (const absFile of mdFiles) {
    const parsed = parseOkfMarkdownFile(projectRoot, absFile);
    allParsedFiles.push(parsed);
    sourceHashes[parsed.relFile] = parsed.sha256;
    fileAnchors.set(parsed.relFile, parsed.anchors);
    for (const node of parsed.nodes) {
      nodeMap.set(node.id, node);
    }
  }

  const edgeSet = new Set<string>();
  const edges: OkfGraphEdge[] = [];
  const brokenLinks: OkfBrokenLink[] = [];

  function addEdge(from: string, to: string, type: 'link' | 'meta_ref', sourceFile: string, line: number): void {
    if (from === to) return;
    const key = `${from}->${to}`;
    if (edgeSet.has(key)) return;
    edgeSet.add(key);
    edges.push({ from, to, type, source_file: sourceFile, line });
  }

  for (const parsed of allParsedFiles) {
    const absCurrentFile = path.resolve(projectRoot, parsed.relFile);
    const currentDir = path.dirname(absCurrentFile);

    for (const node of parsed.nodes) {
      // 1. Links extracted from Markdown
      const links = parsed.linksByNode.get(node.id) ?? [];
      for (const link of links) {
        let resolvedRelTarget = parsed.relFile;
        if (link.targetFile) {
          const absTarget = path.resolve(currentDir, link.targetFile);
          resolvedRelTarget = toPosix(path.relative(projectRoot, absTarget));
          if (!fs.existsSync(absTarget)) {
            brokenLinks.push({
              from_id: node.id,
              source_file: parsed.relFile,
              line: link.line,
              target: link.target,
              reason: `Target file does not exist: ${resolvedRelTarget}`,
            });
            continue;
          }
        }

        if (link.targetAnchor) {
          const targetAnchorLower = link.targetAnchor.toLowerCase();
          const knownAnchors = fileAnchors.get(resolvedRelTarget);
          const targetEntityExists =
            link.targetId !== null && nodeMap.has(link.targetId);

          if (knownAnchors && !knownAnchors.has(targetAnchorLower) && !targetEntityExists) {
            brokenLinks.push({
              from_id: node.id,
              source_file: parsed.relFile,
              line: link.line,
              target: link.target,
              reason: `Anchor #${link.targetAnchor} not found in ${resolvedRelTarget}`,
            });
            continue;
          }
        }

        if (link.targetId) {
          if (!nodeMap.has(link.targetId)) {
            brokenLinks.push({
              from_id: node.id,
              source_file: parsed.relFile,
              line: link.line,
              target: link.target,
              reason: `Referenced entity ${link.targetId} does not exist in OKF bundle`,
            });
          } else {
            addEdge(node.id, link.targetId, 'link', parsed.relFile, link.line);
          }
        }
      }

      // 2. Explicit Layer 2 linked_* metadata references
      const meta = node.raw_layer2_meta ?? {};
      for (const metaKey of [
        'linked_reqs',
        'linked_pgs',
        'linked_scrs',
        'linked_tcs',
        'linked_pols',
        'linked_policies',
      ]) {
        const refs = parseStringListValue(meta[metaKey]);
        for (const refId of refs) {
          const normalizedRef = refId.trim().toUpperCase();
          if (!classifyOkfPillar(normalizedRef)) continue;
          if (!nodeMap.has(normalizedRef)) {
            brokenLinks.push({
              from_id: node.id,
              source_file: parsed.relFile,
              line: node.line,
              target: normalizedRef,
              reason: `Layer 2 ${metaKey} references missing entity ${normalizedRef}`,
            });
          } else {
            addEdge(node.id, normalizedRef, 'meta_ref', parsed.relFile, node.line);
          }
        }
      }
    }
  }

  // Sort nodes and edges deterministically
  const sortedNodeIds = [...nodeMap.keys()].sort(compareLex);
  const sortedNodes: Record<string, OkfGraphNode> = {};
  for (const id of sortedNodeIds) {
    sortedNodes[id] = nodeMap.get(id)!;
  }

  edges.sort((a, b) => compareLex(a.from, b.from) || compareLex(a.to, b.to));
  brokenLinks.sort(
    (a, b) =>
      compareLex(a.source_file, b.source_file) ||
      a.line - b.line ||
      compareLex(a.target, b.target),
  );

  // Detect orphan entities (active 4-pillar nodes with zero incoming or outgoing edges)
  const degree = new Map<string, number>();
  for (const e of edges) {
    degree.set(e.from, (degree.get(e.from) ?? 0) + 1);
    degree.set(e.to, (degree.get(e.to) ?? 0) + 1);
  }
  const orphanIds = sortedNodeIds.filter((id) => {
    const n = sortedNodes[id];
    if (n.status === 'DEPRECATED') return false;
    return (degree.get(id) ?? 0) === 0;
  });

  const cache: OkfGraphCache = {
    schema_version: 'okf-4pillar/v1',
    read_only_derived_cache: true,
    generated_at: new Date().toISOString(),
    specs_root: toPosix(path.relative(projectRoot, specsDir)) || 'specs',
    source_hashes: sourceHashes,
    nodes: sortedNodes,
    edges,
    integrity: {
      broken_links: brokenLinks,
      orphan_ids: orphanIds,
    },
  };

  if (opts?.writeCache !== false) {
    writeFileAtomic(cachePath, `${JSON.stringify(cache, null, 2)}\n`);
  }

  return cache;
}

/**
 * Load fresh OKF graph cache if up-to-date, otherwise deterministically rebuild from `specs/`.
 */
export function loadOrRebuildOkfGraph(
  fuguePath: string,
  opts?: { okfRoot?: string; forceRebuild?: boolean },
): OkfGraphCache {
  const projectRoot = path.dirname(fuguePath);
  const config = loadConfig(fuguePath);
  const specsDir = opts?.okfRoot
    ? path.isAbsolute(opts.okfRoot)
      ? opts.okfRoot
      : path.resolve(projectRoot, opts.okfRoot)
    : resolveOkfSpecsDir(fuguePath, config);
  const cachePath = resolveOkfCachePath(fuguePath, config);

  if (!opts?.forceRebuild && fs.existsSync(cachePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(cachePath, 'utf-8')) as OkfGraphCache;
      if (
        parsed &&
        parsed.schema_version === 'okf-4pillar/v1' &&
        parsed.read_only_derived_cache === true &&
        parsed.source_hashes &&
        parsed.nodes
      ) {
        const mdFiles = collectMarkdownFiles(specsDir);
        const currentRelFiles = mdFiles.map((f) => toPosix(path.relative(projectRoot, f)));
        const cachedKeys = Object.keys(parsed.source_hashes).sort(compareLex);
        if (
          currentRelFiles.length === cachedKeys.length &&
          currentRelFiles.every((f, idx) => f === cachedKeys[idx])
        ) {
          let allMatch = true;
          for (const absFile of mdFiles) {
            const rel = toPosix(path.relative(projectRoot, absFile));
            const raw = fs.readFileSync(absFile, 'utf-8').replace(/\r\n/g, '\n');
            if (sha256(raw) !== parsed.source_hashes[rel]) {
              allMatch = false;
              break;
            }
          }
          if (allMatch) {
            return parsed;
          }
        }
      }
    } catch {
      // corrupted cache -> rebuild deterministically from specs/
    }
  }

  return indexOkfGraph(fuguePath, { okfRoot: opts?.okfRoot, writeCache: true, config });
}

/**
 * Query N-hop neighborhood of an OKF entity ID with deterministic lexicographical sorting.
 */
export function queryOkfGraph(
  fuguePath: string,
  entityId: string,
  opts?: { depth?: number | 'all'; okfRoot?: string },
): OkfGraphQueryResult {
  const graph = loadOrRebuildOkfGraph(fuguePath, { okfRoot: opts?.okfRoot });
  const targetId = entityId.trim().toUpperCase();
  const entity = graph.nodes[targetId] ?? null;

  if (!entity) {
    return {
      schema_version: 'okf-4pillar/v1',
      entity: null,
      neighbors: { reqs: [], programs: [], screens: [], testcases: [], policies: [] },
      integrity: graph.integrity,
      warnings: [`Entity ${targetId} not found in OKF graph`],
    };
  }

  // Build undirected adjacency map for bidirectional 4-pillar traversal
  const adj = new Map<string, Set<string>>();
  for (const edge of graph.edges) {
    if (!adj.has(edge.from)) adj.set(edge.from, new Set());
    if (!adj.has(edge.to)) adj.set(edge.to, new Set());
    adj.get(edge.from)!.add(edge.to);
    adj.get(edge.to)!.add(edge.from);
  }

  const maxDepth = opts?.depth === 'all' ? Number.MAX_SAFE_INTEGER : Math.max(1, opts?.depth ?? 2);
  const visited = new Set<string>([targetId]);
  const queue: Array<{ id: string; depth: number }> = [{ id: targetId, depth: 0 }];

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (current.depth >= maxDepth) continue;
    const nextIds = [...(adj.get(current.id) ?? [])].sort(compareLex);
    for (const nextId of nextIds) {
      if (!visited.has(nextId)) {
        visited.add(nextId);
        queue.push({ id: nextId, depth: current.depth + 1 });
      }
    }
  }

  visited.delete(targetId);

  const neighborNodes = [...visited]
    .sort(compareLex)
    .map((id) => graph.nodes[id])
    .filter((n): n is OkfGraphNode => Boolean(n));

  return {
    schema_version: 'okf-4pillar/v1',
    entity,
    neighbors: {
      reqs: neighborNodes.filter((n) => n.pillar === 'REQ'),
      programs: neighborNodes.filter((n) => n.pillar === 'PG'),
      screens: neighborNodes.filter((n) => n.pillar === 'SCR'),
      testcases: neighborNodes.filter((n) => n.pillar === 'TC'),
      policies: neighborNodes.filter((n) => n.pillar === 'POL'),
    },
    integrity: graph.integrity,
  };
}
