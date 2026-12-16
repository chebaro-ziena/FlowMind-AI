import { ConfigService } from '@nestjs/config';
import { IsString, MinLength } from 'class-validator';
import { PermissionKey } from '../common/permissions';
import { ToolExecutor } from './tool-executor';
import { ToolRegistry } from './tool.registry';
import { Tool } from './tool.interface';
import { ToolExecutionContext } from './agent.types';

class EchoInput {
  @IsString()
  @MinLength(1)
  query!: string;
}

const context: ToolExecutionContext = {
  organizationId: 'org-a',
  userId: 'user-1',
  permissions: [PermissionKey.DocumentRead],
};

describe('ToolExecutor', () => {
  let execute: jest.Mock;
  let echoTool: Tool<EchoInput>;
  let executor: ToolExecutor;

  const configService = {
    get: (key: string) => (key === 'AGENT_TOOL_TIMEOUT_MS' ? '50' : undefined),
  } as unknown as ConfigService;

  beforeEach(() => {
    execute = jest.fn().mockResolvedValue({ success: true, data: { echoed: true } });
    echoTool = {
      name: 'echo',
      description: 'echoes input',
      parametersSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
      inputClass: EchoInput,
      requiredPermission: PermissionKey.DocumentRead,
      execute,
    };
    executor = new ToolExecutor(new ToolRegistry([echoTool]), configService);
  });

  it('executes a known tool with valid arguments for an authorized caller', async () => {
    const result = await executor.execute({ id: 'call-1', name: 'echo', arguments: '{"query":"hi"}' }, context);

    expect(result).toEqual({ success: true, data: { echoed: true } });
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ query: 'hi' }), context);
  });

  it('rejects an unknown tool name without executing anything', async () => {
    const result = await executor.execute({ id: 'call-1', name: 'deleteEverything', arguments: '{}' }, context);

    expect(result).toEqual({
      success: false,
      error: { code: 'UNKNOWN_TOOL', message: expect.any(String) },
    });
    expect(execute).not.toHaveBeenCalled();
  });

  it('rejects a caller who lacks the required permission — tool selection by the LLM never bypasses authorization', async () => {
    const unauthorizedContext: ToolExecutionContext = { ...context, permissions: [] };

    const result = await executor.execute(
      { id: 'call-1', name: 'echo', arguments: '{"query":"hi"}' },
      unauthorizedContext,
    );

    expect(result).toEqual({ success: false, error: { code: 'UNAUTHORIZED', message: expect.any(String) } });
    expect(execute).not.toHaveBeenCalled();
  });

  it('rejects malformed (non-JSON) arguments', async () => {
    const result = await executor.execute({ id: 'call-1', name: 'echo', arguments: 'not json' }, context);

    expect(result.success).toBe(false);
    expect((result as { error: { code: string } }).error.code).toBe('INVALID_ARGUMENTS');
    expect(execute).not.toHaveBeenCalled();
  });

  it('rejects missing required arguments', async () => {
    const result = await executor.execute({ id: 'call-1', name: 'echo', arguments: '{}' }, context);

    expect(result.success).toBe(false);
    expect((result as { error: { code: string } }).error.code).toBe('INVALID_ARGUMENTS');
    expect(execute).not.toHaveBeenCalled();
  });

  it('rejects an invalid argument type', async () => {
    const result = await executor.execute(
      { id: 'call-1', name: 'echo', arguments: '{"query": 12345}' },
      context,
    );

    expect(result.success).toBe(false);
    expect((result as { error: { code: string } }).error.code).toBe('INVALID_ARGUMENTS');
    expect(execute).not.toHaveBeenCalled();
  });

  it('rejects an unknown/extraneous argument — e.g. a model-supplied organizationId is never bound to anything', async () => {
    const result = await executor.execute(
      { id: 'call-1', name: 'echo', arguments: '{"query":"hi","organizationId":"org-b"}' },
      context,
    );

    expect(result.success).toBe(false);
    expect((result as { error: { code: string } }).error.code).toBe('INVALID_ARGUMENTS');
    expect(execute).not.toHaveBeenCalled();
  });

  it('rejects a non-object arguments payload (e.g. an array or a bare string)', async () => {
    const arrayResult = await executor.execute({ id: 'call-1', name: 'echo', arguments: '[1,2,3]' }, context);
    expect(arrayResult.success).toBe(false);

    const stringResult = await executor.execute({ id: 'call-1', name: 'echo', arguments: '"hi"' }, context);
    expect(stringResult.success).toBe(false);
    expect(execute).not.toHaveBeenCalled();
  });

  it('returns a safe structured error (no stack trace) when the tool implementation throws', async () => {
    execute.mockRejectedValue(new Error('boom: secret-connection-string=postgres://...'));

    const result = await executor.execute({ id: 'call-1', name: 'echo', arguments: '{"query":"hi"}' }, context);

    expect(result).toEqual({ success: false, error: { code: 'EXECUTION_FAILED', message: expect.any(String) } });
    expect(JSON.stringify(result)).not.toContain('secret-connection-string');
  });

  it('bounds tool execution time and returns a safe error on timeout', async () => {
    execute.mockImplementation(() => new Promise(() => {})); // never resolves

    const result = await executor.execute({ id: 'call-1', name: 'echo', arguments: '{"query":"hi"}' }, context);

    expect(result).toEqual({ success: false, error: { code: 'EXECUTION_FAILED', message: expect.any(String) } });
  });
});
