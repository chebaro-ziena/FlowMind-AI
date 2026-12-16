import { Inject, Injectable } from '@nestjs/common';
import {
  LLM_PROVIDER,
  LlmCompletionRequest,
  LlmCompletionResult,
  LlmProvider,
} from './llm-provider.interface';

/** App-facing LLM API. Thin by design — validation/budgeting happens upstream in AgentOrchestrator. */
@Injectable()
export class LlmService {
  constructor(@Inject(LLM_PROVIDER) private readonly provider: LlmProvider) {}

  get model(): string {
    return this.provider.model;
  }

  generateCompletion(request: LlmCompletionRequest): Promise<LlmCompletionResult> {
    return this.provider.generateCompletion(request);
  }
}
