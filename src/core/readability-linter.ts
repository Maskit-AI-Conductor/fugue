/**
 * Deterministic Zero-LLM Human Readability & Pure ASCII H3 Anchor Linter (REQ-PDET-014).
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
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  loadConfig,
  resolveOkfSpecsDir,
  type FugueConfig,
} from './project.js';
import { collectMarkdownFiles } from './okf-graph.js';

export type ReadabilityRuleId = 'R1' | 'R2' | 'R3' | 'R4' | 'R5';

export interface ReadabilityViolation {
  file: string;
  line: number;
  rule: ReadabilityRuleId;
  code:
    | 'MISSING_HUMAN_NARRATIVE'
    | 'BARE_ID_LINK'
    | 'FLAT_BRICK_TABLE'
    | 'UNSEPARATED_MACHINE_META'
    | 'NON_ASCII_H3_ANCHOR';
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

/**
 * Run readability + ASCII H3 anchor linter across OKF specs/ and MATRIX.md.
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

  const counts: Record<ReadabilityRuleId, number> = {
    R1: 0,
    R2: 0,
    R3: 0,
    R4: 0,
    R5: 0,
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
