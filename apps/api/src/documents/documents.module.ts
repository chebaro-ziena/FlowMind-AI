import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { OrganizationMembershipGuard } from '../common/guards/organization-membership.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { ProcessingQueueModule } from '../processing/processing-queue.module';
import { StorageModule } from '../storage/storage.module';
import { VectorModule } from '../vector/vector.module';
import { DocumentsController } from './documents.controller';
import { DocumentsService } from './documents.service';

@Module({
  imports: [AuthModule, StorageModule, ProcessingQueueModule, VectorModule],
  controllers: [DocumentsController],
  providers: [DocumentsService, OrganizationMembershipGuard, PermissionsGuard],
})
export class DocumentsModule {}
