import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LLM_PROVIDER } from './llm-provider.interface';
import { LlmService } from './llm.service';
import { OpenAiLlmProvider } from './openai-llm.provider';

@Module({
  providers: [
    {
      provide: LLM_PROVIDER,
      useFactory: (configService: ConfigService) => {
        const provider = configService.get<string>('LLM_PROVIDER') ?? 'openai';
        switch (provider) {
          case 'openai':
            return new OpenAiLlmProvider(configService);
          default:
            throw new Error(`UNSUPPORTED_LLM_PROVIDER: ${provider}`);
        }
      },
      inject: [ConfigService],
    },
    LlmService,
  ],
  exports: [LlmService],
})
export class LlmModule {}
