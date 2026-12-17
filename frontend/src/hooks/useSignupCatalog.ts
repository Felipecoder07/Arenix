import { useEffect, useState } from 'react';

export type BillingCycle = 'mensal' | 'anual';
export type SignupPlan = {
  id: number;
  nome: string;
  max_quadras: number;
  max_usuarios: number;
  valor_mensal: number;
  valor_anual: number;
};

type Catalog = { status: 'loading' | 'error' } | { status: 'ready'; plans: SignupPlan[] };

export function cyclePrice(plan: SignupPlan, cycle: BillingCycle): number {
  return cycle === 'anual' ? Math.round(plan.valor_anual * 100) * 12 : Math.round(plan.valor_mensal * 100);
}

const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
export const formatPrice = (cents: number) => brl.format(cents / 100);

function isSignupPlan(value: unknown): value is SignupPlan {
  if (!value || typeof value !== 'object') return false;
  const p = value as Partial<SignupPlan>;
  return typeof p.id === 'number' && Number.isSafeInteger(p.id) && p.id > 0 &&
    typeof p.nome === 'string' && p.nome.trim() !== '' &&
    [p.max_quadras, p.max_usuarios].every(Number.isSafeInteger) &&
    [p.valor_mensal, p.valor_anual].every(price => typeof price === 'number' && Number.isFinite(price) && price >= 0);
}

export function useSignupCatalog(enabled = true) {
  const [catalog, setCatalog] = useState<Catalog>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    async function load() {
      const response = await fetch('/api/auth/planos', { cache: 'no-store', signal: controller.signal });
      if (!response.ok) throw new Error('Catálogo indisponível.');
      const plans: unknown = await response.json();
      if (!Array.isArray(plans) || !plans.every(isSignupPlan)) throw new Error('Catálogo inválido.');
      if (!controller.signal.aborted) {
        setCatalog({ status: 'ready', plans: plans.filter(p => !/^(enterprise|empresa)$/i.test(p.nome)) });
      }
    }
    load().catch(() => {
      if (!controller.signal.aborted) setCatalog({ status: 'error' });
    });
    return () => controller.abort();
  }, [attempt, enabled]);

  function retry() {
    setCatalog({ status: 'loading' });
    setAttempt(previous => previous + 1);
  }

  function updatePlan(plan: unknown) {
    if (!isSignupPlan(plan)) {
      retry();
      return;
    }
    setCatalog(previous => previous.status === 'ready'
      ? { status: 'ready', plans: previous.plans.map(p => p.id === plan.id ? plan : p) }
      : previous);
  }

  return { catalog, retry, updatePlan };
}
