/**
 * Deterministic Zero-LLM Human Readability, Pure ASCII H3 Anchor & UI Heading Parity Linter
 * (REQ-PDET-014, REQ-PDET-015).
 *
 * Rules:
 *  - R1 (MISSING_HUMAN_NARRATIVE / LAYER1_RAW_DUMP):
 *      Entity Layer 1 lacks a plain-language "무슨 기능인가" narrative (2+ sentences)
 *      OR dumps raw JSON/SQL/fenced code directly in Layer 1 outside `<details>`.
 *  - R2 (BARE_ID_LINK):
 *      Bare `[REQ/PG/SCR/TC/POL-XXX-NNN](...)` link in Layer 1 without `: <한글 기능명>` label.
 *  - R3 (FLAT_BRICK_TABLE):
 *      Markdown table exceeding threshold (> 25 data rows) without a preceding chapter flow summary.
 *  - R4 (UNSEPARATED_MACHINE_META):
 *      Source code path / `:L123` / `file.ts#sym` / `:10-20` exposed in Layer 1 outside `<details>`.
 *  - R5 (NON_ASCII_H3_ANCHOR):
 *      Entity H3 heading violates pure ASCII `### <ENTITY-ID>` OR omits `**<Title>**` on next non-empty line.
 *  - R6 (UI_HEADING_MISMATCH):
 *      R6-A: Screen spec (`SCR-*`) bold title (full or `›` leaf) matches actual UI `data-fugue-scr`
 *            / `data-fugue-heading` (or element inner text) 1:1.
 *      R6-B: When `okf.ui_heading_parity: true`, blocks developer jargon in `SCR-*`/`REQ-*` Layer 1
 *            bold titles and enforces `[TopHeader] ...` prefix on `REQ-*` titles.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  loadConfig,
  resolveOkfSpecsDir,
  type FugueConfig,
} from './project.js';
import { collectMarkdownFiles } from './okf-graph.js';
import { minimatch } from '../utils/glob.js';

export type ReadabilityRuleId = 'R1' | 'R2' | 'R3' | 'R4' | 'R5' | 'R6';

export interface ReadabilityViolation {
  file: string;
  line: number;
  rule: ReadabilityRuleId;
  code:
    | 'MISSING_HUMAN_NARRATIVE'
    | 'BARE_ID_LINK'
    | 'FLAT_BRICK_TABLE'
    | 'UNSEPARATED_MACHINE_META'
    | 'NON_ASCII_H3_ANCHOR'
    | 'UI_HEADING_MISMATCH';
  severity: 'FAIL' | 'WARN';
  message: string;
  guide: string;
}

export interface ReadabilityLintResult {
  files_scanned: number;
  violations: ReadabilityViolation[];
  counts: Record<ReadabilityRuleId, number>;
  passed: boolean;
  blocking_count: number;
}

export interface UiHeadingBinding {
  file: string;
  line: number;
  heading: string;
}

const ENTITY_H3_ANY_RE = /^###\s+.*((?:REQ|PG|SCR|TC|POL)-[A-Z0-9-]+).*$/;
const PURE_ASCII_H3_RE = /^###\s+(?:REQ|PG|SCR|TC|POL)-[A-Z0-9-]+\s*$/;
const BARE_LINK_RE = /(?<!\\)\[(REQ|PG|SCR|TC|POL)-[A-Z0-9-]+\]\([^)\n]+\)/g;
const MACHINE_PATH_RE =
  /(?:\b(?:src|app|lib|packages|server|client|components|pages|api)\/[A-Za-z0-9_./-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|java|kt|rs|sql)(?:#[A-Za-z0-9_.$]+|:L?\d+(?:-\d+)?)?|\b[A-Za-z0-9_/-]+\.(?:ts|tsx|js|jsx|py|go|java):L?\d+(?:-\d+)?|\b:L\d+\b)/g;
const RAW_SQL_OR_JSON_LINE_RE =
  /^\s*(?:SELECT\s+.+\s+FROM\s+|INSERT\s+INTO\s+|UPDATE\s+\w+\s+SET\s+|CREATE\s+TABLE\s+|\{"[a-zA-Z0-9_]+"\s*:)/i;

function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}

function countNaturalSentences(text: string): number {
  const cleaned = text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`[^`]+`/g, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .trim();
  if (!cleaned) return 0;
  // Split by Korean/English sentence terminators (., !, ?, 다., 요., 함., 됨.)
  const parts = cleaned
    .split(/(?:[.!?]+(?:\s|$)|\n+)/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 6);
  return parts.length;
}

/**
 * Lint a single Markdown file's content for R1~R5 readability and H3 anchor rules.
 */
