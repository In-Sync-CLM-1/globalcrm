import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthProvider";
import { useNotification } from "@/hooks/useNotification";
import { useDialixaStatus } from "@/hooks/useDialixa";
import type { PhoneCallTarget } from "@/components/PhoneApp/PhoneCallDialog";
import { Softphone, type LineState, type SoftphoneLogin } from "./softphone";
import { SoftphonePanel } from "./SoftphonePanel";
import { useAutocall } from "./useAutocall";

export type CallPhase =
  | "starting"   // asking Dialuno for the call
  | "ringing"    // the caller's softphone is about to ring / is ringing
  | "incoming"   // someone is calling this extension
  | "talking"    // the softphone line is open
  | "outcome"    // line closed (or Dialuno's own softphone is used): pick the outcome
  | "failed"
  | "next";      // Next-call mode countdown

export interface DialixaCallState {
  phase: CallPhase;
  callId: string | null;
  contact: PhoneCallTarget | null;
  direction: "outbound" | "inbound";
  error?: string;
  since?: number;
  /** Part of a bulk call. */
  bulk?: boolean;
  /** Placed from the list a manager started (Autocall). */
  auto?: boolean;
  /** The caller pressed Hang up, so the end says nothing about whether the contact would have answered. */
  hungUp?: boolean;
}

export interface StartHandlers {
  bulk?: boolean;
  auto?: boolean;
  /** False = do not go on to the next contact (an autocall whose caller is no longer Online). */
  canGoOn?: () => boolean;
  /** The caller's line did not open in time. True = stop here and say so. */
  onMiss?: () => boolean;
  onClose: () => void;
  onAdvance?: (n: PhoneCallTarget) => void;
}

/** Where the softphone line of this tab stands; "off" = calls ring in Dialuno's own softphone. */
export type PanelLine = LineState | "off" | "other-tab";

interface DialixaContextValue {
  start: (target: PhoneCallTarget, handlers?: StartHandlers) => boolean;
  setNext: (n: PhoneCallTarget | null) => void;
  /** Opens the softphone with its number box. */
  openQuickCall: () => void;
  /** The page that started a call has gone: the call carries on, Next-call mode stops. */
  detach: (handlers: StartHandlers) => void;
}

const Ctx = createContext<DialixaContextValue>({ start: () => false, setNext: () => undefined, openQuickCall: () => undefined, detach: () => undefined });
export const useDialixa = () => useContext(Ctx);

/** Dialuno rings the caller's extension within this time of a click, so that ring is answered for them. */
const RING_WAIT_MS = 45_000;
/** Owner, 9 Dec 2026: a call that does not connect within 10 seconds of dialling is closed. */
const CONNECT_WAIT_MS = 10_000;
/** A ring that arrives this soon after such a call was closed belongs to it and is turned down. */
const LATE_RING_MS = 20_000;
/** Ajimos only: keeps the softphone line open while the caller moves between pages. */
export function DialixaProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const { data: status } = useDialixaStatus();
  const api = useRef<DialixaContextValue | null>(null);
  const value = useMemo<DialixaContextValue>(() => ({
    start: (t, h) => api.current?.start(t, h) ?? false,
    setNext: (n) => api.current?.setNext(n),
    openQuickCall: () => api.current?.openQuickCall(),
    detach: (h) => api.current?.detach(h),
  }), []);
  // The pages stay mounted as they are whether or not the softphone is on.
  return (
    <Ctx.Provider value={value}>
      {children}
      {user && status?.enabled && status.extension && (
        <ActiveDialixa key={user.id} api={api} softphone={!!status.softphone} extension={status.extension} />
      )}
    </Ctx.Provider>
  );
}

