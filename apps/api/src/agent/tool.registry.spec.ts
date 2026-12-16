import { PermissionKey } from '../common/permissions';
import { ToolRegistry } from './tool.registry';
import { Tool } from './tool.interface';

class FakeInput {}

const makeTool = (name: string): Tool<FakeInput> => ({
  name,
  description: `desc for ${name}`,
  parametersSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  inputClass: FakeInput,
  requiredPermission: PermissionKey.DocumentRead,
  execute: jest.fn(),
});

describe('ToolRegistry', () => {
  it('returns a registered tool by name', () => {
    const tool = makeTool('searchKnowledge');
    const registry = new ToolRegistry([tool]);

    expect(registry.get('searchKnowledge')).toBe(tool);
  });

  it('returns undefined for an unknown tool name', () => {
    const registry = new ToolRegistry([makeTool('searchKnowledge')]);

    expect(registry.get('deleteEverything')).toBeUndefined();
  });

  it('rejects duplicate tool names at construction time', () => {
    expect(() => new ToolRegistry([makeTool('searchKnowledge'), makeTool('searchKnowledge')])).toThrow(
      /DUPLICATE_TOOL_NAME/,
    );
  });

  it('lists every registered tool', () => {
    const registry = new ToolRegistry([makeTool('a'), makeTool('b')]);

    expect(registry.list().map((t) => t.name).sort()).toEqual(['a', 'b']);
  });

  it('converts registered tools into LLM tool definitions with name/description/parameters only', () => {
    const registry = new ToolRegistry([makeTool('searchKnowledge')]);

    expect(registry.toLlmToolDefinitions()).toEqual([
      {
        name: 'searchKnowledge',
        description: 'desc for searchKnowledge',
        parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
      },
    ]);
  });
});
