import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ToolRegistry } from '../agent/tool.registry';
import { collectStepReferences } from './template-resolver';
import { StepCondition, StepDefinition, WorkflowDefinitionGraph } from './workflow.types';

const VALID_TYPES = new Set(['TOOL', 'AI', 'CONDITION', 'APPROVAL']);
const VALID_OPERATORS = new Set(['eq', 'neq', 'gt', 'lt', 'gte', 'lte', 'contains']);

export class WorkflowDefinitionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkflowDefinitionError';
  }
}

/**
 * Validates a workflow definition graph before it is ever persisted or run:
 * shape/type checks, tool-name existence, reference validation (a step may
 * only reference an earlier step's output), and cycle detection (DFS with
 * visited + in-progress sets). Rejects with WorkflowDefinitionError, mapped
 * to a 400 by the controller/service — never executes anything.
 */
@Injectable()
export class WorkflowDefinitionValidator {
  private readonly maxSteps: number;

  constructor(
    private readonly toolRegistry: ToolRegistry,
    configService: ConfigService,
  ) {
    this.maxSteps = Number(configService.get('WORKFLOW_MAX_STEPS') ?? 25);
  }

  validate(graph: unknown): WorkflowDefinitionGraph {
    if (!graph || typeof graph !== 'object' || Array.isArray(graph)) {
      throw new WorkflowDefinitionError('Workflow definition must be a JSON object.');
    }
    const { entry, steps } = graph as { entry?: unknown; steps?: unknown };

    if (typeof entry !== 'string' || entry.length === 0) {
      throw new WorkflowDefinitionError('Workflow definition must declare a string "entry" step id.');
    }
    if (!Array.isArray(steps) || steps.length === 0) {
      throw new WorkflowDefinitionError('Workflow definition must declare a non-empty "steps" array.');
    }
    if (steps.length > this.maxSteps) {
      throw new WorkflowDefinitionError(`Workflow definition exceeds the maximum of ${this.maxSteps} steps.`);
    }

    const stepIds = new Set<string>();
    for (const raw of steps) {
      const id = (raw as { id?: unknown })?.id;
      if (typeof id !== 'string' || id.length === 0) {
        throw new WorkflowDefinitionError('Every step must have a non-empty string "id".');
      }
      if (stepIds.has(id)) {
        throw new WorkflowDefinitionError(`Duplicate step id "${id}".`);
      }
      stepIds.add(id);
    }
    if (!stepIds.has(entry)) {
      throw new WorkflowDefinitionError(`Entry step "${entry}" does not exist among the defined steps.`);
    }

    const validated = steps.map((raw) => this.validateStep(raw, stepIds));
    const byId = new Map(validated.map((step) => [step.id, step]));

    this.detectCycles(byId);
    this.validateReferenceOrder(byId);

    return { entry, steps: validated };
  }

