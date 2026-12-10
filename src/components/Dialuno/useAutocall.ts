import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useNotification } from "@/hooks/useNotification";
import { useAttendanceAction, useMyAttendance } from "@/components/Gaming/attendance/ajimosAttendance";
import type { PhoneCallTarget } from "@/components/PhoneApp/PhoneCallDialog";
import type { DialixaCallState, StartHandlers } from "./DialixaProvider";

interface Mine {
  running: boolean; finished?: boolean;
  total?: number; called?: number; skipped?: number;
  /** Another device with this login is dialling the list. */
  elsewhere?: boolean;
  next?: PhoneCallTarget | null;
}

const POLL_MS = 15_000;
const START_GAP_MS = 3_000;
const RETRY_MS = 5_000;
/** After this many calls in a row that could not be placed, it waits for the caller instead of running through the list. */
const MAX_FAILS = 3;

/** One id per browser, so the list is dialled from one device only. */
function deviceId(): string {
  const KEY = "ajimos-autocall-device";
  try {
    const old = localStorage.getItem(KEY);
    if (old) return old;
    const id = crypto.randomUUID();
    localStorage.setItem(KEY, id);
    return id;
  } catch { return "no-storage-device"; }
}

/**
 * Dials the list a manager started for this caller, one contact after another, while the caller is Online.
 * The server keeps the list and says who is next; this only places the calls.
 */
export function useAutocall({ ready, call, callRef, start, setNext, close }: {
  /** The softphone line of this tab can take a call. */
  ready: boolean;
  call: DialixaCallState | null;
  callRef: MutableRefObject<DialixaCallState | null>;
  start: (target: PhoneCallTarget, h?: StartHandlers) => boolean;
  setNext: (n: PhoneCallTarget | null) => void;
  close: () => void;
}) {
  const notify = useNotification();
  const { data: me } = useMyAttendance(true);
  const { run, call: rpc } = useAttendanceAction();
  const online = me?.day?.current_status === "online";
  const can = online && ready;
  const canRef = useRef(can);
  canRef.current = can;
  const [info, setInfo] = useState<Mine | null>(null);
  const [tick, setTick] = useState(0);
  const known = useRef<boolean | null>(null);
  const fails = useRef(0);

  const ask = useCallback(async (not?: string): Promise<Mine | null> => {
    const { data, error } = await supabase.rpc("ajimos_autocall_mine" as never, { _device: deviceId(), _ready: canRef.current, _not: not ?? null } as never);
    if (error || !data) return null;
    const mine = data as unknown as Mine;
    setInfo(mine);
    if (mine.running && known.current === false) notify.success("Autocall started", `Your manager started a list of ${mine.total} contacts. It is dialled while you are Online.`);
    if (mine.finished) notify.success("Autocall finished", "Every contact in the list has been called.");
    known.current = mine.running;
    return mine;
  }, [notify]);

  const handlers = useRef<StartHandlers>();
  if (!handlers.current) {
    handlers.current = { bulk: true, auto: true, onClose: () => undefined };
  }
  handlers.current.canGoOn = () => canRef.current;
  handlers.current.onClose = () => { fails.current = 0; void ask(); };
  handlers.current.onAdvance = async () => {
    // Always the server's current answer: the list may have been stopped or replaced during the call.
    const mine = await ask();
    if (callRef.current?.phase !== "next" || !callRef.current.auto) return;
    if (mine?.next && canRef.current) start(mine.next, handlers.current); else close();
  };
  /** The caller's line did not open. True = stop and tell the caller. */
  handlers.current.onMiss = () => { fails.current += 1; return fails.current >= MAX_FAILS; };

  // Keep the list and the contact after this one up to date.
  const current = call?.auto ? call.contact?.id : undefined;
  const placed = call?.auto ? call.callId : undefined;
  const counting = call?.auto && call.phase === "next";
  useEffect(() => {
    let gone = false;
    const refresh = async () => {
      if (counting) return;
      const mine = await ask(current);
      if (!gone && current && mine) setNext(mine.running ? mine.next ?? null : null);
    };
    void refresh();
    const t = window.setInterval(refresh, POLL_MS);
    return () => { gone = true; window.clearInterval(t); };
  }, [ask, can, current, placed, counting, setNext]);

  // Nothing open and somebody to call: dial.
  const idle = !call;
  const waiting = !!info?.running && !!info.next;
  useEffect(() => {
    if (!idle || !can || !waiting) return;
    let gone = false;
    const t = window.setTimeout(async () => {
      const mine = await ask();
      if (gone) return;
      if (!callRef.current && canRef.current && mine?.next && start(mine.next, handlers.current)) return;
      setTick((n) => n + 1); // the server did not answer: look again
    }, START_GAP_MS);
    return () => { gone = true; window.clearTimeout(t); };
  }, [ask, callRef, can, idle, start, tick, waiting]);

  // Off Online, or stopped by the manager, during the countdown: the next call is not placed.
  const stopped = info?.running === false;
  useEffect(() => { if (counting && (!can || stopped)) close(); }, [can, close, counting, stopped]);

  // A call that could not be placed is tried again a few times, then it waits for the caller.
  const phase = call?.auto ? call.phase : undefined;
  useEffect(() => {
    if (phase === "talking") fails.current = 0;
    if (phase !== "failed") return;
    fails.current += 1;
    if (fails.current >= MAX_FAILS) return;
    const t = window.setTimeout(async () => {
      const mine = await ask();
      if (callRef.current?.phase !== "failed" || !callRef.current.auto) return;
      if (mine?.next && canRef.current) start(mine.next, handlers.current);
      else { const f = fails.current; close(); fails.current = f; }
    }, RETRY_MS);
    return () => window.clearTimeout(t);
  }, [ask, callRef, close, phase, start]);

  const text = !info?.running ? null
    : info.elsewhere ? "Autocall is running on your other device"
      : !online ? `Autocall paused. Go Online to continue · ${info.called} of ${info.total} called`
        : `Autocall · ${info.called} of ${info.total} called`;
  const takeBreak = () => { void run(() => rpc("ajimos_set_status", { _status: "break" })); };
  return { text, takeBreak };
}
