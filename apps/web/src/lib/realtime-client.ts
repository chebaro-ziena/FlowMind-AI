import { io, Socket } from 'socket.io-client';
import { RealtimeEvent } from './api';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

type Listener = (event: RealtimeEvent) => void;

/**
 * Thin, single-instance wrapper around socket.io-client. socket.io already
 * implements reconnection-with-backoff, so this module's job is just
 * connect/disconnect/authenticate (JWT passed in the handshake, verified
 * server-side by RealtimeGateway) and a subscribe/dispatch surface used by
 * the one shared React hook (useRealtime) — never instantiated per page.
 */
class RealtimeClient {
  private socket: Socket | null = null;
  private listeners = new Set<Listener>();
  private connectionListeners = new Set<(connected: boolean) => void>();

  connect(accessToken: string): void {
    if (this.socket?.connected) return;
    this.socket?.disconnect();

    this.socket = io(API_URL, {
      auth: { token: accessToken },
      reconnection: true,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 15000,
    });

    this.socket.on('connect', () => this.connectionListeners.forEach((l) => l(true)));
    this.socket.on('disconnect', () => this.connectionListeners.forEach((l) => l(false)));
    this.socket.on('event', (event: RealtimeEvent) => this.listeners.forEach((l) => l(event)));
  }

  disconnect(): void {
    this.socket?.disconnect();
    this.socket = null;
  }

  /** Registers a handler for every forwarded realtime event; returns an unsubscribe function. */
  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onConnectionChange(listener: (connected: boolean) => void): () => void {
    this.connectionListeners.add(listener);
    return () => this.connectionListeners.delete(listener);
  }

  get connected(): boolean {
    return this.socket?.connected ?? false;
  }
}

export const realtimeClient = new RealtimeClient();
