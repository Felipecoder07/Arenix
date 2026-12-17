import { useRef, useState, type FormEvent } from 'react';
import { Button, Field, Input, Modal } from '../ui';
import { apiFetch } from '../../utils/apiFetch';
import { subscriptionDate } from '../../utils/subscriptionDate';

type Invoice = { id: number; valor: number; data_vencimento: string };
type Preview = {
  encerra_em: string;
  efeito_imediato: boolean;
  cancelada_em: string | null;
  faturas_a_cancelar: Invoice[];
  faturas_em_aberto: Invoice[];
  troca_agendada: boolean;
  revisao: string;
};

const url = '/api/tenant/assinatura/cancelamento';
const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

function InvoiceList({ title, invoices }: Readonly<{ title: string; invoices: Invoice[] }>) {
  if (!invoices.length) return null;
  return (
    <div>
      <p className="font-semibold">{title}</p>
      <ul className="list-disc pl-5">
        {invoices.map(invoice => (
          <li key={invoice.id}>
            #{invoice.id} · {subscriptionDate(invoice.data_vencimento)?.formatada} · {currency.format(invoice.valor)}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function SubscriptionCancellation({ onCancelled }: Readonly<{ onCancelled: () => void }>) {
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const inFlight = useRef(false);

  async function loadPreview(keepError = false) {
    setLoading(true);
    setPreview(null);
    if (!keepError) setError('');
    try {
      const response = await apiFetch(url, { cache: 'no-store' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Não foi possível consultar o cancelamento.');
      if (data.cancelada_em) {
        setOpen(false);
        onCancelled();
        return;
      }
      setPreview(data);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Não foi possível consultar o cancelamento.');
    } finally {
      setLoading(false);
    }
  }

  function close() {
    if (inFlight.current || loading) return;
    setOpen(false);
    setPassword('');
  }

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!preview || !password || inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setError('');
    try {
      const response = await apiFetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ senha_atual: password, revisao: preview.revisao }),
      });
      const data = await response.json();
      if (response.status === 409) {
        setPassword('');
        setError(data.error || 'Confira o cancelamento com os dados atualizados.');
        await loadPreview(true);
        return;
      }
      if (!response.ok) {
        if (response.status === 403) setPassword('');
        throw new Error(data.error || 'Não foi possível cancelar a assinatura.');
      }
      setPassword('');
      setOpen(false);
      onCancelled();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Não foi possível cancelar a assinatura.');
    } finally {
      setSaving(false);
      inFlight.current = false;
    }
  }

  return (
    <>
      <Button variant="secondary" onClick={() => { setOpen(true); void loadPreview(); }}>Cancelar assinatura</Button>
      <Modal open={open} onClose={close} title="Cancelar assinatura" size="sm">
        <form onSubmit={confirm} className="space-y-4 text-sm text-charcoal">
          {loading && <p role="status">Consultando a vigência e as faturas…</p>}
          {error && <p role="alert" className="rounded-lg bg-danger-soft p-2.5 text-danger">{error}</p>}
          {!loading && !preview && <Button type="button" variant="secondary" onClick={() => void loadPreview()}>Tentar novamente</Button>}
          {preview && (
            <>
              <p>
                A renovação será cancelada. O acesso operacional termina em{' '}
                <strong>{subscriptionDate(preview.encerra_em)?.formatada}</strong>
                {preview.efeito_imediato ? ' e o efeito é imediato.' : ', no início do dia.'}
                {' '}As faturas e os recibos continuam disponíveis.
              </p>
              <InvoiceList title="Faturas que serão canceladas" invoices={preview.faturas_a_cancelar} />
              <InvoiceList title="Faturas que continuarão em aberto" invoices={preview.faturas_em_aberto} />
              {preview.troca_agendada && <p>A troca de plano agendada será cancelada.</p>}
              <Field label="Senha atual">
                <Input type="password" autoComplete="current-password" required value={password}
                  onChange={event => setPassword(event.target.value)} readOnly={saving} />
              </Field>
              <div className="flex flex-wrap justify-end gap-2">
                <Button type="button" variant="ghost" onClick={close} disabled={saving}>Voltar</Button>
                <Button type="submit" variant="danger" disabled={!password || saving}>
                  {saving ? 'Cancelando…' : 'Confirmar cancelamento'}
                </Button>
              </div>
            </>
          )}
        </form>
      </Modal>
    </>
  );
}
