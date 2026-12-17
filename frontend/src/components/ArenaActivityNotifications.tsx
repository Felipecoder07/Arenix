import { useCallback, useEffect, useState } from 'react';
import { CalendarPlus, CheckCircle2, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import { apiFetch } from '../utils/apiFetch';
import { brl, formatShortDate } from '../lib/tenantFormat';
import { ToastLayer } from './ToastLayer';

interface ArenaActivity {
  id: number;
  kind: 'booking' | 'payment';
  reserva_id: number;
  amount_cents: number | null;
  method: string | null;
  data_reserva: string;
  hora_inicio: string;
  quadra_nome: string;
}

function ActivityToast({ activity, dismiss, keepVisible }: {
  activity: ArenaActivity;
  dismiss: (id: number) => void;
  keepVisible: boolean;
}) {
  const [interacting, setInteracting] = useState(false);
  const paid = activity.kind === 'payment';
  const Icon = paid ? CheckCircle2 : CalendarPlus;
  const title = paid ? (activity.method?.startsWith('Pix') ? 'Pix confirmado' : 'Pagamento registrado') : 'Nova reserva';
  const date = formatShortDate(activity.data_reserva);
  const params = new URLSearchParams({ data: activity.data_reserva, reserva: String(activity.reserva_id) });

  useEffect(() => {
    if (keepVisible || interacting) return;
    const timer = window.setTimeout(() => dismiss(activity.id), 12000);
    return () => window.clearTimeout(timer);
  }, [activity.id, dismiss, interacting, keepVisible]);

  return (
    <div onPointerEnter={() => setInteracting(true)} onPointerLeave={() => setInteracting(false)}
      onFocus={() => setInteracting(true)} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setInteracting(false); }}
      className={`flex items-start gap-3 rounded-2xl border p-3.5 text-[#071915] shadow-lg ${paid
        ? 'border-[#73ac92] bg-[#eaf8ef]'
        : 'border-[#d9dfd7] bg-white'}`}>
      <Icon size={20} className={`mt-0.5 shrink-0 ${paid ? 'text-[#007A50]' : 'text-[#315ECC]'}`} aria-hidden="true" />
      <Link to={`/admin/reservas?${params}`} onClick={() => dismiss(activity.id)}
        className="min-w-0 flex-1 rounded text-left outline-offset-4 hover:underline focus-visible:outline">
        <strong className="block text-sm">{title}</strong>
        <span className="mt-0.5 block text-xs text-[#4F5550]">
          {paid && `${brl((activity.amount_cents ?? 0) / 100)} · `}{activity.quadra_nome} · {date} às {activity.hora_inicio}
        </span>
      </Link>
      <button type="button" aria-label={`Fechar aviso de ${title.toLowerCase()}`} onClick={() => dismiss(activity.id)}
        className="shrink-0 rounded p-1 text-[#4F5550] hover:bg-[#F7F2EA] focus-visible:outline">
        <X size={16} />
      </button>
    </div>
  );
}

export function ArenaActivityNotifications({ onActivity }: { onActivity: (cursor: number) => void }) {
  const [notices, setNotices] = useState<ArenaActivity[]>([]);
  const [latestPaymentId, setLatestPaymentId] = useState<number>();
  const dismiss = useCallback((id: number) => setNotices(previous => previous.filter(notice => notice.id !== id)), []);

  useEffect(() => {
    let cursor: number | undefined;
    let pending = false;
    const controller = new AbortController();
    const check = async () => {
      if (pending || document.visibilityState === 'hidden') return;
      pending = true;
      try {
        const route = '/api/reservas/atividade' + (cursor === undefined ? '' : `?apos=${cursor}`);
        const response = await apiFetch(route, { signal: controller.signal, cache: 'no-store' });
        if (!response.ok) return;
        const data = await response.json() as { cursor: number; events: ArenaActivity[] };
        if (controller.signal.aborted) return;
        cursor = data.cursor;
        if (data.events.length) {
          const payments = data.events.filter(activity => activity.kind === 'payment');
          const latestPayment = payments[payments.length - 1];
          if (latestPayment) setLatestPaymentId(latestPayment.id);
          setNotices(previous => [...previous, ...data.events]);
          onActivity(data.cursor);
        }
      } catch {
        // Retry at the next check while preserving the last received cursor.
      } finally {
        pending = false;
      }
    };
    void check();
    const timer = window.setInterval(check, 5000);
    document.addEventListener('visibilitychange', check);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [onActivity]);

  const latestPayment = notices.find(notice => notice.id === latestPaymentId);
  const orderedNotices = latestPayment ? [latestPayment, ...notices.filter(notice => notice.id !== latestPaymentId)] : notices;
  return (
    <ToastLayer>
      <div aria-label="Avisos de reservas e pagamentos" className="fixed bottom-4 right-4 flex w-[22rem] flex-col-reverse gap-2">
        {orderedNotices.slice(0, 3).map(activity => <ActivityToast key={activity.id} activity={activity}
          dismiss={dismiss} keepVisible={activity.id === latestPaymentId} />)}
      </div>
    </ToastLayer>
  );
}
