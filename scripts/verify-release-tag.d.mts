export function validateReleaseTag(tag: string, pkgVersion: string): { tag: string; version: string; prerelease: boolean };
export function extractChangelogSection(markdown: string, version: string): string;
