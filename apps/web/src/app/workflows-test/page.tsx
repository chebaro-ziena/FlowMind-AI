'use client';

import { useState } from 'react';
import {
  Workflow,
  WorkflowExecution,
  createOrganization,
  createWorkflow,
  executeWorkflow,
  listWorkflowExecutions,
  listWorkflows,
  login,
  setWorkflowActive,
} from '@/lib/api';
import { NotificationBell } from '@/components/NotificationBell';
import { useRealtime } from '@/lib/use-realtime';

const SAMPLE_DEFINITION = {
  entry: 'lookup',
  steps: [
    { id: 'lookup', type: 'TOOL', toolName: 'getDocument', input: { documentId: '<document-id>' }, next: 'summarize' },
    { id: 'summarize', type: 'AI', prompt: 'Summarize {{steps.lookup.output.filename}}' },
  ],
};

// APPROVAL steps (Phase 11) pause the execution (status becomes
// WAITING_APPROVAL, visible below) until someone resolves the created
// ApprovalRequest via the /approvals-test page. assignedToUserId/assignedRole:
// pick exactly one. See docs/approvals.md.
const SAMPLE_DEFINITION_WITH_APPROVAL = {
  entry: 'lookup',
  steps: [
    { id: 'lookup', type: 'TOOL', toolName: 'getDocument', input: { documentId: '<document-id>' }, next: 'gate' },
    {
      id: 'gate',
      type: 'APPROVAL',
      title: 'Approve before publishing',
      assignedRole: 'MANAGER',
      approvedNextStep: 'onApproved',
      rejectedNextStep: 'onRejected',
      expiresInMs: 86400000,
    },
    { id: 'onApproved', type: 'AI', prompt: 'Publish {{steps.lookup.output.filename}}' },
    { id: 'onRejected', type: 'AI', prompt: 'Log rejection of {{steps.lookup.output.filename}}' },
  ],
};