  private validateStep(raw: unknown, stepIds: Set<string>): StepDefinition {
    const step = raw as Record<string, unknown>;
    const id = step.id as string;
    const type = step.type;

    if (typeof type !== 'string' || !VALID_TYPES.has(type)) {
      throw new WorkflowDefinitionError(`Step "${id}" has an invalid "type" (must be TOOL, AI, CONDITION, or APPROVAL).`);
    }

    if (type === 'TOOL') {
      const toolName = step.toolName;
      if (typeof toolName !== 'string' || !this.toolRegistry.get(toolName)) {
        throw new WorkflowDefinitionError(`Step "${id}" references unknown tool "${String(toolName)}".`);
      }
      if (step.input !== undefined && (typeof step.input !== 'object' || step.input === null || Array.isArray(step.input))) {
        throw new WorkflowDefinitionError(`Step "${id}" "input" must be a JSON object.`);
      }
      this.validateNext(id, step.next, stepIds);
      return {
        id,
        type: 'TOOL',
        name: typeof step.name === 'string' ? step.name : undefined,
        toolName,
        input: (step.input as Record<string, unknown>) ?? {},
        next: step.next as string | undefined,
      };
    }

    if (type === 'AI') {
      if (typeof step.prompt !== 'string' || step.prompt.length === 0) {
        throw new WorkflowDefinitionError(`Step "${id}" must have a non-empty "prompt".`);
      }
      this.validateNext(id, step.next, stepIds);
      return {
        id,
        type: 'AI',
        name: typeof step.name === 'string' ? step.name : undefined,
        prompt: step.prompt,
        useKnowledgeBase: step.useKnowledgeBase === true,
        next: step.next as string | undefined,
      };
    }

    if (type === 'APPROVAL') {
      if (typeof step.title !== 'string' || step.title.length === 0) {
        throw new WorkflowDefinitionError(`Step "${id}" must have a non-empty "title".`);
      }
      const hasUser = typeof step.assignedToUserId === 'string' && step.assignedToUserId.length > 0;
      const hasRole = typeof step.assignedRole === 'string' && step.assignedRole.length > 0;
      if (hasUser === hasRole) {
        throw new WorkflowDefinitionError(
          `Step "${id}" must set exactly one of "assignedToUserId" or "assignedRole".`,
        );
      }
      if (step.expiresInMs !== undefined && (typeof step.expiresInMs !== 'number' || step.expiresInMs <= 0)) {
        throw new WorkflowDefinitionError(`Step "${id}" "expiresInMs" must be a positive number.`);
      }
      this.validateNext(id, step.approvedNextStep, stepIds, 'approvedNextStep');
      this.validateNext(id, step.rejectedNextStep, stepIds, 'rejectedNextStep');
      return {
        id,
        type: 'APPROVAL',
        name: typeof step.name === 'string' ? step.name : undefined,
        title: step.title,
        description: typeof step.description === 'string' ? step.description : undefined,
        assignedToUserId: hasUser ? (step.assignedToUserId as string) : undefined,
        assignedRole: hasRole ? (step.assignedRole as string) : undefined,
        approvedNextStep: step.approvedNextStep as string | undefined,
        rejectedNextStep: step.rejectedNextStep as string | undefined,
        expiresInMs: step.expiresInMs as number | undefined,
      };
    }

    // CONDITION
    const sourceStepId = step.sourceStepId;
    if (typeof sourceStepId !== 'string' || !stepIds.has(sourceStepId)) {
      throw new WorkflowDefinitionError(`Step "${id}" "sourceStepId" must reference an existing step.`);
    }
    const condition = step.condition as Record<string, unknown> | undefined;
    if (
      !condition ||
      typeof condition.field !== 'string' ||
      condition.field.length === 0 ||
      typeof condition.operator !== 'string' ||
      !VALID_OPERATORS.has(condition.operator) ||
      !('value' in condition)
    ) {
      throw new WorkflowDefinitionError(`Step "${id}" has an invalid "condition".`);
    }
    this.validateNext(id, step.onTrue, stepIds, 'onTrue');
    this.validateNext(id, step.onFalse, stepIds, 'onFalse');

    return {
      id,
      type: 'CONDITION',
      name: typeof step.name === 'string' ? step.name : undefined,
      sourceStepId,
      condition: {
        field: condition.field as string,
        operator: condition.operator as StepCondition['operator'],
        value: condition.value,
      },
      onTrue: step.onTrue as string | undefined,
      onFalse: step.onFalse as string | undefined,
    };
  }

  private validateNext(stepId: string, next: unknown, stepIds: Set<string>, field = 'next'): void {
    if (next === undefined) return;
    if (typeof next !== 'string' || !stepIds.has(next)) {
      throw new WorkflowDefinitionError(`Step "${stepId}" "${field}" references unknown step "${String(next)}".`);
    }
  }

  private outgoing(step: StepDefinition): string[] {
    if (step.type === 'CONDITION') {
      return [step.onTrue, step.onFalse].filter((s): s is string => Boolean(s));
    }
    if (step.type === 'APPROVAL') {
      return [step.approvedNextStep, step.rejectedNextStep].filter((s): s is string => Boolean(s));
    }
    return step.next ? [step.next] : [];
  }

  private detectCycles(byId: Map<string, StepDefinition>): void {
    const visited = new Set<string>();
    const inProgress = new Set<string>();

    const visit = (id: string): void => {
      if (inProgress.has(id)) {
        throw new WorkflowDefinitionError(`Workflow definition contains a cycle involving step "${id}".`);
      }
      if (visited.has(id)) return;
      inProgress.add(id);
      const step = byId.get(id);
      if (step) {
        for (const next of this.outgoing(step)) visit(next);
      }
      inProgress.delete(id);
      visited.add(id);
    };

    for (const id of byId.keys()) visit(id);
  }

  /** A step may only reference an earlier step's output — enforced via topological order (safe post cycle-check). */
  private validateReferenceOrder(byId: Map<string, StepDefinition>): void {
    const order: string[] = [];
    const visited = new Set<string>();
    const visit = (id: string): void => {
      if (visited.has(id)) return;
      visited.add(id);
      const step = byId.get(id);
      if (step) {
        for (const next of this.outgoing(step)) visit(next);
      }
      order.push(id);
    };
    for (const id of byId.keys()) visit(id);
    order.reverse();
    const index = new Map(order.map((id, i) => [id, i]));

    for (const step of byId.values()) {
      const refs =
        step.type === 'CONDITION'
          ? [step.sourceStepId]
          : step.type === 'APPROVAL'
            ? []
            : collectStepReferences(step.type === 'TOOL' ? step.input : step.prompt);
      for (const ref of refs) {
        const refIndex = index.get(ref);
        const stepIndex = index.get(step.id);
        if (refIndex === undefined) {
          throw new WorkflowDefinitionError(`Step "${step.id}" references unknown step "${ref}".`);
        }
        if (stepIndex === undefined || refIndex >= stepIndex) {
          throw new WorkflowDefinitionError(
            `Step "${step.id}" references step "${ref}", which does not run before it.`,
          );
        }
      }
    }
  }
}
