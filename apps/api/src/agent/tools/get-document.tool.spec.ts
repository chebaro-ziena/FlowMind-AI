import { GetDocumentTool } from './get-document.tool';
import { ToolExecutionContext } from '../agent.types';
import { PermissionKey } from '../../common/permissions';

describe('GetDocumentTool', () => {
  let prisma: { document: { findFirst: jest.Mock }; documentChunk: { findMany: jest.Mock } };
  const context: ToolExecutionContext = {
    organizationId: 'org-a',
    userId: 'user-1',
    permissions: [PermissionKey.DocumentRead],
  };

  beforeEach(() => {
    prisma = {
      document: { findFirst: jest.fn() },
      documentChunk: { findMany: jest.fn().mockResolvedValue([]) },
    };
  });

  const build = () => new GetDocumentTool(prisma as never);

  it('declares document:read as its required permission', () => {
    expect(build().requiredPermission).toBe(PermissionKey.DocumentRead);
  });

  it('looks up the document scoped by id AND the trusted organizationId together (tenant isolation)', async () => {
    prisma.document.findFirst.mockResolvedValue(null);

    await build().execute({ documentId: 'doc-1' }, context);

    expect(prisma.document.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'doc-1', organizationId: 'org-a' } }),
    );
  });

  it('returns NOT_FOUND for a document belonging to another organization, without leaking its existence', async () => {
    prisma.document.findFirst.mockResolvedValue(null);

    const result = await build().execute({ documentId: 'doc-owned-by-org-b' }, context);

    expect(result).toEqual({ success: false, error: { code: 'NOT_FOUND', message: expect.any(String) } });
  });

  it('rejects a document that has not finished processing', async () => {
    prisma.document.findFirst.mockResolvedValue({
      id: 'doc-1',
      originalFilename: 'f.pdf',
      mimeType: 'application/pdf',
      status: 'PROCESSING',
      createdAt: new Date(),
    });

    const result = await build().execute({ documentId: 'doc-1' }, context);

    expect(result).toEqual({ success: false, error: { code: 'NOT_READY', message: expect.any(String) } });
  });

  it('returns safe metadata and a bounded content preview, never a storage path', async () => {
    prisma.document.findFirst.mockResolvedValue({
      id: 'doc-1',
      originalFilename: 'handbook.pdf',
      mimeType: 'application/pdf',
      status: 'READY',
      createdAt: new Date('2026-01-01'),
    });
    prisma.documentChunk.findMany.mockResolvedValue([{ content: 'Chunk one.' }, { content: 'Chunk two.' }]);

    const result = await build().execute({ documentId: 'doc-1' }, context);

    expect(result.success).toBe(true);
    if (result.success) {
      const data = result.data as Record<string, unknown>;
      expect(data.filename).toBe('handbook.pdf');
      expect(data.contentPreview).toContain('Chunk one.');
      expect(data.contentPreview).toContain('Chunk two.');
      expect(data).not.toHaveProperty('storageKey');
      expect(JSON.stringify(data)).not.toMatch(/storage[\\/]/);
    }
  });
});
