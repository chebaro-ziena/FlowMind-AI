import { Injectable } from '@nestjs/common';
import { IsUUID } from 'class-validator';
import { PermissionKey } from '../../common/permissions';
import { PrismaService } from '../../prisma/prisma.service';
import { ToolExecutionContext, ToolResult } from '../agent.types';
import { Tool } from '../tool.interface';

const CONTENT_PREVIEW_CHAR_LIMIT = 3000;

export class GetDocumentInput {
  @IsUUID()
  documentId!: string;
}

/**
 * Lets the agent follow up on a document found via searchKnowledge (e.g. to
 * read more of it). Tenant-scoped: the document is only ever loaded by
 * (id + organizationId) together — organizationId always comes from the
 * trusted ToolExecutionContext, and the input schema has no such field for
 * the model to supply. Never exposes storageKey or any filesystem path.
 */
@Injectable()
export class GetDocumentTool implements Tool<GetDocumentInput> {
  readonly name = 'getDocument';
  readonly description =
    'Get metadata and a content preview for one specific document already known to be relevant ' +
    '(e.g. from a prior searchKnowledge result), by its documentId.';
  readonly inputClass = GetDocumentInput;
  readonly requiredPermission = PermissionKey.DocumentRead;
  readonly parametersSchema = {
    type: 'object',
    properties: {
      documentId: { type: 'string', format: 'uuid', description: 'The document id to look up.' },
    },
    required: ['documentId'],
    additionalProperties: false,
  };

  constructor(private readonly prisma: PrismaService) {}

  async execute(input: GetDocumentInput, context: ToolExecutionContext): Promise<ToolResult> {
    const document = await this.prisma.document.findFirst({
      where: { id: input.documentId, organizationId: context.organizationId },
      select: { id: true, originalFilename: true, mimeType: true, status: true, createdAt: true },
    });
    if (!document) {
      return { success: false, error: { code: 'NOT_FOUND', message: 'Document not found.' } };
    }
    if (document.status !== 'READY') {
      return {
        success: false,
        error: { code: 'NOT_READY', message: 'This document has not finished processing.' },
      };
    }

    const chunks = await this.prisma.documentChunk.findMany({
      where: { documentId: document.id },
      orderBy: { chunkIndex: 'asc' },
      select: { content: true },
    });

    let preview = '';
    for (const chunk of chunks) {
      if (preview.length + chunk.content.length > CONTENT_PREVIEW_CHAR_LIMIT) break;
      preview += (preview ? '\n\n' : '') + chunk.content;
    }

    return {
      success: true,
      data: {
        documentId: document.id,
        filename: document.originalFilename,
        mimeType: document.mimeType,
        createdAt: document.createdAt.toISOString(),
        contentPreview: preview,
      },
    };
  }
}
