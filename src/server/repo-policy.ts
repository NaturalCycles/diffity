import type { GitHubApi, RepoInfo } from './github.js';
import type { MirrorGate } from './git.js';
import { ServiceError } from './service.js';

export interface RepoPolicyOptions {
  /** Lowercase owners; empty allows every owner. */
  allowedOwners: string[];
  maxRepoMb: number;
}

/**
 * Which GitHub repositories this server copies. Every mirror lives on the instance's own disk, so the
 * operator bounds them by owner and by GitHub's size of the repository.
 */
export class RepoPolicy implements MirrorGate {
  constructor(private readonly github: Pick<GitHubApi, 'getRepo'>, private readonly opt: RepoPolicyOptions) {}

  /** Asks GitHub, with the user's token, how large the repository is before a mirror of it is made. */
  async beforeClone(owner: string, repo: string, token: string | null): Promise<void> {
    this.assertOwner(owner, repo);
    const info = await this.github.getRepo(token, owner, repo);
    // Without GitHub's description the size and the canonical owner are unknown, and the clone could still work.
    if (!info) {
      throw new ServiceError(
        `GitHub did not describe ${owner}/${repo} to your token, so its size cannot be checked and it is not copied here`,
        403,
      );
    }
    this.assertRepo(info);
  }

  /** The repository as GitHub described it: its canonical owner, which differs from the asked one after a transfer, and its size. */
  assertRepo(info: RepoInfo): void {
    this.assertOwner(info.owner, info.name);
    const limitKb = this.opt.maxRepoMb * 1024;
    if (info.sizeKb > limitKb) {
      throw new ServiceError(
        `${info.owner}/${info.name} is ${Math.ceil(info.sizeKb / 1024)} MB on GitHub, over this server's limit of `
          + `${this.opt.maxRepoMb} MB for a repository (DIFFITY_MAX_REPO_MB), so it is not copied here`,
        403,
      );
    }
  }

  assertOwner(owner: string, repo: string): void {
    const allowed = this.opt.allowedOwners;
    if (allowed.length > 0 && !allowed.includes(owner.toLowerCase())) {
      throw new ServiceError(
        `${owner}/${repo} cannot be reviewed on this server: it only copies repositories owned by `
          + `${allowed.join(', ')} (DIFFITY_ALLOWED_OWNERS)`,
        403,
      );
    }
  }
}
