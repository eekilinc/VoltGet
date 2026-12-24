import { afterEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { isExtractableArchive, resolveUniqueExtractDir } from './archiveExtract.js';

const tmpDirs: string[] = [];
afterEach(() => {
  tmpDirs.splice(0).forEach(d => fs.rmSync(d, { recursive: true, force: true }));
});

describe('archive extraction helpers', () => {
  it('recognizes extractable archive extensions and skips non-first split RAR parts', () => {
    expect(isExtractableArchive('C:\\dl\\bundle.zip')).toBe(true);
    expect(isExtractableArchive('C:\\dl\\data.7z')).toBe(true);
    expect(isExtractableArchive('C:\\dl\\movie.part1.rar')).toBe(true);
    expect(isExtractableArchive('C:\\dl\\movie.part2.rar')).toBe(false);
    expect(isExtractableArchive('C:\\dl\\archive.tar.gz')).toBe(true);
    expect(isExtractableArchive('C:\\dl\\video.mp4')).toBe(false);
  });

  it('creates a unique non-conflicting extraction folder name', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vg-ext-'));
    tmpDirs.push(dir);
    const zipPath = path.join(dir, 'release.zip');
    fs.writeFileSync(zipPath, '');
    const first = resolveUniqueExtractDir(zipPath);
    expect(path.basename(first)).toBe('release');
    fs.mkdirSync(first);
    const second = resolveUniqueExtractDir(zipPath);
    expect(path.basename(second)).toBe('release (2)');
  });
});