export function lintMarkdownReadability(
  relFile: string,
  content: string,
  opts?: { strictR4?: boolean; maxTableRows?: number },
): ReadabilityViolation[] {
  const violations: ReadabilityViolation[] = [];
  const maxTableRows = opts?.maxTableRows ?? 25;
  const lines = content.replace(/\r\n/g, '\n').split('\n');

  let inDetails = false;
  let inFence = false;
  let fenceChar = '';
  let fenceLang = '';

  // Track chapter summary presence for R3
  let currentChapterHasSummary = false;
  let tableDataRows = 0;
  let tableStartLine = -1;

  // Track entity H3 sections for R1 & R5
  interface EntitySectionState {
    id: string;
    startLine: number;
    layer1Lines: string[];
    sawDetails: boolean;
    hasRawDump: boolean;
    rawDumpLine: number;
  }
  let currentEntity: EntitySectionState | null = null;

  function flushEntity(entity: EntitySectionState): void {
    if (entity.hasRawDump) {
      violations.push({
        file: relFile,
        line: entity.rawDumpLine,
        rule: 'R1',
        code: 'MISSING_HUMAN_NARRATIVE',
        severity: 'FAIL',
        message: `${entity.id}: Layer 1 contains raw code/JSON/SQL dump outside <details>`,
        guide: 'Move raw JSON/SQL/code blocks into Layer 2 (<details>) and keep Layer 1 plain narrative.',
      });
    }

    const joined = entity.layer1Lines.join('\n');
    const hasLabel = /무슨 기능인가|summary_human/i.test(joined);
    // Extract narrative text excluding heading, bold title, metadata bullets, links-only lines
    const narrativeCandidate = entity.layer1Lines
      .slice(1)
      .filter((l) => {
        const t = l.trim();
        if (!t) return false;
        if (/^\*\*[^*]+\*\*$/.test(t)) return false;
        if (/^-\s*\*\*(?:연결|상태|우선순위|status|priority)/i.test(t)) return false;
        return true;
      })
      .join('\n');
    const sentenceCount = countNaturalSentences(narrativeCandidate);

    if (!hasLabel || sentenceCount < 2) {
      violations.push({
        file: relFile,
        line: entity.startLine,
        rule: 'R1',
        code: 'MISSING_HUMAN_NARRATIVE',
        severity: 'FAIL',
        message: `${entity.id}: Layer 1 missing plain-language "무슨 기능인가" narrative (need >= 2 sentences; found label=${hasLabel}, sentences=${sentenceCount})`,
        guide: 'Add "- **무슨 기능인가**: <2-3 sentences explaining business context and user scenario>" before <details>.',
      });
    }
  }

  function flushTable(): void {
    if (tableDataRows > maxTableRows && !currentChapterHasSummary) {
      violations.push({
        file: relFile,
        line: tableStartLine,
        rule: 'R3',
        code: 'FLAT_BRICK_TABLE',
        severity: 'FAIL',
        message: `Flat brick table with ${tableDataRows} rows (> ${maxTableRows}) without preceding chapter flow summary`,
        guide: 'Group entries by business journey chapter (## Chapter) with a 3-4 line narrative summary block above the table.',
      });
    }
    tableDataRows = 0;
    tableStartLine = -1;
  }

  // Skip frontmatter
  let startIdx = 0;
  if (lines[0] === '---') {
    for (let i = 1; i < lines.length; i++) {
      if (lines[i] === '---') {
        startIdx = i + 1;
        break;
      }
    }
  }

  for (let i = startIdx; i < lines.length; i++) {
    const line = lines[i];
    const lineNo = i + 1;
    const trimmed = line.trim();

    // Track <details> boundaries
    if (/<details\b/i.test(line)) {
      flushTable();
      inDetails = true;
      if (currentEntity) currentEntity.sawDetails = true;
      continue;
    }
    if (/<\/details>/i.test(line)) {
      inDetails = false;
      continue;
    }

    // Track fenced code blocks
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})\s*([a-zA-Z0-9_-]*)/);
    if (fenceMatch) {
      const ch = fenceMatch[1][0];
      if (!inFence) {
        inFence = true;
        fenceChar = ch;
        fenceLang = (fenceMatch[2] ?? '').toLowerCase();
        // Raw code/JSON/SQL fence directly in Layer 1 of an entity -> R1 violation
        if (
          !inDetails &&
          currentEntity &&
          !currentEntity.sawDetails &&
          ['json', 'sql', 'ts', 'tsx', 'js', 'javascript', 'typescript', 'python', 'py', 'yaml', 'yml', ''].includes(fenceLang)
        ) {
          currentEntity.hasRawDump = true;
          if (currentEntity.rawDumpLine < 0) currentEntity.rawDumpLine = lineNo;
        }
      } else if (ch === fenceChar) {
        inFence = false;
        fenceChar = '';
        fenceLang = '';
      }
      continue;
    }
    if (inFence) continue;

    // Layer 2 (<details>) is exempt from Layer 1 readability rules
    if (inDetails) continue;

    // Detect chapter heading (## ...)
    if (/^##\s+/.test(line)) {
      flushTable();
      if (currentEntity) {
        flushEntity(currentEntity);
        currentEntity = null;
      }
      currentChapterHasSummary = false;
      continue;
    }

    // Detect chapter narrative summary (blockquote or prose paragraph under ## before table)
    if (
      !currentEntity &&
      tableStartLine < 0 &&
      (trimmed.startsWith('>') ||
        (trimmed.length >= 25 && !trimmed.startsWith('#') && !trimmed.startsWith('|') && !trimmed.startsWith('---')))
    ) {
      if (/이 장의 업무 흐름|업무 흐름|업무 여정/.test(trimmed) || trimmed.length >= 40) {
        currentChapterHasSummary = true;
      }
    }

    // Detect Entity H3 heading
    const h3Match = line.match(ENTITY_H3_ANY_RE);
    if (h3Match) {
      flushTable();
      if (currentEntity) {
        flushEntity(currentEntity);
      }
      const entityId = h3Match[1];

      // R5: Pure ASCII H3 + next non-empty line must be `**Title**`
      const isPureAsciiH3 = PURE_ASCII_H3_RE.test(line);
      let nextNonEmptyLine = '';
      for (let j = i + 1; j < Math.min(lines.length, i + 4); j++) {
        if (lines[j].trim().length > 0) {
          nextNonEmptyLine = lines[j].trim();
          break;
        }
      }
      const hasBoldTitleNext = /^\*\*.+\*\*$/.test(nextNonEmptyLine);

      if (!isPureAsciiH3 || !hasBoldTitleNext) {
        const reason = !isPureAsciiH3
          ? `H3 heading "${trimmed}" must be pure ASCII "### ${entityId}" (no brackets/Korean/trailing text)`
          : `H3 heading "### ${entityId}" must be immediately followed by "**<한글 제목>**" on the next line`;
        violations.push({
          file: relFile,
          line: lineNo,
          rule: 'R5',
          code: 'NON_ASCII_H3_ANCHOR',
          severity: 'FAIL',
          message: reason,
          guide: `Format as:\n### ${entityId}\n**<한글 제목>**`,
        });
      }

      currentEntity = {
        id: entityId,
        startLine: lineNo,
        layer1Lines: [line],
        sawDetails: false,
        hasRawDump: false,
        rawDumpLine: -1,
      };
      continue;
    }

    // Non-entity H3 ends current entity
    if (/^###\s+/.test(line)) {
      flushTable();
      if (currentEntity) {
        flushEntity(currentEntity);
        currentEntity = null;
      }
      continue;
    }

    // Track tables for R3
    if (/^\|.*\|$/.test(trimmed)) {
      if (tableStartLine < 0) tableStartLine = lineNo;
      // Ignore separator row `| --- | --- |`
      if (!/^\|[\s:|-]+\|$/.test(trimmed)) {
        tableDataRows++;
      }
    } else if (tableStartLine >= 0) {
      flushTable();
    }

    if (currentEntity && !currentEntity.sawDetails) {
      currentEntity.layer1Lines.push(line);
      if (RAW_SQL_OR_JSON_LINE_RE.test(line)) {
        currentEntity.hasRawDump = true;
        if (currentEntity.rawDumpLine < 0) currentEntity.rawDumpLine = lineNo;
      }
    }

    // R2: Bare ID links in Layer 1
    BARE_LINK_RE.lastIndex = 0;
    let bareMatch: RegExpExecArray | null;
    while ((bareMatch = BARE_LINK_RE.exec(line)) !== null) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'R2',
        code: 'BARE_ID_LINK',
        severity: 'FAIL',
        message: `Bare ID link "${bareMatch[0]}" without human-readable title`,
        guide: 'Use labeled link format: [ID: 한글 기능명](path#anchor)',
      });
    }

    // R4: Unseparated machine metadata (source paths, :L123, file.ts#sym) in Layer 1
    MACHINE_PATH_RE.lastIndex = 0;
    let metaMatch: RegExpExecArray | null;
    while ((metaMatch = MACHINE_PATH_RE.exec(line)) !== null) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'R4',
        code: 'UNSEPARATED_MACHINE_META',
        severity: opts?.strictR4 ? 'FAIL' : 'WARN',
        message: `Machine metadata "${metaMatch[0]}" exposed in Layer 1 outside <details>`,
        guide: 'Move file paths, symbol anchors, and line numbers into Layer 2 (<details>).',
      });
    }
  }

  flushTable();
  if (currentEntity) {
    flushEntity(currentEntity);
  }

  return violations;
}

