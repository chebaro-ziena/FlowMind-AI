'use client';

import { useState } from 'react';
import {
  ApprovalDetail,
  ApprovalRequest,
  ApprovalStatus,
  approveApproval,
  getApproval,
  listApprovals,
  login,
  rejectApproval,
} from '@/lib/api';
import { NotificationBell } from '@/components/NotificationBell';
import { useRealtime } from '@/lib/use-realtime';

const STATUS_TABS: ApprovalStatus[] = ['PENDING', 'APPROVED', 'REJECTED', 'EXPIRED', 'CANCELLED'];

export default function ApprovalsTestPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [accessToken, setAccessToken] = useState<string | null>(null);

  const [organizationId, setOrganizationId] = useState('');
  const [statusFilter, setStatusFilter] = useState<ApprovalStatus>('PENDING');
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);

  const [selected, setSelected] = useState<ApprovalDetail | null>(null);
  const [comment, setComment] = useState('');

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

  const refresh = (status: ApprovalStatus) =>
    runSafely(async () => {
      const token = requireAuth();
      if (!organizationId) throw new Error('Set an organization id first');
      setStatusFilter(status);
      setApprovals(await listApprovals(token, organizationId, { status }));
    });

  const openDetail = (approvalId: string) =>
    runSafely(async () => {
      const token = requireAuth();
      setComment('');
      setSelected(await getApproval(token, organizationId, approvalId));
    });

  // Backend independently re-verifies assignment/permission on every
  // approve/reject call — these buttons are a UX nicety only, not the
  // authorization boundary.
  const handleApprove = () =>
    runSafely(async () => {
      const token = requireAuth();
      if (!selected) return;
      await approveApproval(token, organizationId, selected.id, comment || undefined);
      await openDetail(selected.id);
      await refresh(statusFilter);
    });

  const handleReject = () =>
    runSafely(async () => {
      const token = requireAuth();
      if (!selected) return;
      // Backend requires a non-empty comment on rejection.
      await rejectApproval(token, organizationId, selected.id, comment || undefined);
      await openDetail(selected.id);
      await refresh(statusFilter);
    });

  // Live refetch of the pending list on any APPROVAL_UPDATED event for this
  // org — REST stays the source of truth, the socket just triggers refresh.
  useRealtime(accessToken, (event) => {
    if (!organizationId || event.organizationId !== organizationId) return;
    if (event.type !== 'APPROVAL_UPDATED') return;
    refresh(statusFilter).catch(() => undefined);
  });

  return (
    <main className="mx-auto max-w-3xl space-y-6 p-8">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold">Approvals (Phase 11 verification)</h1>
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
        <input
          className="w-full border p-2 text-xs"
          placeholder="organization id"
          value={organizationId}
          onChange={(e) => setOrganizationId(e.target.value)}
        />
      </section>

      <section className="space-y-2">
        <h2 className="font-semibold">3. Approvals</h2>
        <div className="flex gap-1 text-xs">
          {STATUS_TABS.map((status) => (
            <button
              key={status}
              className={`border px-2 py-1 ${status === statusFilter ? 'bg-gray-200 font-semibold' : ''}`}
              onClick={() => refresh(status)}
              disabled={loading}
            >
              {status}
            </button>
          ))}
        </div>
        <table className="w-full border-collapse text-xs">
          <thead>
            <tr className="border-b text-left">
              <th className="p-1">Title</th>
              <th className="p-1">Workflow</th>
              <th className="p-1">Status</th>
              <th className="p-1">Assignee</th>
              <th className="p-1">Created</th>
              <th className="p-1">Expires</th>
            </tr>
          </thead>
          <tbody>
            {approvals.map((a) => (
              <tr key={a.id} className="cursor-pointer border-b hover:bg-gray-50" onClick={() => openDetail(a.id)}>
                <td className="p-1">{a.title}</td>
                <td className="p-1">{a.workflowExecution?.workflowId ?? '—'}</td>
                <td className="p-1">{a.status}</td>
                <td className="p-1">{a.assignedToUserId ?? a.assignedToRole ?? '—'}</td>
                <td className="p-1">{new Date(a.createdAt).toLocaleString()}</td>
                <td className="p-1">{a.expiresAt ? new Date(a.expiresAt).toLocaleString() : '—'}</td>
              </tr>
            ))}
            {approvals.length === 0 && (
              <tr>
                <td className="p-2 text-gray-500" colSpan={6}>
                  No approvals.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </section>

      {selected && (
        <section className="space-y-2 border p-3">
          <h2 className="font-semibold">4. Approval detail</h2>
          <p className="text-sm font-semibold">{selected.title}</p>
          {selected.description && <p className="text-sm text-gray-700">{selected.description}</p>}
          <p className="text-xs text-gray-500">Status: {selected.status}</p>
          <pre className="max-h-40 overflow-auto bg-gray-50 p-2 text-xs">
            {JSON.stringify(selected.context, null, 2)}
          </pre>
          {selected.resolutionComment && (
            <p className="text-xs text-gray-600">Resolution comment: {selected.resolutionComment}</p>
          )}
          {selected.status === 'PENDING' && (
            <div className="space-y-2">
              <input
                className="w-full border p-2 text-xs"
                placeholder="comment (required to reject)"
                value={comment}
                onChange={(e) => setComment(e.target.value)}
              />
              <div className="flex gap-2">
                <button className="border px-3 py-1" onClick={handleApprove} disabled={loading}>
                  Approve
                </button>
                <button className="border px-3 py-1" onClick={handleReject} disabled={loading}>
                  Reject
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {error && <p className="text-sm text-red-600">Error: {error}</p>}
    </main>
  );
}
