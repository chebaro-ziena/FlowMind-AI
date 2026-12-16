import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { LlmToolCall } from '../llm/llm-provider.interface';
import { ToolExecutionContext, ToolResult } from './agent.types';
import { ToolRegistry } from './tool.registry';

/**
 * Runs the full trust boundary before a model-generated tool call can touch
 * anything: tool exists -> arguments parse as JSON -> arguments pass schema
 * validation -> caller holds the required permission -> execute with a
 * bounded timeout. Any failure returns a structured ToolResult; nothing here
 * ever throws a raw exception back to the agent loop, and tool results never
 * carry stack traces.
 */
@Injectable()
export class ToolExecutor {
  private readonly logger = new Logger(ToolExecutor.name);
  private readonly timeoutMs: number;

  constructor(
    private readonly toolRegistry: ToolRegistry,
    configService: ConfigService,
  ) {
    this.timeoutMs = Number(configService.get('AGENT_TOOL_TIMEOUT_MS') ?? 10000);
  }

  async execute(call: LlmToolCall, context: ToolExecutionContext): Promise<ToolResult> {
    const tool = this.toolRegistry.get(call.name);
    if (!tool) {
      return { success: false, error: { code: 'UNKNOWN_TOOL', message: `Unknown tool: ${call.name}` } };
    }

    if (!context.permissions.includes(tool.requiredPermission)) {
      return {
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'You are not authorized to use this tool.' },
      };
    }

    let rawArgs: unknown;
    try {
      rawArgs = call.arguments.trim() === '' ? {} : JSON.parse(call.arguments);
    } catch {
      return {
        success: false,
        error: { code: 'INVALID_ARGUMENTS', message: 'Tool arguments were not valid JSON.' },
      };
    }
    if (typeof rawArgs !== 'object' || rawArgs === null || Array.isArray(rawArgs)) {
      return {
        success: false,
        error: { code: 'INVALID_ARGUMENTS', message: 'Tool arguments must be a JSON object.' },
      };
    }

    // A tool's input DTO never declares an organizationId field, so even a
    // malicious/confused model supplying one has nothing to bind to here —
    // tenant scoping always comes from `context`, set server-side.
    const input = plainToInstance(tool.inputClass, rawArgs, {
      excludeExtraneousValues: false,
    });
    const validationErrors = await validate(input as object, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    if (validationErrors.length > 0) {
      return {
        success: false,
        error: { code: 'INVALID_ARGUMENTS', message: 'Tool arguments failed validation.' },
      };
    }

    try {
      return await this.withTimeout(tool.execute(input, context), this.timeoutMs);
    } catch (error) {
      this.logger.warn(`Tool "${tool.name}" execution failed: ${(error as Error).message}`);
      return {
        success: false,
        error: { code: 'EXECUTION_FAILED', message: 'Tool execution failed.' },
      };
    }
  }

  private withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('TOOL_TIMEOUT')), ms);
      promise.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (error) => {
          clearTimeout(timer);
          reject(error);
        },
      );
    });
  }
}