export default function WorkflowsTestPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [accessToken, setAccessToken] = useState<string | null>(null);

  const [orgName, setOrgName] = useState('');
  const [organizationId, setOrganizationId] = useState('');

  const [workflowName, setWorkflowName] = useState('');
  const [definitionText, setDefinitionText] = useState(JSON.stringify(SAMPLE_DEFINITION, null, 2));
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [selectedWorkflowId, setSelectedWorkflowId] = useState<string | null>(null);
  const [executions, setExecutions] = useState<WorkflowExecution[]>([]);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const requireAuth = (): string => {
    if (!accessToken) throw new Error('Log in first');
    return accessToken;
  };

  const runSafely = async (action: () => Promise<void>) => {
    setError(null);
    setLoading(true);
    try {
      await action();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const handleLogin = () =>
    runSafely(async () => {
      const res = await login(email, password);
      setAccessToken(res.accessToken);
    });

  const handleCreateOrg = () =>
    runSafely(async () => {
      const token = requireAuth();
      const org = await createOrganization(token, orgName);
      setOrganizationId(org.id);
    });

  const refreshWorkflows = () =>
    runSafely(async () => {
      const token = requireAuth();
      if (!organizationId) throw new Error('Set an organization id first');
      setWorkflows(await listWorkflows(token, organizationId));
    });

  const handleCreateWorkflow = () =>
    runSafely(async () => {
      const token = requireAuth();
      if (!organizationId) throw new Error('Set an organization id first');
      const definition = JSON.parse(definitionText);
      await createWorkflow(token, organizationId, workflowName, definition);
      await refreshWorkflows();
    });

  const handleToggleActive = (workflow: Workflow) =>
    runSafely(async () => {
      const token = requireAuth();
      await setWorkflowActive(token, organizationId, workflow.id, workflow.status !== 'ACTIVE');
      await refreshWorkflows();
    });

  const handleExecute = (workflowId: string) =>
    runSafely(async () => {
      const token = requireAuth();
      await executeWorkflow(token, organizationId, workflowId);
      await handleSelectWorkflow(workflowId);
    });

  const handleSelectWorkflow = (workflowId: string) =>
    runSafely(async () => {
      const token = requireAuth();
      setSelectedWorkflowId(workflowId);
      setExecutions(await listWorkflowExecutions(token, organizationId, workflowId));
    });

  // WebSocket-driven refetch: on any WORKFLOW_* event for the currently
  // selected workflow's org, re-fetch the execution list from REST rather
  // than trusting the event payload to be the full/authoritative state — a
  // reconnect never assumes missed events were delivered.
  useRealtime(accessToken, (event) => {
    if (!organizationId || event.organizationId !== organizationId) return;
    if (event.type !== 'WORKFLOW_EXECUTION_UPDATED') return;
    if (!selectedWorkflowId) return;
    if (event.data.workflowId !== selectedWorkflowId) return;
    listWorkflowExecutions(accessToken as string, organizationId, selectedWorkflowId)
      .then(setExecutions)
      .catch(() => undefined);
  });

  return (
    <main className="mx-auto max-w-3xl space-y-6 p-8">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold">Workflow automation (Phase 10 verification)</h1>
        <NotificationBell accessToken={accessToken} organizationId={organizationId} />
      </div>

      <section className="space-y-2">
        <h2 className="font-semibold">1. Sign in</h2>
        <div className="flex gap-2">
          <input
            className="flex-1 border p-2"
            placeholder="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <input
            className="flex-1 border p-2"
            placeholder="password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <button className="border px-3 py-1" onClick={handleLogin} disabled={loading}>
            Log in
          </button>
        </div>
        {accessToken && <p className="text-xs text-gray-600">Signed in.</p>}
      </section>

      <section className="space-y-2">
        <h2 className="font-semibold">2. Organization</h2>
        <div className="flex gap-2">
          <input
            className="flex-1 border p-2"
            placeholder="new organization name"
            value={orgName}
            onChange={(e) => setOrgName(e.target.value)}
          />
          <button className="border px-3 py-1" onClick={handleCreateOrg} disabled={loading}>
            Create org
          </button>
        </div>
        <input
          className="w-full border p-2 text-xs"
          placeholder="organization id"
          value={organizationId}
          onChange={(e) => setOrganizationId(e.target.value)}
        />
      </section>

      <section className="space-y-2">
        <h2 className="font-semibold">3. Create a workflow</h2>
        <input
          className="w-full border p-2"
          placeholder="workflow name"
          value={workflowName}
          onChange={(e) => setWorkflowName(e.target.value)}
        />
        <textarea
          className="h-48 w-full border p-2 font-mono text-xs"
          value={definitionText}
          onChange={(e) => setDefinitionText(e.target.value)}
        />
        <div className="flex gap-2">
          <button className="border px-3 py-1" onClick={handleCreateWorkflow} disabled={loading}>
            Create workflow
          </button>
          <button className="border px-3 py-1" onClick={refreshWorkflows} disabled={loading}>
            Refresh list
          </button>
          <button
            className="border px-3 py-1"
            onClick={() => setDefinitionText(JSON.stringify(SAMPLE_DEFINITION_WITH_APPROVAL, null, 2))}
            disabled={loading}
          >
            Load APPROVAL-step sample
          </button>
        </div>
      </section>

      <section className="space-y-2">
        <h2 className="font-semibold">4. Workflows</h2>
        <ul className="space-y-1 text-xs">
          {workflows.map((w) => (
            <li key={w.id} className="flex items-center gap-2 border p-2">
              <button
                className={`underline ${w.id === selectedWorkflowId ? 'font-bold' : ''}`}
                onClick={() => handleSelectWorkflow(w.id)}
              >
                {w.name}
              </button>
              <span className="rounded bg-gray-100 px-1">{w.status}</span>
              <button className="ml-auto border px-2 py-0.5" onClick={() => handleToggleActive(w)} disabled={loading}>
                {w.status === 'ACTIVE' ? 'Pause' : 'Activate'}
              </button>
              <button
                className="border px-2 py-0.5"
                onClick={() => handleExecute(w.id)}
                disabled={loading || w.status !== 'ACTIVE'}
              >
                Execute
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-2">
        <h2 className="font-semibold">5. Execution history</h2>
        <ul className="space-y-1 text-xs">
          {executions.map((e) => (
            <li key={e.id} className="border p-2">
              <p>
                {e.id} — <span className="font-semibold">{e.status}</span>
                {e.error && <span className="text-red-600"> ({e.error})</span>}
              </p>
              <p className="text-gray-500">
                started {e.startedAt ?? '—'} / finished {e.finishedAt ?? '—'}
              </p>
            </li>
          ))}
          {executions.length === 0 && <p className="text-gray-500">No executions yet.</p>}
        </ul>
      </section>

      {error && <p className="text-sm text-red-600">Error: {error}</p>}
    </main>
  );
}
