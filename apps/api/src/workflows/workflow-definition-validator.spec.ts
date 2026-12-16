import { ConfigService } from '@nestjs/config';
import { ToolRegistry } from '../agent/tool.registry';
import { WorkflowDefinitionError, WorkflowDefinitionValidator } from './workflow-definition-validator';

describe('WorkflowDefinitionValidator', () => {
  let validator: WorkflowDefinitionValidator;

  const configService = {
    get: (key: string) => (key === 'WORKFLOW_MAX_STEPS' ? '5' : undefined),
  } as unknown as ConfigService;

  beforeEach(() => {
    const toolRegistry = new ToolRegistry([
      {
        name: 'echo',
        description: 'echo',
        parametersSchema: {},
        inputClass: class {},
        requiredPermission: 'document:read' as never,
        execute: jest.fn(),
      },
    ]);
    validator = new WorkflowDefinitionValidator(toolRegistry, configService);
  });

  it('accepts a valid single-step TOOL definition', () => {
    const graph = validator.validate({
      entry: 'a',
      steps: [{ id: 'a', type: 'TOOL', toolName: 'echo', input: { query: 'hi' } }],
    });
    expect(graph.entry).toBe('a');
    expect(graph.steps).toHaveLength(1);
  });

  it('rejects an unknown tool name', () => {
    expect(() =>
      validator.validate({ entry: 'a', steps: [{ id: 'a', type: 'TOOL', toolName: 'nope', input: {} }] }),
    ).toThrow(WorkflowDefinitionError);
  });

  it('rejects a missing entry step', () => {
    expect(() =>
      validator.validate({ entry: 'missing', steps: [{ id: 'a', type: 'TOOL', toolName: 'echo', input: {} }] }),
    ).toThrow(WorkflowDefinitionError);
  });

  it('rejects a duplicate step id', () => {
    expect(() =>
      validator.validate({
        entry: 'a',
        steps: [
          { id: 'a', type: 'TOOL', toolName: 'echo', input: {} },
          { id: 'a', type: 'TOOL', toolName: 'echo', input: {} },
        ],
      }),
    ).toThrow(WorkflowDefinitionError);
  });

  it('rejects more steps than WORKFLOW_MAX_STEPS', () => {
    const steps = Array.from({ length: 6 }, (_, i) => ({
      id: `s${i}`,
      type: 'TOOL',
      toolName: 'echo',
      input: {},
    }));
    expect(() => validator.validate({ entry: 's0', steps })).toThrow(WorkflowDefinitionError);
  });

  it('detects a direct cycle (A -> B -> A)', () => {
    expect(() =>
      validator.validate({
        entry: 'a',
        steps: [
          { id: 'a', type: 'TOOL', toolName: 'echo', input: {}, next: 'b' },
          { id: 'b', type: 'TOOL', toolName: 'echo', input: {}, next: 'a' },
        ],
      }),
    ).toThrow(WorkflowDefinitionError);
  });

  it('detects a cycle through a CONDITION branch', () => {
    expect(() =>
      validator.validate({
        entry: 'a',
        steps: [
          { id: 'a', type: 'TOOL', toolName: 'echo', input: {}, next: 'c' },
          {
            id: 'c',
            type: 'CONDITION',
            sourceStepId: 'a',
            condition: { field: 'x', operator: 'eq', value: 1 },
            onTrue: 'a',
          },
        ],
      }),
    ).toThrow(WorkflowDefinitionError);
  });

  it('rejects a step referencing a later step\'s output', () => {
    expect(() =>
      validator.validate({
        entry: 'a',
        steps: [
          { id: 'a', type: 'TOOL', toolName: 'echo', input: { x: '{{steps.b.output.value}}' }, next: 'b' },
          { id: 'b', type: 'TOOL', toolName: 'echo', input: {} },
        ],
      }),
    ).toThrow(WorkflowDefinitionError);
  });

  it('accepts a step referencing an earlier step\'s output', () => {
    const graph = validator.validate({
      entry: 'a',
      steps: [
        { id: 'a', type: 'TOOL', toolName: 'echo', input: {}, next: 'b' },
        { id: 'b', type: 'TOOL', toolName: 'echo', input: { x: '{{steps.a.output.value}}' } },
      ],
    });
    expect(graph.steps).toHaveLength(2);
  });

  it('rejects a CONDITION step with an invalid operator', () => {
    expect(() =>
      validator.validate({
        entry: 'a',
        steps: [
          { id: 'a', type: 'TOOL', toolName: 'echo', input: {}, next: 'c' },
          { id: 'c', type: 'CONDITION', sourceStepId: 'a', condition: { field: 'x', operator: 'wat', value: 1 } },
        ],
      }),
    ).toThrow(WorkflowDefinitionError);
  });

  it('rejects an AI step with an empty prompt', () => {
    expect(() => validator.validate({ entry: 'a', steps: [{ id: 'a', type: 'AI', prompt: '' }] })).toThrow(
      WorkflowDefinitionError,
    );
  });

  describe('APPROVAL steps', () => {
    it('accepts a valid APPROVAL step assigned to a role', () => {
      const graph = validator.validate({
        entry: 'a',
        steps: [
          {
            id: 'a',
            type: 'APPROVAL',
            title: 'Needs sign-off',
            assignedRole: 'MANAGER',
            approvedNextStep: 'b',
            rejectedNextStep: 'c',
          },
          { id: 'b', type: 'TOOL', toolName: 'echo', input: {} },
          { id: 'c', type: 'TOOL', toolName: 'echo', input: {} },
        ],
      });
      expect(graph.steps).toHaveLength(3);
    });

    it('rejects an APPROVAL step with both assignedToUserId and assignedRole', () => {
      expect(() =>
        validator.validate({
          entry: 'a',
          steps: [
            {
              id: 'a',
              type: 'APPROVAL',
              title: 'x',
              assignedToUserId: 'u1',
              assignedRole: 'MANAGER',
            },
          ],
        }),
      ).toThrow(WorkflowDefinitionError);
    });

    it('rejects an APPROVAL step with neither assignedToUserId nor assignedRole', () => {
      expect(() =>
        validator.validate({ entry: 'a', steps: [{ id: 'a', type: 'APPROVAL', title: 'x' }] }),
      ).toThrow(WorkflowDefinitionError);
    });

    it('rejects an APPROVAL step whose approvedNextStep references an unknown step', () => {
      expect(() =>
        validator.validate({
          entry: 'a',
          steps: [
            { id: 'a', type: 'APPROVAL', title: 'x', assignedRole: 'MANAGER', approvedNextStep: 'missing' },
          ],
        }),
      ).toThrow(WorkflowDefinitionError);
    });

    it('detects a cycle through an APPROVAL step\'s branches', () => {
      expect(() =>
        validator.validate({
          entry: 'a',
          steps: [
            { id: 'a', type: 'APPROVAL', title: 'x', assignedRole: 'MANAGER', approvedNextStep: 'a' },
          ],
        }),
      ).toThrow(WorkflowDefinitionError);
    });

    it('rejects a non-positive expiresInMs', () => {
      expect(() =>
        validator.validate({
          entry: 'a',
          steps: [{ id: 'a', type: 'APPROVAL', title: 'x', assignedRole: 'MANAGER', expiresInMs: 0 }],
        }),
      ).toThrow(WorkflowDefinitionError);
    });
  });
});
