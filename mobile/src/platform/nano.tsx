/**
 * Gemini Nano on the phone (Android AICore through ML Kit GenAI). On supported
 * phones AICore keeps the model up to date; on others the status is
 * "unsupported" or "unavailable" and the app works without it. Letters are
 * never sent over the network to it: inference runs on the phone.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { downloadNano, generateWithNano, nanoStatus, type NanoStatus } from '../../modules/briefsafe-nano';
import type { DeviceModel } from '../engine/ports';

export interface NanoState {
  status: NanoStatus;
  error: string | null;
  model: DeviceModel | null;
  download: () => void;
}

const NanoContext = createContext<NanoState | null>(null);

const MODEL: DeviceModel = { label: 'Gemini Nano (Android AICore, on-device)', generate: generateWithNano };

export function NanoProvider({ children }: { children: ReactNode }) {
  // 'unsupported' hides the card until the phone has answered the status check.
  const [status, setStatus] = useState<NanoStatus>('unsupported');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void nanoStatus().then((s) => {
      if (active) setStatus(s);
    });
    return () => {
      active = false;
    };
  }, []);

  const download = useCallback(() => {
    setError(null);
    setStatus('downloading');
    downloadNano()
      .then(setStatus)
      .catch((e: unknown) => {
        setError(e instanceof Error ? e.message : String(e));
        void nanoStatus().then(setStatus);
      });
  }, []);

  const value = useMemo<NanoState>(
    () => ({ status, error, model: status === 'available' ? MODEL : null, download }),
    [status, error, download],
  );
  return <NanoContext.Provider value={value}>{children}</NanoContext.Provider>;
}

export function useNano(): NanoState {
  const value = useContext(NanoContext);
  if (!value) throw new Error('useNano must be used inside <NanoProvider>.');
  return value;
}
