import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EMBEDDING_PROVIDER } from './embedding-provider.interface';
import { EmbeddingService } from './embedding.service';
import { OpenAiEmbeddingProvider } from './openai-embedding.provider';

@Module({
  providers: [
    {
      provide: EMBEDDING_PROVIDER,
      useFactory: (configService: ConfigService) => {
        const provider = configService.get<string>('EMBEDDING_PROVIDER') ?? 'openai';
        switch (provider) {
          case 'openai':
            return new OpenAiEmbeddingProvider(configService);
          default:
            throw new Error(`UNSUPPORTED_EMBEDDING_PROVIDER: ${provider}`);
        }
      },
      inject: [ConfigService],
    },
    EmbeddingService,
  ],
  exports: [EmbeddingService],
})
export class EmbeddingsModule {}