const UI_SOURCE_EXTENSIONS = new Set(['.tsx', '.jsx', '.html', '.vue', '.svelte']);
const FAST_PRUNE_DIRS = new Set(['.git', 'node_modules', '.fugue', 'dist', 'build', '.venv', 'venv', '__pycache__', '.next']);
const SCR_ATTR_RE =
  /\bdata-fugue-scr\s*=\s*(?:"(SCR-[A-Z0-9-]+)"|'(SCR-[A-Z0-9-]+)'|\{\s*['"`](SCR-[A-Z0-9-]+)['"`]\s*\})/g;
const HEADING_ATTR_RE =
  /\bdata-fugue-heading\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*['"`]([^'"`]*)['"`]\s*\})/;
const DEV_JARGON_RE =
  /(?:\b(?:Zone\s*\d+|YAML|yaml|SQLite|sqlite|DDL|RBAC|WIP|postMessage|iframe|Action\s*SSOT|[A-Za-z0-9_-]+\.(?:yaml|yml|json|sql|ts|tsx)|40[1349]|422|500)\b|\b(?:SBX-[A-Z0-9*]+|TMP-\*|UNK-\*))/;

function matchesGlobWithLeadingWildcard(relPath: string, glob: string): boolean {
  const g = glob.trim();
  if (!g) return false;
  if (minimatch(relPath, g)) return true;
  if (g.startsWith('**/') && minimatch(relPath, g.slice(3))) return true;
  return false;
}

function shouldIncludeUiFile(relPath: string, config: FugueConfig): boolean {
  const ext = path.extname(relPath).toLowerCase();
  if (!UI_SOURCE_EXTENSIONS.has(ext)) return false;

  const excludes = config.scan?.exclude ?? [];
  for (const g of excludes) {
    if (matchesGlobWithLeadingWildcard(relPath, g)) return false;
  }

  const includes = config.scan?.include ?? [];
  if (includes.length === 0) return true;

  if (includes.some((g) => matchesGlobWithLeadingWildcard(relPath, g))) {
    return true;
  }

  // If scan.include consists purely of generic wildcard extension globs (e.g. default config `**/*.ts`, `**/*.tsx`)
  // without directory restrictions, allow .html/.vue/.svelte UI template files as well.
  const allGenericExtGlobs = includes.every((g) => /^\*\*\/\*\.[^/]+$/.test(g.trim()));
  return allGenericExtGlobs;
}

function countLineNumber(content: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < content.length; i++) {
    if (content.charCodeAt(i) === 10) line++;
  }
  return line;
}

function findEnclosingOpeningTagStart(content: string, attrOffset: number): number {
  let braceDepth = 0;
  let quote: string | null = null;
  for (let i = attrOffset - 1; i >= 0; i--) {
    const ch = content[i];
    if (quote) {
      if (ch === quote && content[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '}') {
      braceDepth++;
      continue;
    }
    if (ch === '{') {
      if (braceDepth > 0) braceDepth--;
      continue;
    }
    if (braceDepth === 0 && ch === '<') {
      return i;
    }
  }
  return -1;
}

function findOpeningTagEnd(content: string, tagStart: number): number {
  let braceDepth = 0;
  let quote: string | null = null;
  for (let i = tagStart + 1; i < content.length; i++) {
    const ch = content[i];
    if (quote) {
      if (ch === quote && content[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '{') {
      braceDepth++;
      continue;
    }
    if (ch === '}') {
      if (braceDepth > 0) braceDepth--;
      continue;
    }
    if (braceDepth === 0 && ch === '>') {
      return i;
    }
  }
  return -1;
}

function stripJsxBracesAndTags(rawInner: string): string {
  // Remove balanced `{...}` JSX expressions first
  let out = '';
  let braceDepth = 0;
  let quote: string | null = null;
  for (let i = 0; i < rawInner.length; i++) {
    const ch = rawInner[i];
    if (braceDepth > 0) {
      if (quote) {
        if (ch === quote && rawInner[i - 1] !== '\\') quote = null;
      } else if (ch === '"' || ch === "'" || ch === '`') {
        quote = ch;
      } else if (ch === '{') {
        braceDepth++;
      } else if (ch === '}') {
        braceDepth--;
      }
      continue;
    }
    if (ch === '{') {
      braceDepth = 1;
      continue;
    }
    out += ch;
  }
  // Remove nested HTML/JSX tags and normalize whitespace
  return out.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

function findMatchingClosingTagStart(content: string, afterOpenTag: number, tagName: string): number {
  const escaped = tagName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const tokenRe = new RegExp(`<(\\/?)${escaped}(?=[\\s/>])[^>]*>`, 'gi');
  tokenRe.lastIndex = afterOpenTag;
  let depth = 1;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(content)) !== null) {
    const isClose = m[1] === '/';
    const isSelfClose = !isClose && /\/\s*>$/.test(m[0]);
    if (isSelfClose) continue;
    if (isClose) {
      depth--;
      if (depth === 0) return m.index;
    } else {
      depth++;
    }
  }
  return -1;
}

