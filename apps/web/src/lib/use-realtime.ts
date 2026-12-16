'use client';

import { useEffect, useRef } from 'react';
import { RealtimeEvent } from './api';
import { realtimeClient } from './realtime-client';

/**
 * Shared hook wrapping the single realtimeClient instance: connects once per
 * accessToken, subscribes the given handler for the component's lifetime,
 * and disconnects when the token is cleared (e.g. logout). Every page that
 * wants live updates uses this hook rather than talking to socket.io-client
 * directly.
 */
export function useRealtime(accessToken: string | null, onEvent: (event: RealtimeEvent) => void): void {
  const handlerRef = useRef(onEvent);
  handlerRef.current = onEvent;

  useEffect(() => {
    if (!accessToken) return;
    realtimeClient.connect(accessToken);
    const unsubscribe = realtimeClient.subscribe((event) => handlerRef.current(event));
    return () => {
      unsubscribe();
    };
  }, [accessToken]);
}
