import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { apiFetch } from '../utils/apiFetch';

const reasons: Record<string, string> = {
  account_unverified: 'A conta usada nesta tentativa precisa de verificação antes da baixa.',
  provider_credentials: 'O Mercado Pago recusou a credencial da arena.',
  payment_mismatch: 'Os dados do pagamento divergem da tentativa original.',
  payment_conflict: 'O pagamento não pôde ser vinculado a esta reserva.',
  different_payment: 'A tentativa está vinculada a outro pagamento.',
  payment_not_found: 'O Mercado Pago ainda não localizou esse pagamento.',
  multiple_payments: 'A busca retornou mais de um pagamento. Confira o ID no Mercado Pago.',
  provider_unavailable: 'O Mercado Pago está temporariamente indisponível.',
};

export function CardReconciliation({ reservationId, onResolved }: { reservationId: number; onResolved: () => void }) {
  const [intent, setIntent] = useState<{ id: string; reason: string | null } | null>(null);
  const [paymentId, setPaymentId] = useState('');
  const [message, setMessage] = useState('Consultando a tentativa…');
  const [submitting, setSubmitting] = useState(false);
  const url = `/api/pagamentos/gateway/cartao/conciliacao/${reservationId}`;

  useEffect(() => {
    const controller = new AbortController();
    apiFetch(url, { signal: controller.signal }).then(async response => {
      if (response.status === 403) {
        setMessage('Peça ao gestor da arena para consultar esta cobrança.');
        return;
      }
      if (!response.ok) throw new Error();
      const data = await response.json();
      setIntent(data.intent);
      setPaymentId(data.intent?.gateway_ref || '');
      setMessage(data.intent ? reasons[data.intent.reason] || '' : 'A tentativa já foi concluída. Atualize a lista.');
    }).catch(() => {
      if (!controller.signal.aborted) setMessage('Não foi possível carregar a tentativa.');
    });
    return () => controller.abort();
  }, [url]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!intent || submitting) return;
    setSubmitting(true);
    try {
      const response = await apiFetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ intent_id: intent.id, payment_id: paymentId }),
      });
      const data = await response.json();
      if (response.ok && ['completed', 'failed'].includes(data.state)) {
        onResolved();
        return;
      }
      setMessage(reasons[data.reason] || data.error || 'A confirmação da cobrança continua pendente.');
    } catch {
      setMessage('Não foi possível consultar o pagamento.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      {intent && intent.reason !== 'account_unverified' && <>
        <label htmlFor="card-provider-payment-id">ID do pagamento no Mercado Pago</label>
        <input id="card-provider-payment-id" className="form-input" value={paymentId} inputMode="numeric"
          pattern="[0-9]{1,24}" maxLength={24} required onChange={event => setPaymentId(event.target.value)} />
        <button className="btn btn-primary" type="submit" disabled={submitting}>{submitting ? 'Consultando…' : 'Consultar pagamento'}</button>
      </>}
      {message && <p role="status">{message}</p>}
    </form>
  );
}
