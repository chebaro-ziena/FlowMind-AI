const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

export interface SafeUser {
  id: string;
  email: string;
  name: string | null;
  createdAt: string;
}

class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  });

  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(res.status, body.message ?? 'REQUEST_FAILED');
  }

  return res.json() as Promise<T>;
}

export function register(email: string, password: string, name?: string) {
  return request<{ user: SafeUser }>('/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email, password, name }),
  });
}

export function login(email: string, password: string) {
  return request<{ user: SafeUser; accessToken: string }>('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
}

export function refresh() {
  return request<{ accessToken: string }>('/auth/refresh', { method: 'POST' });
}

export function logout() {
  return request<{ success: true }>('/auth/logout', { method: 'POST' });
}

export function me(accessToken: string) {
  return request<SafeUser>('/auth/me', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
}
