import { PermissionKey } from '../common/permissions';
import { ToolExecutionContext, ToolResult } from './agent.types';

/**
 * Standard tool interface. Tools are registered server-side only
 * (ToolRegistry, populated from AgentModule's providers) — there is no
 * mechanism for a tool name or implementation to come from user input or
 * the LLM itself.
 */
export interface Tool<TInput = object> {
  readonly name: string;
  readonly description: string;
  /** JSON Schema shown to the model — describes the shape the model must produce. */
  readonly parametersSchema: Record<string, unknown>;
  /** class-validator DTO used to validate the model's actual (untrusted) arguments before execution. */
  readonly inputClass: new () => TInput;
  /** Permission the caller must already hold; checked before execution, independent of tool selection by the LLM. */
  readonly requiredPermission: PermissionKey;

  execute(input: TInput, context: ToolExecutionContext): Promise<ToolResult>;
}
