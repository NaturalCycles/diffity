import { describe, it, expect } from 'vitest';
import { pageTitle, type PageTitleInput } from '../src/lib/page-title';

const pullRequest: PageTitleInput = {
  reviewState: 'none',
  agentWorking: false,
  openFindings: 0,
  prTitle: 'fix: a session follows the head',
  description: 'PR #126',
  github: { owner: 'NaturalCycles', repo: 'diffity' },
  prNumber: 126,
  repoName: 'diffity',
};

const local: PageTitleInput = {
  ...pullRequest,
  prTitle: null,
  description: 'Unstaged changes',
  github: null,
  prNumber: null,
  repoName: 'repo',
};

const where = 'NaturalCycles/diffity#126';

describe('the review page title', () => {
  it.each<[string, PageTitleInput | null, string]>([
    ['nothing loaded', null, 'diffity'],
    ['no review asked for', pullRequest, `fix: a session follows the head · ${where}`],
    ['queued', { ...pullRequest, reviewState: 'queued' }, `◌ fix: a session follows the head · ${where}`],
    ['claimed', { ...pullRequest, reviewState: 'claimed' }, `◌ fix: a session follows the head · ${where}`],
    ['reviewing', { ...pullRequest, reviewState: 'reviewing', openFindings: 2 }, `◌ fix: a session follows the head · ${where}`],
    ['stale', { ...pullRequest, reviewState: 'stale' }, `◌ fix: a session follows the head · ${where}`],
    ['agent answering a request', { ...pullRequest, agentWorking: true }, `◌ fix: a session follows the head · ${where}`],
    ['done with open findings', { ...pullRequest, reviewState: 'done', openFindings: 2 }, `● fix: a session follows the head · ${where}`],
    ['done with nothing open', { ...pullRequest, reviewState: 'done' }, `✓ fix: a session follows the head · ${where}`],
    ['done, agent answering', { ...pullRequest, reviewState: 'done', openFindings: 1, agentWorking: true }, `◌ fix: a session follows the head · ${where}`],
    ['review state not known', { ...pullRequest, reviewState: undefined }, `fix: a session follows the head · ${where}`],
    ['pull request details not loaded', { ...pullRequest, prTitle: null, prNumber: null }, 'PR #126 · NaturalCycles/diffity'],
    ['pull request without any title', { ...pullRequest, prTitle: null, description: '' }, `${where}`],
    ['pull request without any title, done', { ...pullRequest, prTitle: null, description: '', reviewState: 'done' }, `✓ ${where}`],
    ['no pull request', local, 'Unstaged changes · repo'],
    ['no pull request, reviewing', { ...local, reviewState: 'reviewing' }, '◌ Unstaged changes · repo'],
    ['no pull request, done with findings', { ...local, reviewState: 'done', openFindings: 1 }, '● Unstaged changes · repo'],
    ['no pull request, no title', { ...local, description: '' }, 'repo'],
    ['no pull request, no repository name', { ...local, repoName: '' }, 'Unstaged changes'],
    ['nothing to name', { ...local, description: '', repoName: '' }, 'diffity'],
    ['nothing to name, done', { ...local, description: '', repoName: '', reviewState: 'done' }, '✓ diffity'],
  ])('%s', (_name, input, expected) => {
    expect(pageTitle(input)).toBe(expected);
  });
});
