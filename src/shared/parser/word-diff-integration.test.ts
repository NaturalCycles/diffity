import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseDiff } from './index.js';

const __dirname = import.meta.dirname;

function fixture(name: string): string {
  return readFileSync(resolve(__dirname, './fixtures', name), 'utf8');
}

describe('word diff integration', () => {
  it('attaches word diff to paired delete+add lines', () => {
    const result = parseDiff(fixture('single-file-deletions.diff'));
    const hunk = result.files[0].hunks[0];

    const delLine = hunk.lines.find(l => l.type === 'delete');
    const addLine = hunk.lines.find(l => l.type === 'add');

    expect(delLine?.wordDiff).toBeDefined();
    expect(addLine?.wordDiff).toBeDefined();
  });

  it('does not attach word diff to pure additions', () => {
    const result = parseDiff(fixture('single-file-additions.diff'));
    const hunk = result.files[0].hunks[0];
    const addLines = hunk.lines.filter(l => l.type === 'add');

    for (const line of addLines) {
      expect(line.wordDiff).toBeUndefined();
    }
  });

  it('pairs consecutive delete+add sequences for word diff', () => {
    const result = parseDiff(fixture('single-file-mixed.diff'));
    const hunk = result.files[0].hunks[0];

    const lines = hunk.lines;
    const portDel = lines.find(
      l => l.type === 'delete' && l.content.includes('3000')
    );
    const portAdd = lines.find(
      l => l.type === 'add' && l.content.includes('8080')
    );

    expect(portDel?.wordDiff).toBeDefined();
    expect(portAdd?.wordDiff).toBeDefined();

    const portDelSegments = portDel!.wordDiff!;
    const hasDelete = portDelSegments.some(s => s.type === 'delete');
    expect(hasDelete).toBe(true);
  });
});
