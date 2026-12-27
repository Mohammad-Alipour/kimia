export function validateReleaseTag(tag: string, pkgVersion: string): { tag: string; version: string; prerelease: boolean };
export function extractChangelogSection(markdown: string, version: string): string;
export function evaluateReleaseCommitPolicy(opts: {
  tag: string;
  pkgVersion: string;
  buildSha: string;
  headSha: string;
  tagCommitSha: string | null;
  remoteTagCommitSha: string | null;
  tagExistsOnRemote: boolean;
  isPushTagEvent: boolean;
  allowUnmergedDraft: boolean;
  publishPublic: boolean;
  tagIsOnMain: boolean;
}): { tag: string; version: string; commitSha: string; prerelease: boolean; tagExists: boolean; draftWithoutTag: boolean };
export function verifyReleaseTagInDir(root: string, options?: Record<string, unknown>): { tag: string; version: string; commitSha: string; prerelease: boolean; tagExists: boolean; draftWithoutTag: boolean };