function ActiveDialixa({ api, softphone, extension }: {
  api: MutableRefObject<DialixaContextValue | null>;
  softphone: boolean;
  extension: string;
}) {
  const notify = useNotification();
  const queryClient = useQueryClient();
  const [line, setLine] = useState<PanelLine>(softphone ? "connecting" : "off");
  const [call, setCallState] = useState<DialixaCallState | null>(null);
  const [muted, setMuted] = useState(false);
  const [held, setHeld] = useState(false);
  const [openRequest, setOpenRequest] = useState(0);
  const [next, setNextState] = useState<PhoneCallTarget | null>(null);
  const callRef = useRef<DialixaCallState | null>(null);
  const lineRef = useRef<PanelLine>(line);
  const phone = useRef<Softphone | null>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const handlers = useRef<StartHandlers | null>(null);
  const autoAnswerUntil = useRef(0);
  const declineUntil = useRef(0);
  const nextRef = useRef<PhoneCallTarget | null>(null);
  nextRef.current = next;
  /** Close the current call; in a bulk call, go on to the next contact. Set below, once close() exists. */
  const closeOrNext = useRef<() => void>(() => undefined);
  const ringNo = useRef(0);
  /** Each click to call is numbered, so Dialuno's reply to a closed click is never taken for a newer one. */
  const placeNo = useRef(0);
  /** The click whose caller hung up before Dialuno had replied with the call's reference. */
  const endWhenKnown = useRef(0);

  const setCall = useCallback((c: DialixaCallState | null) => { callRef.current = c; setCallState(c); }, []);
  const changeLine = useCallback((l: PanelLine) => { lineRef.current = l; setLine(l); }, []);
  const patch = useCallback((p: Partial<DialixaCallState>) => {
    if (callRef.current) setCall({ ...callRef.current, ...p });
  }, [setCall]);

  const report = (callId: string | null, event: "answered" | "ended") => {
    if (callId) supabase.rpc("dialixa_report_line" as never, { _call_id: callId, _event: event } as never).then(() => undefined);
  };

  /** Dialuno ends the call too, so it does not carry on after the CRM has closed it. */
  const endAtDialuno = useCallback((c: DialixaCallState | null) => {
    if (c?.direction !== "outbound") return;
    if (!c.callId) { endWhenKnown.current = placeNo.current; return; }
    supabase.functions.invoke("dialuno-hangup", { body: { callId: c.callId } }).catch(() => undefined);
  }, []);

  // One softphone line per caller: the first CRM tab holds it, the next one takes over when that closes.
  useEffect(() => {
    if (!softphone) { changeLine("off"); return; }
    let stopped = false;
    let release: (() => void) | undefined;
    const abort = new AbortController();

    const run = async () => {
      const { data } = await supabase.rpc("my_dialixa_softphone" as never);
      const login = data as unknown as SoftphoneLogin | null;
      if (stopped || !audio.current) return;
      if (!login) { changeLine("off"); return; }
      const p = new Softphone(login, audio.current, {
        onLine: changeLine,
        onRinging: async (number) => {
          const mine = ++ringNo.current;
          const c = callRef.current;
          if (c && (c.phase === "starting" || c.phase === "ringing") && Date.now() < autoAnswerUntil.current) {
            autoAnswerUntil.current = 0;
            try { await p.answer(); } catch {
              try { await p.decline(); } catch { /* already gone */ }
              patch({ phase: "failed", error: "The microphone could not be used. Allow it for this site and try again." });
            }
            return;
          }
          // The late ring of a call that was already closed for not connecting.
          if (!c && Date.now() < declineUntil.current) {
            declineUntil.current = 0;
            try { await p.decline(); } catch { /* already gone */ }
            return;
          }
          // An unsaved outcome is never lost to a new call.
          if (c) {
            try { await p.decline(); } catch { /* caller gave up */ }
            notify.error("A call was declined", "It came in while your last call was still open here.");
            return;
          }
          setCall({ phase: "incoming", callId: null, contact: null, direction: "inbound" });
          const { data: who } = await supabase.rpc("dialixa_begin_incoming" as never, { _number: number } as never);
          const w = who as unknown as { call_id: string; contact_id: string; name: string } | null;
          const now = callRef.current;
          if (w && mine === ringNo.current && now?.direction === "inbound" && !now.callId) {
            patch({ callId: w.call_id, contact: { id: w.contact_id, name: w.name } });
            if (now.phase === "talking") report(w.call_id, "answered");
          }
        },
        onAnswered: () => {
          setMuted(false); setHeld(false);
          if (callRef.current) {
            report(callRef.current.callId, "answered");
            patch({ phase: "talking", since: Date.now() });
          }
        },
        onEnded: () => {
          setMuted(false); setHeld(false);
          autoAnswerUntil.current = 0;
          const c = callRef.current;
          if (!c || c.phase === "outcome" || c.phase === "failed" || c.phase === "next") return;
          report(c.callId, "ended");
          if (c.phase === "starting" || c.phase === "ringing") {
            patch({ phase: "failed", error: "The call was dropped before your softphone connected." });
            return;
          }
          // A missed incoming call, or one from nobody in this caller's list, needs no outcome.
          if (c.direction === "inbound" && (c.phase === "incoming" || !c.callId)) { setCall(null); return; }
          patch({ phase: "outcome" });
        },
      });
      phone.current = p;
      await p.start();
    };

    if (navigator.locks) {
      changeLine("other-tab");
      navigator.locks.request("ajimos-dialixa-softphone", { signal: abort.signal }, () => {
        if (stopped) return undefined;
        changeLine("connecting");
        return new Promise<void>((resolve) => { release = resolve; run().catch(() => changeLine("offline")); });
      }).catch(() => undefined);
    } else {
      run().catch(() => changeLine("offline"));
    }
    return () => {
      stopped = true;
      const p = phone.current;
      phone.current = null;
      const done = () => { release?.(); };
      if (p) p.stop().then(done, done); else done();
      abort.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [softphone]);

  // Closing the tab during a call asks first.
  const talking = call?.phase === "talking";
  useEffect(() => {
    if (!talking) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [talking]);

  // Not connected within 10 seconds of dialling: the call is closed (in a bulk call, the next contact follows).
  const waiting = call?.direction === "outbound" && (call.phase === "starting" || call.phase === "ringing") && lineRef.current !== "off" && lineRef.current !== "other-tab";
  const waitingFor = waiting ? call?.contact?.id : undefined;
  useEffect(() => {
    if (!waitingFor) return;
    const t = window.setTimeout(() => {
      const c = callRef.current;
      if (!c || c.contact?.id !== waitingFor || (c.phase !== "starting" && c.phase !== "ringing")) return;
      autoAnswerUntil.current = 0;
      declineUntil.current = Date.now() + LATE_RING_MS;
      endAtDialuno(c);
      if (handlers.current?.onMiss?.()) {
        patch({ phase: "failed", error: "Your line did not connect several times in a row. Refresh the page, then try again." });
        return;
      }
      notify.error("Call closed", "It did not connect within 10 seconds.");
      closeOrNext.current();
    }, CONNECT_WAIT_MS);
    return () => window.clearTimeout(t);
  }, [waitingFor, notify, endAtDialuno, patch]);

  const place = useCallback(async (target: PhoneCallTarget) => {
    const mine = ++placeNo.current;
    const bulk = !!handlers.current?.bulk;
    setCall({ phase: "starting", callId: null, contact: target, direction: "outbound", bulk, auto: !!handlers.current?.auto });
    const own = lineRef.current !== "off" && lineRef.current !== "other-tab";
    if (own) {
      if (lineRef.current !== "ready") {
        patch({ phase: "failed", error: lineRef.current === "refused"
          ? "Dialuno refused your softphone login. Tell your administrator."
          : "Your softphone is not connected. Check your internet and try again in a moment." });
        return;
      }
      try {
        const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
        mic.getTracks().forEach((t) => t.stop());
      } catch {
        patch({ phase: "failed", error: "Allow the microphone for this site, then try again." });
        return;
      }
      autoAnswerUntil.current = Date.now() + RING_WAIT_MS;
    }
    const { data, error } = await supabase.functions.invoke("dialuno-call", { body: { contactId: target.id, bulk } });
    const c = callRef.current;
    const gone = mine !== placeNo.current || !c || c.contact?.id !== target.id || c.direction !== "outbound" || c.phase === "next";
    // Closed or hung up before Dialuno replied: the call is ended now that its reference is known.
    if (data?.ok && (gone || endWhenKnown.current === mine)) {
      endAtDialuno({ phase: "starting", callId: data.callId, contact: target, direction: "outbound" });
    }
    if (gone) return;
    if (error || !data?.ok) {
      autoAnswerUntil.current = 0;
      patch({ phase: "failed", error: data?.error || "The call could not be started. Try again." });
      return;
    }
    patch({ callId: data.callId });
    const after = callRef.current;
    if (after?.phase === "talking") report(data.callId, "answered");
    // Answered elsewhere (Dialuno's own softphone or another tab): its end is not known here, so offer the outcome.
    else if (after?.phase === "starting") patch({ phase: own ? "ringing" : "outcome" });
  }, [endAtDialuno, patch, setCall]);

  const start = useCallback((target: PhoneCallTarget, h?: StartHandlers) => {
    const c = callRef.current;
    if (c && c.phase !== "failed" && c.phase !== "next") {
      notify.error("Finish the current call first", c.phase === "outcome" ? "Save or skip its outcome, then call again." : "You are already on a call.");
      return false;
    }
    handlers.current = h ?? null;
    place(target);
    return true;
  }, [notify, place]);

  const setNext = useCallback((n: PhoneCallTarget | null) => setNextState(n), []);

  const detach = useCallback((h: StartHandlers) => {
    if (handlers.current !== h) return;
    handlers.current = null;
    setNextState(null);
    if (callRef.current?.phase === "next") setCall(null);
  }, [setCall]);

  const close = useCallback(() => {
    const h = handlers.current;
    handlers.current = null;
    autoAnswerUntil.current = 0;
    setCall(null);
    h?.onClose();
  }, [setCall]);

  const hangup = useCallback(async () => {
    const c = callRef.current;
    if (!c) return;
    if (c.phase === "incoming") { try { await phone.current?.decline(); } catch { /* caller gave up */ } setCall(null); return; }
    endAtDialuno(c);
    patch({ hungUp: true });
    if (c.phase === "talking") { try { await phone.current?.hangup(); } catch { patch({ phase: c.callId ? "outcome" : "failed" }); } return; }
    // Not answered yet: stop answering for the caller, so the contact is not dialled.
    autoAnswerUntil.current = 0;
    close();
  }, [close, endAtDialuno, patch, setCall]);

  const answer = useCallback(async () => {
    try { await phone.current?.answer(); } catch { notify.error("Call not answered", "Allow the microphone for this site."); }
  }, [notify]);

  const saved = useCallback((queued: PhoneCallTarget | null) => {
    for (const key of [
      "pipeline-latest-dispositions", "pipeline-latest-sub-dispositions", "pipeline-disposition-filter-ids",
      "pipeline-contacts", "gaming-day-stats", "gaming-dispo-counts", "gaming-hourly-counts",
    ]) queryClient.invalidateQueries({ queryKey: [key] });
    if (queued && handlers.current?.onAdvance && handlers.current.canGoOn?.() !== false) { patch({ phase: "next", contact: queued }); return; }
    notify.success("Outcome saved", "");
    close();
  }, [close, notify, patch, queryClient]);

  closeOrNext.current = () => {
    const n = nextRef.current;
    if (n && handlers.current?.onAdvance && handlers.current.canGoOn?.() !== false) { patch({ phase: "next", contact: n }); return; }
    close();
  };

  const advance = useCallback(() => {
    const c = callRef.current;
    const h = handlers.current;
    if (c?.phase !== "next" || !c.contact) return;
    // The page moves its target on, which starts the next call.
    if (h?.onAdvance) h.onAdvance(c.contact); else close();
  }, [close]);

  const autocall = useAutocall({ ready: line === "ready", call, callRef, start, setNext, close });

  useEffect(() => {
    api.current = { start, setNext, detach, openQuickCall: () => setOpenRequest((n) => n + 1) };
    return () => { api.current = null; };
  }, [api, start, setNext, detach]);

  return (
    <>
      <audio ref={audio} autoPlay className="hidden" />
      <SoftphonePanel
        openRequest={openRequest} onQuickCall={(t) => { start(t); }}
        extension={extension} line={line} call={call} muted={muted} held={held}
        next={handlers.current?.onAdvance ? next : null}
        autocall={autocall.text} onTakeBreak={autocall.takeBreak}
        onHangup={hangup} onAnswer={answer} onClose={close} onSkip={() => closeOrNext.current()} onSaved={saved} onAdvance={advance}
        onRetry={() => { if (call?.contact) place(call.contact); }}
        onMute={(m) => { phone.current?.setMuted(m); setMuted(m); }}
        onHold={async (h) => { try { await phone.current?.setHeld(h); setHeld(h); } catch { notify.error("Hold did not work", ""); } }}
        onTone={(t) => { phone.current?.tone(t)?.catch(() => undefined); }}
      />
    </>
  );
}