/**
 * Extract `data-fugue-scr` and resolved UI heading bindings from UI source content.
 */
export function extractUiHeadingBindingsFromContent(
  relFile: string,
  content: string,
): Array<{ scrId: string; binding: UiHeadingBinding }> {
  const results: Array<{ scrId: string; binding: UiHeadingBinding }> = [];
  SCR_ATTR_RE.lastIndex = 0;
  let m: RegExpExecArray | null;

  while ((m = SCR_ATTR_RE.exec(content)) !== null) {
    const scrId = (m[1] ?? m[2] ?? m[3] ?? '').trim().toUpperCase();
    if (!scrId) continue;

    const line = countLineNumber(content, m.index);
    const tagStart = findEnclosingOpeningTagStart(content, m.index);
    if (tagStart < 0) continue;
    const tagEnd = findOpeningTagEnd(content, tagStart);
    if (tagEnd < 0) continue;

    const openTagText = content.slice(tagStart, tagEnd + 1);
    const tagNameMatch = openTagText.match(/^<([A-Za-z][A-Za-z0-9._:-]*)/);
    const tagName = tagNameMatch ? tagNameMatch[1] : '';

    // Priority 1: explicit `data-fugue-heading` attribute on same opening tag
    let heading = '';
    const headingMatch = openTagText.match(HEADING_ATTR_RE);
    if (headingMatch) {
      heading = (headingMatch[1] ?? headingMatch[2] ?? headingMatch[3] ?? '').trim();
    } else if (tagName && !/\/\s*>$/.test(openTagText)) {
      // Priority 2: inner text before matching closing tag, stripping nested tags and `{...}` expressions
      const closeStart = findMatchingClosingTagStart(content, tagEnd + 1, tagName);
      if (closeStart > tagEnd) {
        heading = stripJsxBracesAndTags(content.slice(tagEnd + 1, closeStart));
      }
    }

    results.push({
      scrId,
      binding: {
        file: relFile,
        line,
        heading,
      },
    });
  }

  return results;
}

