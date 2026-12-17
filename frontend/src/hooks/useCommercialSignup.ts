import { useEffect, useState } from 'react';

type CommercialSignup =
  | { status: 'loading' | 'closed' | 'error' }
  | { status: 'open'; trialDays: number; termsOfUseUrl: string | null; privacyPolicyUrl: string | null };

export function isTrialDays(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 365;
}

export function diasDeTrial(days: number): string {
  return days === 1 ? '1 dia' : `${days} dias`;
}

function readPublicDocumentUrl(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') throw new Error('URL de documento inválida.');
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('URL de documento inválida.');
  return url.href;
}

async function loadCommercialSignup(signal: AbortSignal): Promise<CommercialSignup> {
  const response = await fetch('/api/auth/cadastro-comercial', { cache: 'no-store', signal });
  if (!response.ok) throw new Error('Erro ao consultar o cadastro comercial.');
  const data: unknown = await response.json();
  if (!data || typeof data !== 'object' || !('habilitado' in data) || typeof data.habilitado !== 'boolean') {
    throw new Error('Resposta inválida do cadastro comercial.');
  }
  if (!data.habilitado) return { status: 'closed' };
  if (!('trial_dias' in data) || !isTrialDays(data.trial_dias) || !('termos_url' in data) || !('privacidade_url' in data)) {
    throw new Error('Oferta de cadastro inválida.');
  }
  return {
    status: 'open',
    trialDays: data.trial_dias,
    termsOfUseUrl: readPublicDocumentUrl(data.termos_url),
    privacyPolicyUrl: readPublicDocumentUrl(data.privacidade_url),
  };
}

export function useCommercialSignup() {
  const [availability, setAvailability] = useState<CommercialSignup>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    loadCommercialSignup(controller.signal)
      .then(result => {
        if (!controller.signal.aborted) setAvailability(result);
      })
      .catch(() => {
        if (!controller.signal.aborted) setAvailability({ status: 'error' });
      });
    return () => controller.abort();
  }, [attempt]);

  function retry() {
    setAvailability({ status: 'loading' });
    setAttempt(previous => previous + 1);
  }

  function updateTrial(trialDays: number) {
    setAvailability(previous => previous.status === 'open' ? { ...previous, trialDays } : previous);
  }

  return { availability, retry, updateTrial };
}
