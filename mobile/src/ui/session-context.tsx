/**
 * One CounsellorSession for the app's lifetime, wired to the phone's
 * adapters, plus the rules that end a session automatically:
 *
 * - Leaving the app (home button, app switcher, lock screen) wipes the
 *   session. The camera, photo picker and share sheet also move the app to
 *   the background on Android, so those run inside `whileExternal`, which
 *   suspends the rule until they return.
 * - The on-device name model and Gemini Nano are handed to the session
 *   whenever they become ready (or go away).
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { AppState } from 'react-native';
import { CounsellorSession, type SessionSnapshot } from '../engine/session';
import { sha256 } from '../platform/crypto';
import { cloudExplainer } from '../platform/firebase';
import { deviceRecognizer } from '../platform/ocr';
import { useNano } from '../platform/nano';
import { usePrivacyModel } from '../platform/privacy-model';

interface SessionContextValue {
  session: CounsellorSession;
  /** Runs an action that leaves the app on purpose (camera, picker, share). */
  whileExternal: <T>(action: () => Promise<T>) => Promise<T>;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const sessionRef = useRef<CounsellorSession | null>(null);
  if (!sessionRef.current) {
    sessionRef.current = new CounsellorSession({ recognizer: deviceRecognizer, cloud: cloudExplainer, hash: sha256 });
  }
  const session = sessionRef.current;
  const external = useRef(0);

  const { detector } = usePrivacyModel();
  useEffect(() => {
    session.setDetector(detector);
  }, [session, detector]);

  const { model } = useNano();
  useEffect(() => {
    session.setDeviceModel(model);
  }, [session, model]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'background' && external.current === 0) session.wipe();
    });
    return () => subscription.remove();
  }, [session]);

  const whileExternal = useCallback(async <T,>(action: () => Promise<T>): Promise<T> => {
    external.current++;
    try {
      return await action();
    } finally {
      // The 'active' event after returning can arrive slightly after the
      // promise settles; keep the guard up until then.
      setTimeout(() => {
        external.current = Math.max(0, external.current - 1);
      }, 1500);
    }
  }, []);

  const value = useMemo(() => ({ session, whileExternal }), [session, whileExternal]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

function useSessionContext(): SessionContextValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error('useSession must be used inside <SessionProvider>.');
  return value;
}

/** The session and its current snapshot; re-renders on every change. */
export function useSession(): SessionContextValue & { snapshot: SessionSnapshot } {
  const context = useSessionContext();
  const snapshot = useSyncExternalStore(context.session.subscribe, context.session.getSnapshot);
  return { ...context, snapshot };
}