/**
 * Scan projectRoot for UI source files containing `data-fugue-scr` attributes.
 */
export function scanUiHeadingBindings(
  projectRoot: string,
  config: FugueConfig,
): Map<string, UiHeadingBinding[]> {
  const bindings = new Map<string, UiHeadingBinding[]>();

  function walk(dir: string): void {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (FAST_PRUNE_DIRS.has(entry.name)) continue;
        const relDir = toPosix(path.relative(projectRoot, path.join(dir, entry.name)));
        const excludes = config.scan?.exclude ?? [];
        if (excludes.some((g) => matchesGlobWithLeadingWildcard(`${relDir}/x`, g))) continue;
        walk(path.join(dir, entry.name));
      } else if (entry.isFile()) {
        const absFile = path.join(dir, entry.name);
        const relFile = toPosix(path.relative(projectRoot, absFile));
        if (!shouldIncludeUiFile(relFile, config)) continue;
        let content: string;
        try {
          content = fs.readFileSync(absFile, 'utf-8');
        } catch {
          continue;
        }
        if (!content.includes('data-fugue-scr')) continue;
        for (const { scrId, binding } of extractUiHeadingBindingsFromContent(relFile, content)) {
          if (!bindings.has(scrId)) bindings.set(scrId, []);
          bindings.get(scrId)!.push(binding);
        }
      }
    }
  }

  walk(projectRoot);
  return bindings;
}

