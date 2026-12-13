/**
 * YAML read/write utilities with atomic temp-file replacement.
 */

import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';

export function loadYaml<T = Record<string, unknown>>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null;
  const content = fs.readFileSync(filePath, 'utf-8');
  return (yaml.load(content) as T) ?? null;
}

/**
 * Atomically write text content to filePath using a same-directory temp file + fs.renameSync.
 */
export function writeFileAtomic(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const rand = Math.random().toString(36).slice(2, 7);
  const tmpName = `.${path.basename(filePath)}.tmp-${process.pid}-${Date.now()}-${rand}`;
  const tmpPath = path.join(dir, tmpName);

  try {
    fs.writeFileSync(tmpPath, content, 'utf-8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

/**
 * Atomically serialize and save data as YAML.
 */
export function saveYaml(filePath: string, data: unknown): void {
  const content = yaml.dump(data, {
    flowLevel: -1,
    lineWidth: 120,
    noRefs: true,
    sortKeys: false,
  });
  writeFileAtomic(filePath, content);
}
