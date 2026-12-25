import fs from 'node:fs';
import crypto from 'node:crypto';
import { AppError, type Artifact } from '@kimi-bot/protocol';
import type { RepositoryStore } from '@kimi-bot/storage';

export function recordBrowserDownloadArtifact(
  store: RepositoryStore,
  input: { projectId: string | null | undefined; tabId: string | null; filePath: string; fileName: string; mimeType?: string | null },
): Artifact {
  if (!input.projectId) throw new AppError('DOWNLOAD_PROJECT_UNKNOWN', 'Download tab has no associated project; artifact not registered');
  const project = store.getProject(input.projectId);
  if (!project) throw new AppError('PROJECT_NOT_FOUND', 'Owning project for download no longer exists');
  if (!fs.existsSync(input.filePath)) throw new AppError('DOWNLOAD_FILE_MISSING', 'Completed download file was not found on disk');
  const st = fs.statSync(input.filePath);
  if (!st.isFile()) throw new AppError('DOWNLOAD_NOT_FILE', 'Download target is not a regular file');
  const fd = fs.openSync(input.filePath, 'r');
  try {
    const hash = crypto.createHash('sha256');
    const chunk = Buffer.allocUnsafe(64 * 1024);
    let n = 0;
    while ((n = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0) hash.update(chunk.subarray(0, n));
    return store.insertArtifact({
      projectId: input.projectId,
      conversationId: null,
      taskId: null,
      name: input.fileName.slice(0, 200) || 'download',
      canonicalPath: input.filePath,
      contentType: input.mimeType || 'application/octet-stream',
      sizeBytes: st.size,
      sha256: hash.digest('hex'),
      provenance: input.tabId ? `browser-download:${input.tabId}` : 'browser-download',
    });
  } finally {
    fs.closeSync(fd);
  }
}
