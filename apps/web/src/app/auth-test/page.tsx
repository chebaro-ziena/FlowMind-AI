'use client';

import { useState } from 'react';
import { login, logout, me, refresh, register, SafeUser } from '@/lib/api';

export default function AuthTestPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [user, setUser] = useState<SafeUser | null>(null);
  const [log, setLog] = useState<string[]>([]);

  const append = (line: string) => setLog((prev) => [...prev, line]);

  const runSafely = async (label: string, action: () => Promise<void>) => {
    try {
      await action();
    } catch (err) {
      append(`${label} failed: ${(err as Error).message}`);
    }
  };

  return (
    <main className="mx-auto max-w-md p-8 space-y-4">
      <h1 className="text-2xl font-bold">Auth flow verification</h1>

      <div className="space-y-2">
        <input
          className="w-full border p-2"
          placeholder="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <input
          className="w-full border p-2"
          placeholder="password"
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <input
          className="w-full border p-2"
          placeholder="name (optional)"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          className="border px-3 py-1"
          onClick={() =>
            runSafely('register', async () => {
              const res = await register(email, password, name || undefined);
              append(`registered: ${res.user.email}`);
            })
          }
        >
          Register
        </button>
        <button
          className="border px-3 py-1"
          onClick={() =>
            runSafely('login', async () => {
              const res = await login(email, password);
              setAccessToken(res.accessToken);
              setUser(res.user);
              append(`logged in: ${res.user.email}`);
            })
          }
        >
          Login
        </button>
        <button
          className="border px-3 py-1"
          onClick={() =>
            runSafely('me', async () => {
              if (!accessToken) throw new Error('no access token');
              const current = await me(accessToken);
              setUser(current);
              append(`me: ${current.email}`);
            })
          }
        >
          Get /auth/me
        </button>
        <button
          className="border px-3 py-1"
          onClick={() =>
            runSafely('refresh', async () => {
              const res = await refresh();
              setAccessToken(res.accessToken);
              append('access token refreshed');
            })
          }
        >
          Refresh
        </button>
        <button
          className="border px-3 py-1"
          onClick={() =>
            runSafely('logout', async () => {
              await logout();
              setAccessToken(null);
              setUser(null);
              append('logged out');
            })
          }
        >
          Logout
        </button>
      </div>

      {user && (
        <p className="text-sm text-gray-600">
          Signed in as {user.email} ({user.id})
        </p>
      )}

      <pre className="whitespace-pre-wrap bg-gray-100 p-3 text-xs">
        {log.join('\n')}
      </pre>
    </main>
  );
}
