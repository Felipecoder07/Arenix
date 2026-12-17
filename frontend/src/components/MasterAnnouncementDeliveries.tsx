import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../utils/apiFetch';
import { Button, EmptyState, Modal } from './ui';
import type { Announcement } from '../types/api';
import { formatDateTime } from '../data/mock';

const labels = {
  pendente: 'Aguardando envio', enviando: 'Envio em andamento', enviado: 'Aceito pelo serviço de e-mail',
  falhou: 'Falha confirmada', incerto: 'Envio sem confirmação',
};
type DeliveryState = keyof typeof labels;

interface Delivery {
  email: string;
  estado: DeliveryState;
  ultima_tentativa_em: number | null;
  pode_reenviar: boolean;
  tentativas: { em: number; estado: DeliveryState }[];
}

function showTime(timestamp: number) {
  return formatDateTime(new Date(timestamp).toISOString());
}

export function MasterAnnouncementDeliveries({ announcement, onClose }: Readonly<{
  announcement: Announcement;
  onClose: () => void;
}>) {
  const [deliveries, setDeliveries] = useState<Delivery[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [resending, setResending] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const endpoint = `/api/saas/comunicados/${announcement.id}`;

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const response = await apiFetch(`${endpoint}/entregas`);
      const data = await response.json();
      if (!response.ok || !Array.isArray(data.entregas)) throw new Error(data.error || 'Não foi possível consultar as entregas.');
      setDeliveries(data.entregas);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível consultar as entregas.');
    } finally {
      setLoading(false);
    }
  }, [endpoint]);

  useEffect(() => { void load(); }, [load]);

  async function resend(email: string) {
    if (resending || loading) return;
    setResending(email);
    setNotice('');
    setError('');
    try {
      const response = await apiFetch(`${endpoint}/reenvio`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }),
      });
      const data = await response.json().catch(() => ({}));
      if (response.ok) setNotice(data.message || 'Reenvio colocado na fila.');
      await load();
      if (!response.ok) setError(data.error || 'Não foi possível solicitar o reenvio.');
    } catch {
      setError('Não foi possível confirmar a solicitação. Atualize as entregas para conferir o estado.');
    } finally {
      setResending(null);
    }
  }

  return (
    <Modal open onClose={onClose} title="Entregas do comunicado" description={announcement.message}
      footer={<Button variant="secondary" disabled={loading || !!resending} onClick={() => void load()}>Atualizar entregas</Button>}>
      {loading && <p role="status" className="text-sm">Consultando entregas…</p>}
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      {notice && <p role="status" className="text-sm text-success">{notice}</p>}
      {deliveries?.length === 0 && <EmptyState message="Ainda não há tentativas de entrega." />}
      {!!deliveries?.length && (
        <ul className="divide-y divide-border-passive">
          {deliveries.map(delivery => (
            <li key={delivery.email} className="py-3">
              <div className="flex flex-wrap justify-between gap-2">
                <div className="min-w-0 break-words text-sm">
                  <strong>{delivery.email}</strong>
                  <p className="text-muted">{labels[delivery.estado]}{delivery.ultima_tentativa_em !== null ? ` · ${showTime(delivery.ultima_tentativa_em)}` : ''}</p>
                </div>
                {delivery.pode_reenviar && <Button size="sm" variant="secondary" disabled={!!resending || loading}
                  onClick={() => void resend(delivery.email)}>{resending === delivery.email ? 'Solicitando…' : 'Reenviar falha'}</Button>}
              </div>
              {delivery.tentativas.length > 0 && <details className="mt-2 text-xs text-muted">
                <summary>Histórico de tentativas</summary>
                <ul className="pl-4 mt-1">{delivery.tentativas.map((attempt, index) => (
                  <li key={`${attempt.em}-${index}`}>{showTime(attempt.em)} · {labels[attempt.estado]}</li>
                ))}</ul>
              </details>}
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