interface ParsedR6Entity {
  id: string;
  pillar: 'SCR' | 'REQ';
  file: string;
  line: number;
  specTitle: string;
  exemptFromUiBinding: boolean;
}

function extractR6SpecEntities(relFile: string, content: string): ParsedR6Entity[] {
  const entities: ParsedR6Entity[] = [];
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  let inDetails = false;
  let inFence = false;
  let fenceChar = '';

  let startIdx = 0;
  if (lines[0] === '---') {
    for (let i = 1; i < lines.length; i++) {
      if (lines[i] === '---') {
        startIdx = i + 1;
        break;
      }
    }
  }

  interface PendingSection {
    id: string;
    pillar: 'SCR' | 'REQ';
    line: number;
    specTitle: string;
    sectionStartIdx: number;
  }
  const sections: PendingSection[] = [];

  for (let i = startIdx; i < lines.length; i++) {
    const line = lines[i];
    if (/<details\b/i.test(line)) {
      inDetails = true;
      continue;
    }
    if (/<\/details>/i.test(line)) {
      inDetails = false;
      continue;
    }
    const fm = line.match(/^\s*(`{3,}|~{3,})/);
    if (fm) {
      const ch = fm[1][0];
      if (!inFence) {
        inFence = true;
        fenceChar = ch;
      } else if (ch === fenceChar) {
        inFence = false;
        fenceChar = '';
      }
      continue;
    }
    if (inFence || inDetails) continue;

    const h3 = line.match(/^###\s+((?:SCR|REQ)-[A-Z0-9-]+)\s*$/);
    if (!h3) continue;
    const id = h3[1];
    const pillar = id.startsWith('SCR-') ? 'SCR' : 'REQ';

    let specTitle = '';
    let titleLine = i + 1;
    for (let j = i + 1; j < Math.min(lines.length, i + 5); j++) {
      const t = lines[j].trim();
      if (!t) continue;
      const bold = t.match(/^\*\*(.+?)\*\*$/);
      if (bold) {
        specTitle = bold[1].trim();
        titleLine = j + 1;
      }
      break;
    }
    if (specTitle) {
      sections.push({ id, pillar, line: titleLine, specTitle, sectionStartIdx: i });
    }
  }

  for (let s = 0; s < sections.length; s++) {
    const cur = sections[s];
    const nextStart = s + 1 < sections.length ? sections[s + 1].sectionStartIdx : lines.length;
    const sectionText = lines.slice(cur.sectionStartIdx, nextStart).join('\n');

    let exempt = false;
    const detailsMatches = sectionText.match(/<details\b[^>]*>[\s\S]*?<\/details>/gi) ?? [];
    for (const d of detailsMatches) {
      if (
        /(?:\*\*status\*\*|`status`|\bstatus)\s*:\s*`?(?:PLANNED|V2)`?/i.test(d) ||
        /(?:\*\*ui_binding\*\*|`ui_binding`|\bui_binding)\s*:\s*`?virtual`?/i.test(d)
      ) {
        exempt = true;
        break;
      }
    }

    entities.push({
      id: cur.id,
      pillar: cur.pillar,
      file: relFile,
      line: cur.line,
      specTitle: cur.specTitle,
      exemptFromUiBinding: exempt,
    });
  }

  return entities;
}

function findForbiddenTitleMatch(title: string, extraPatterns?: string[]): string | null {
  const builtin = title.match(DEV_JARGON_RE);
  if (builtin) return builtin[0];

  for (const pat of extraPatterns ?? []) {
    const p = pat.trim();
    if (!p) continue;
    try {
      const re = new RegExp(p, 'i');
      const m = title.match(re);
      if (m) return m[0];
    } catch {
      if (title.toLowerCase().includes(p.toLowerCase())) return p;
    }
  }
  return null;
}

function runR6UiHeadingParityCheck(
  projectRoot: string,
  files: string[],
  config: FugueConfig,
): ReadabilityViolation[] {
  const strictParity = config.okf?.ui_heading_parity === true;
  const codeBindings = scanUiHeadingBindings(projectRoot, config);

  // Zero-regression guard: when ui_heading_parity is not enabled and code has 0 data-fugue-scr attributes, skip R6.
  if (!strictParity && codeBindings.size === 0) {
    return [];
  }

  const allEntities: ParsedR6Entity[] = [];
  for (const absFile of files) {
    const relFile = toPosix(path.relative(projectRoot, absFile));
    const content = fs.readFileSync(absFile, 'utf-8');
    allEntities.push(...extractR6SpecEntities(relFile, content));
  }

  const violations: ReadabilityViolation[] = [];
  const allScrTopHeaders = new Set<string>();

  // R6-A: SCR-* code binding & heading 1:1 parity
  const scrEntities = allEntities.filter((e) => e.pillar === 'SCR');
  for (const scr of scrEntities) {
    const parts = scr.specTitle
      .split('›')
      .map((s) => s.trim())
      .filter(Boolean);
    const topHeader = parts[0] ?? scr.specTitle;
    const leafTitle = parts[parts.length - 1] ?? scr.specTitle;
    if (topHeader) allScrTopHeaders.add(topHeader);

    const bindings = codeBindings.get(scr.id) ?? [];
    if (bindings.length === 0) {
      if (strictParity && !scr.exemptFromUiBinding) {
        violations.push({
          file: scr.file,
          line: scr.line,
          rule: 'R6',
          code: 'UI_HEADING_MISMATCH',
          severity: 'FAIL',
          message: `${scr.id}: UI 소스 코드에 data-fugue-scr="${scr.id}" 바인딩이 없습니다`,
          guide: `Add data-fugue-scr="${scr.id}" (and optional data-fugue-heading="${leafTitle}") to the UI header element, or mark status: PLANNED / V2 / ui_binding: virtual inside <details>.`,
        });
      }
    } else {
      const matched = bindings.some(
        (b) => b.heading === scr.specTitle || b.heading === leafTitle,
      );
      if (!matched) {
        const foundHeadings = bindings.map((b) => b.heading || '(empty)').join(', ');
        violations.push({
          file: scr.file,
          line: scr.line,
          rule: 'R6',
          code: 'UI_HEADING_MISMATCH',
          severity: 'FAIL',
          message: `${scr.id}: 화면정의서 제목 "${scr.specTitle}"(리프 "${leafTitle}")이 실제 UI 헤더 "${foundHeadings}"와 일치하지 않습니다`,
          guide: `Align screen spec bold title "${scr.specTitle}" with UI header (${bindings.map((b) => `${b.file}:${b.line}`).join(', ')}).`,
        });
      }
    }
  }

  // R6-B: Developer jargon block on SCR-* & REQ-* bold titles + REQ-* [TopHeader] prefix check (strictParity only)
  if (strictParity) {
    const validTopHeaders = new Set<string>([
      ...allScrTopHeaders,
      ...(config.okf?.allowed_req_prefixes ?? []).map((p) => p.trim()).filter(Boolean),
    ]);
    const extraForbidden = config.okf?.forbidden_title_patterns ?? [];

    for (const entity of allEntities) {
      const jargonHit = findForbiddenTitleMatch(entity.specTitle, extraForbidden);
      if (jargonHit) {
        violations.push({
          file: entity.file,
          line: entity.line,
          rule: 'R6',
          code: 'UI_HEADING_MISMATCH',
          severity: 'FAIL',
          message: `${entity.id}: Layer 1 볼드 제목 "${entity.specTitle}"에 개발자 은어/금지 패턴("${jargonHit}")이 포함되어 있습니다`,
          guide: 'Replace technical jargon in Layer 1 bold title with plain user-facing UI terminology and move technical terms into Layer 2 (<details>).',
        });
      }
    }

    const reqEntities = allEntities.filter((e) => e.pillar === 'REQ');
    const allowedListText = [...validTopHeaders].sort().join(', ') || '(none)';
    for (const req of reqEntities) {
      const prefixMatch = req.specTitle.match(/^\[([^\]]+)\]\s+.+/);
      const capturedPrefix = prefixMatch ? prefixMatch[1].trim() : null;
      if (!capturedPrefix || !validTopHeaders.has(capturedPrefix)) {
        violations.push({
          file: req.file,
          line: req.line,
          rule: 'R6',
          code: 'UI_HEADING_MISMATCH',
          severity: 'FAIL',
          message: `${req.id}: 요구사항 제목 "${req.specTitle}"이 유효한 최상위 화면명 접두사([TopHeader] ...)와 일치하지 않습니다 (허용 목록: ${allowedListText})`,
          guide: `Prefix REQ bold title with one of [${allowedListText}], e.g. **[<TopHeader>] 기능명**.`,
        });
      }
    }
  }

  return violations;
}

/**
 * Run readability + ASCII H3 anchor + R6 UI heading parity linter across OKF specs/ and MATRIX.md.
 */
export function runReadabilityLint(
  fuguePath: string,
  opts?: { strictR4?: boolean; maxTableRows?: number; config?: FugueConfig; targetFiles?: string[] },
): ReadabilityLintResult {
  const projectRoot = path.dirname(fuguePath);
  const config = opts?.config ?? loadConfig(fuguePath);

  let files: string[];
  if (opts?.targetFiles && opts.targetFiles.length > 0) {
    files = opts.targetFiles
      .map((f) => (path.isAbsolute(f) ? f : path.resolve(projectRoot, f)))
      .filter((f) => fs.existsSync(f));
  } else {
    const specsDir = resolveOkfSpecsDir(fuguePath, config);
    const collected = new Set<string>(collectMarkdownFiles(specsDir));
    const matrixMd = path.join(fuguePath, 'matrix', 'MATRIX.md');
    if (fs.existsSync(matrixMd)) {
      collected.add(matrixMd);
    }
    files = [...collected].sort();
  }

  const violations: ReadabilityViolation[] = [];
  for (const absFile of files) {
    const relFile = toPosix(path.relative(projectRoot, absFile));
    const content = fs.readFileSync(absFile, 'utf-8');
    violations.push(...lintMarkdownReadability(relFile, content, opts));
  }

  // R6 (UI_HEADING_MISMATCH): opt-in when okf.enabled === true or okf.ui_heading_parity === true
  if (config.okf?.enabled === true || config.okf?.ui_heading_parity === true) {
    violations.push(...runR6UiHeadingParityCheck(projectRoot, files, config));
  }

  const counts: Record<ReadabilityRuleId, number> = {
    R1: 0,
    R2: 0,
    R3: 0,
    R4: 0,
    R5: 0,
    R6: 0,
  };
  for (const v of violations) {
    counts[v.rule]++;
  }

  const blockingCount = violations.filter((v) => v.severity === 'FAIL').length;

  return {
    files_scanned: files.length,
    violations,
    counts,
    passed: blockingCount === 0,
    blocking_count: blockingCount,
  };
}
