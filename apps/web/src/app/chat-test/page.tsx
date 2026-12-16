'use client';

import { useState } from 'react';
import {
  ChatSource,
  Conversation,
  ConversationMessage,
  createConversation,
  createOrganization,
  getConversation,
  listConversations,
  login,
  sendMessage,
} from '@/lib/api';

export default function ChatTestPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [accessToken, setAccessToken] = useState<string | null>(null);

  const [orgName, setOrgName] = useState('');
  const [organizationId, setOrganizationId] = useState('');

  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ConversationMessage[]>([]);

  const [question, setQuestion] = useState('');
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

  const refreshConversations = () =>
    runSafely(async () => {
      const token = requireAuth();
      if (!organizationId) throw new Error('Set an organization id first');
      setConversations(await listConversations(token, organizationId));
    });

  const handleNewConversation = () =>
    runSafely(async () => {
      const token = requireAuth();
      if (!organizationId) throw new Error('Set an organization id first');
      const conversation = await createConversation(token, organizationId);
      setConversationId(conversation.id);
      setMessages([]);
      await refreshConversations();
    });

  const handleSelectConversation = (id: string) =>
    runSafely(async () => {
      const token = requireAuth();
      const conversation = await getConversation(token, organizationId, id);
      setConversationId(id);
      setMessages(conversation.messages);
    });

  const handleSend = () =>
    runSafely(async () => {
      const token = requireAuth();
      if (!organizationId) throw new Error('Set an organization id first');
      let activeConversationId = conversationId;
      if (!activeConversationId) {
        const conversation = await createConversation(token, organizationId);
        activeConversationId = conversation.id;
        setConversationId(activeConversationId);
      }

      const userMessage: ConversationMessage = {
        id: `local-${Date.now()}`,
        conversationId: activeConversationId,
        role: 'USER',
        content: question,
        sources: null,
        createdAt: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, userMessage]);
      setQuestion('');

      const result = await sendMessage(token, organizationId, activeConversationId, userMessage.content);
      setMessages((prev) => [
        ...prev,
        {
          id: `local-${Date.now()}-assistant`,
          conversationId: activeConversationId as string,
          role: 'ASSISTANT',
          content: result.answer,
          sources: result.sources,
          createdAt: new Date().toISOString(),
        },
      ]);
    });

  return (
    <main className="mx-auto max-w-2xl space-y-6 p-8">
      <h1 className="text-2xl font-bold">Knowledge-base chat (Phase 8 verification)</h1>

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
        <h2 className="font-semibold">3. Conversations</h2>
        <div className="flex gap-2">
          <button className="border px-3 py-1" onClick={refreshConversations} disabled={loading}>
            Refresh list
          </button>
          <button className="border px-3 py-1" onClick={handleNewConversation} disabled={loading}>
            New conversation
          </button>
        </div>
        <ul className="text-xs">
          {conversations.map((c) => (
            <li key={c.id}>
              <button
                className={`underline ${c.id === conversationId ? 'font-bold' : ''}`}
                onClick={() => handleSelectConversation(c.id)}
              >
                {c.title ?? c.id}
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-2">
        <h2 className="font-semibold">4. Chat</h2>
        <div className="space-y-3 rounded border p-3">
          {messages.length === 0 && <p className="text-xs text-gray-500">No messages yet.</p>}
          {messages.map((m) => (
            <div key={m.id} className={m.role === 'USER' ? 'text-right' : 'text-left'}>
              <p className="inline-block rounded bg-gray-100 px-2 py-1 text-sm">
                <strong>{m.role === 'USER' ? 'You' : 'Assistant'}:</strong> {m.content}
              </p>
              {m.sources && m.sources.length > 0 && (
                <div className="mt-1 text-xs text-gray-600">
                  Sources:
                  <ul>
                    {m.sources.map((s: ChatSource) => (
                      <li key={s.sourceId}>
                        • {s.filename} — chunk {s.chunkIndex} (score {s.score})
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          ))}
          {loading && <p className="text-xs text-gray-500">Thinking…</p>}
        </div>

        <div className="flex gap-2">
          <input
            className="flex-1 border p-2"
            placeholder="Ask a question about your documents"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && question && handleSend()}
          />
          <button className="border px-3 py-1" onClick={handleSend} disabled={loading || !question}>
            Send
          </button>
        </div>
      </section>

      {error && <p className="text-sm text-red-600">Error: {error}</p>}
    </main>
  );
}
