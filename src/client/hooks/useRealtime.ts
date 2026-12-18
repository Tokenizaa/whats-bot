import { useEffect, useRef } from 'react';
import type { WsServerEvent } from '../../shared/contracts';

export function useRealtimeEvents(
  token: string | null,
  onEvent: (event: WsServerEvent) => void
) {
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;

  useEffect(() => {
    if (!token) return;

    let cancelled = false;
    let socket: WebSocket | null = null;
    let reconnectTimer: number | null = null;

    const connect = () => {
      if (cancelled) return;
      const configuredWsUrl = (import.meta.env.VITE_WS_URL ?? '').trim();
      const apiBaseUrl = (import.meta.env.VITE_API_BASE_URL ?? '').trim().replace(/\/+$/, '');
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const derivedWsUrl = apiBaseUrl
        ? `${apiBaseUrl.replace(/^http/i, 'ws')}/ws`
        : `${protocol}//${window.location.host}/ws`;
      const url = configuredWsUrl || derivedWsUrl;
      socket = new WebSocket(url);

      socket.onopen = () => {
        socket?.send(JSON.stringify({ type: 'auth', token }));
      };

      socket.onmessage = (msg) => {
        try {
          const parsed = JSON.parse(String(msg.data)) as WsServerEvent;
          onEventRef.current(parsed);
        } catch {
          // Ignore invalid payloads
        }
      };

      socket.onclose = () => {
        if (!cancelled) {
          reconnectTimer = window.setTimeout(connect, 2000);
        }
      };
    };

    connect();

    return () => {
      cancelled = true;
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
      }
      if (socket) {
        try {
          socket.close();
        } catch {
          // ignore
        }
      }
    };
  }, [token]);
}
