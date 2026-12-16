import { Inject, Injectable } from '@nestjs/common';
import { LlmToolDefinition } from '../llm/llm-provider.interface';
import { AGENT_TOOLS } from './agent.constants';
import { Tool } from './tool.interface';

/**
 * Central, trusted list of tools the agent may offer to the LLM. Populated
 * once at module-init time from AgentModule's providers — never built or
 * extended from a request, so tool names are never user- or LLM-controlled.
 */
@Injectable()
export class ToolRegistry {
  private readonly tools = new Map<string, Tool>();

  constructor(@Inject(AGENT_TOOLS) tools: Tool[]) {
    for (const tool of tools) {
      if (this.tools.has(tool.name)) {
        throw new Error(`DUPLICATE_TOOL_NAME: ${tool.name}`);
      }
      this.tools.set(tool.name, tool);
    }
  }

  get(name: string): Tool | undefined {
    return this.tools.get(name);
  }

  list(): Tool[] {
    return [...this.tools.values()];
  }

  toLlmToolDefinitions(): LlmToolDefinition[] {
    return this.list().map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.parametersSchema,
    }));
  }
}
