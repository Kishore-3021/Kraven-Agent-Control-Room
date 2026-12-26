import { useEffect, useRef, useState } from "react";
import { BASE_WS_URL } from "../services/apiClient";
import type { EventEnvelope } from "../types/api";

export type StreamConnectionState = "connecting" | "live" | "reconnecting" | "offline";

interface UseEventStreamOptions {
  enabled: boolean;
  initialSeq: number;
  onEvent: (event: EventEnvelope) => void;
  onResyncRequired: () => void;
}

export function useEventStream({
  enabled,
  initialSeq,
  onEvent,
  onResyncRequired,
}: UseEventStreamOptions) {
  const [connectionState, setConnectionState] =
    useState<StreamConnectionState>("connecting");
  const lastSeqRef = useRef<number>(initialSeq);
  const onEventRef = useRef(onEvent);
  const onResyncRef = useRef(onResyncRequired);

  onEventRef.current = onEvent;
  onResyncRef.current = onResyncRequired;

  useEffect(() => {
    if (initialSeq > lastSeqRef.current) {
      lastSeqRef.current = initialSeq;
    }
  }, [initialSeq]);

  useEffect(() => {
    if (!enabled || typeof WebSocket === "undefined") {
      return;
    }

    let cancelled = false;
    let ws: WebSocket | null = null;
    let retryAttempt = 0;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      if (cancelled) return;
      setConnectionState(retryAttempt === 0 ? "connecting" : "reconnecting");
      const url = `${BASE_WS_URL}?after_seq=${lastSeqRef.current}`;
      try {
        ws = new WebSocket(url);
      } catch {
        scheduleReconnect();
        return;
      }

      ws.onopen = () => {
        if (cancelled) return;
        retryAttempt = 0;
        setConnectionState("live");
      };

      ws.onmessage = (msg) => {
        if (cancelled) return;
        try {
          const parsed = JSON.parse(String(msg.data));
          if (parsed.frame_type === "stream.hello" || parsed.frame_type === "stream.heartbeat") {
            return;
          }
          if (parsed.frame_type === "stream.resync_required") {
            onResyncRef.current();
            return;
          }
          if (typeof parsed.seq === "number" && parsed.event_id) {
            if (parsed.seq > lastSeqRef.current) {
              lastSeqRef.current = parsed.seq;
            }
            onEventRef.current(parsed as EventEnvelope);
          }
        } catch {
          // Ignore non-JSON control messages
        }
      };

      ws.onerror = () => {
        // Handled cleanly in onclose
      };

      ws.onclose = () => {
        if (cancelled) return;
        setConnectionState("reconnecting");
        scheduleReconnect();
      };
    };

    const scheduleReconnect = () => {
      if (cancelled) return;
      const delayMs = Math.min(5000, 300 * Math.pow(2, retryAttempt));
      retryAttempt += 1;
      if (retryAttempt > 4) {
        setConnectionState("offline");
      }
      retryTimer = setTimeout(connect, delayMs);
    };

    connect();

    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
      if (ws) {
        ws.onclose = null;
        ws.close();
      }
    };
  }, [enabled]);

  return { connectionState };
}
