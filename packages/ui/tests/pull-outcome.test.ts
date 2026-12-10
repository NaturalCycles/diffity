import { describe, it, expect } from 'vitest';
import { autoPullNote, pullOutcome } from '../src/lib/pull-outcome';

describe('pullOutcome', () => {
  it('reports what came back', () => {
    expect(pullOutcome({ pulled: 2, skipped: 0, resolved: 0 }).message).toBe('Pulled 2 comments');
    expect(pullOutcome({ pulled: 1, skipped: 0, resolved: 0 }).message).toBe('Pulled 1 comment');
  });

  // The reason this is not folded into the pulled count: nothing arrived, but something changed.
  it('reports resolutions on their own, and asks for a refresh', () => {
    const outcome = pullOutcome({ pulled: 0, skipped: 4, resolved: 1 });

    expect(outcome.message).toBe('1 finding resolved on the pull request');
    expect(outcome.refresh).toBe(true);
    expect(outcome.kind).toBe('success');
  });

  it('reports both together', () => {
    expect(pullOutcome({ pulled: 2, skipped: 1, resolved: 3 }).message)
      .toBe('Pulled 2 comments, 3 findings resolved on the pull request');
  });

  it('does not ask for a refresh when nothing changed', () => {
    const outcome = pullOutcome({ pulled: 0, skipped: 5, resolved: 0 });

    expect(outcome.refresh).toBe(false);
    expect(outcome.kind).toBe('info');
    expect(outcome.message).toBe('Nothing new — every comment is already here');
  });

  it('has something to say when the pull request had nothing at all', () => {
    expect(pullOutcome({ pulled: 0, skipped: 0, resolved: 0 }).message).toBe('Nothing to pull');
  });
});

describe('when the forge could not be asked about resolution', () => {
  it('says so rather than implying nothing was resolved', () => {
    const outcome = pullOutcome({ pulled: 0, skipped: 3, resolved: 0, resolutionUnavailable: true });

    expect(outcome.message).toBe('could not read which are resolved');
    expect(outcome.kind).toBe('info');
    expect(outcome.refresh).toBe(false);
  });

  it('still reports what did arrive', () => {
    expect(pullOutcome({ pulled: 2, skipped: 0, resolved: 0, resolutionUnavailable: true }).message)
      .toBe('Pulled 2 comments, could not read which are resolved');
  });
});

describe('when a comment cannot be placed in this session', () => {
  it('says how many, and does not read as a plain success', () => {
    const outcome = pullOutcome({ pulled: 0, skipped: 0, resolved: 0, unmapped: 2 });

    expect(outcome.message).toBe("2 comments on lines this session's code does not have");
    expect(outcome.kind).toBe('info');
    expect(outcome.refresh).toBe(false);
  });

  it('says it beside what did arrive', () => {
    expect(pullOutcome({ pulled: 1, skipped: 0, resolved: 0, unmapped: 1 }).message)
      .toBe("Pulled 1 comment, 1 comment on lines this session's code does not have");
  });
});

describe('autoPullNote', () => {
  it.each([
    [{ pulled: 2, resolved: 0 }, '2 GitHub threads brought in'],
    [{ pulled: 1, resolved: 0 }, '1 GitHub thread brought in'],
    [{ pulled: 0, resolved: 1 }, '1 resolved on GitHub'],
    [{ pulled: 3, resolved: 2 }, '3 GitHub threads brought in, 2 resolved on GitHub'],
    [{ pulled: 0, resolved: 0 }, null],
  ])('says %j as %j', (counts, note) => {
    expect(autoPullNote(counts)).toBe(note);
  });
});
