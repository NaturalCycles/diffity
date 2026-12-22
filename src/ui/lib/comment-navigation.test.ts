import { describe, expect, it } from 'vitest';
import { GENERAL_THREAD_FILE_PATH } from '../components/comments/types.js';
import type { CommentThread } from '../components/comments/types.js';
import { makeComment, makeThread as wireThread } from '../test/wire.js';
import {
  buildFirstOpenThreadByFile,
  buildThreadCountsByFile,
} from './comment-navigation.js';

function makeThread(overrides: Partial<CommentThread> = {}): CommentThread {
  return wireThread({
    id: 'thread-1',
    filePath: 'src/example.ts',
    comments: [
      makeComment({
        id: 'comment-1',
        author: { name: 'You', type: 'user' },
        body: 'Please tighten this up a bit.',
        createdAt: '2026-03-17T12:00:00Z',
      }),
    ],
    ...overrides,
  });
}

describe('buildFirstOpenThreadByFile', () => {
  it('picks the first unresolved thread in diff order and then by line', () => {
    const firstThreads = buildFirstOpenThreadByFile(
      [
        makeThread({ id: 'resolved', filePath: 'src/ignored.ts', status: 'resolved' }),
        makeThread({ id: 'general', filePath: GENERAL_THREAD_FILE_PATH }),
        makeThread({ id: 'b-20', filePath: 'src/b.ts', startLine: 20 }),
        makeThread({ id: 'a-12', filePath: 'src/a.ts', startLine: 12, side: 'old' }),
        makeThread({ id: 'a-5', filePath: 'src/a.ts', startLine: 5 }),
      ],
      ['src/b.ts', 'src/a.ts'],
    );

    expect(Array.from(firstThreads.entries())).toEqual([
      ['src/b.ts', 'b-20'],
      ['src/a.ts', 'a-5'],
    ]);
  });
});

describe('buildThreadCountsByFile', () => {
  it('counts unresolved file threads only', () => {
    const counts = buildThreadCountsByFile([
      makeThread({ id: 'one', filePath: 'src/a.ts' }),
      makeThread({ id: 'two', filePath: 'src/a.ts' }),
      makeThread({ id: 'resolved', filePath: 'src/b.ts', status: 'resolved' }),
      makeThread({ id: 'general', filePath: GENERAL_THREAD_FILE_PATH }),
    ]);

    expect(Array.from(counts.entries())).toEqual([['src/a.ts', 2]]);
  });
});
