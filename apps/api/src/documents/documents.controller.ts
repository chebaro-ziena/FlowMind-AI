import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Response } from 'express';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { SafeUser } from '../auth/auth.types';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RequirePermissions } from '../common/decorators/require-permissions.decorator';
import { OrganizationMembershipGuard } from '../common/guards/organization-membership.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { PermissionKey } from '../common/permissions';
import { VectorSearchService } from '../vector/vector-search.service';
import { SearchDocumentsDto } from './dto/search-documents.dto';
import { DocumentsService } from './documents.service';

// Absolute ceiling enforced by multer before the request body is even
// buffered; the configurable MAX_FILE_SIZE_MB limit is enforced afterwards
// in DocumentsService, since env vars aren't guaranteed loaded at decorator
// evaluation time.
const MULTER_HARD_CAP_BYTES = 50 * 1024 * 1024;

@Controller('organizations/:organizationId/documents')
@UseGuards(JwtAuthGuard)
export class DocumentsController {
  constructor(
    private readonly documentsService: DocumentsService,
    private readonly vectorSearchService: VectorSearchService,
  ) {}

  @Post()
  @UseGuards(OrganizationMembershipGuard, PermissionsGuard)
  @RequirePermissions(PermissionKey.DocumentCreate)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MULTER_HARD_CAP_BYTES } }))
  upload(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @CurrentUser() user: SafeUser,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return this.documentsService.uploadDocument(organizationId, user.id, file);
  }

  @Get()
  @UseGuards(OrganizationMembershipGuard, PermissionsGuard)
  @RequirePermissions(PermissionKey.DocumentRead)
  list(@Param('organizationId', ParseUUIDPipe) organizationId: string) {
    return this.documentsService.listDocuments(organizationId);
  }

  @Post('search')
  @UseGuards(OrganizationMembershipGuard, PermissionsGuard)
  @RequirePermissions(PermissionKey.DocumentRead)
  search(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Body() dto: SearchDocumentsDto,
  ) {
    return this.vectorSearchService.search({
      organizationId,
      query: dto.query,
      topK: dto.topK,
    });
  }

  @Get(':documentId')
  @UseGuards(OrganizationMembershipGuard, PermissionsGuard)
  @RequirePermissions(PermissionKey.DocumentRead)
  getOne(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('documentId', ParseUUIDPipe) documentId: string,
  ) {
    return this.documentsService.getDocument(organizationId, documentId);
  }

  @Get(':documentId/download')
  @UseGuards(OrganizationMembershipGuard, PermissionsGuard)
  @RequirePermissions(PermissionKey.DocumentRead)
  async download(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('documentId', ParseUUIDPipe) documentId: string,
    @Res() res: Response,
  ) {
    const { document, buffer } = await this.documentsService.downloadDocument(
      organizationId,
      documentId,
    );
    res.set({
      'Content-Type': document.mimeType,
      'Content-Disposition': `attachment; filename="${encodeURIComponent(document.originalFilename)}"`,
      'Content-Length': buffer.length,
    });
    res.send(buffer);
  }

  @Delete(':documentId')
  @HttpCode(204)
  @UseGuards(OrganizationMembershipGuard, PermissionsGuard)
  @RequirePermissions(PermissionKey.DocumentDelete)
  async remove(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('documentId', ParseUUIDPipe) documentId: string,
  ) {
    await this.documentsService.deleteDocument(organizationId, documentId);
  }
}
