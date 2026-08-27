import { Module } from '@nestjs/common';
import { EmbeddingsModule } from '../embeddings/embeddings.module';
import { VectorRepository } from './vector.repository';
import { VectorSearchService } from './vector-search.service';

@Module({
  imports: [EmbeddingsModule],
  providers: [VectorRepository, VectorSearchService],
  exports: [VectorRepository, VectorSearchService, EmbeddingsModule],
})
export class VectorModule {}
