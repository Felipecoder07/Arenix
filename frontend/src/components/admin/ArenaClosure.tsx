import { useEffect, useState, type FormEvent } from 'react';
import { Button, Field, Input, Modal } from '../ui';
import { apiFetch } from '../../utils/apiFetch';
import { subscriptionDate } from '../../utils/subscriptionDate';
import { ClosureBlockers, type ClosureBlocker } from './ClosureBlockers';

type Reservation = { id: number; status: string; classificacao: string; data_reserva: string; saldo_centavos: number };
type Closure = {
  estado: 'disponivel' | 'em_encerramento' | 'encerrada'; corte: string; data_sugerida: string;
  hoje: string; antecipado: boolean; revisao: string; reservas: Reservation[];
  faturas_em_aberto: { id: number; valor: number }[]; faturas_a_cancelar: { id: number; valor: number }[];
  meios: { mercado_pago: boolean; pix_manual: boolean; terminal: boolean };
  impedimentos?: ClosureBlocker[];
};

const route = '/api/arenas/encerramento';
const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const day = (date: string) => subscriptionDate(date)?.formatada;

export function ArenaClosure({ statusOnly = false }: Readonly<{ statusOnly?: boolean }>) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<Closure | null>(null);
  const [password, setPassword] = useState('');
  const [acceptEarlier, setAcceptEarlier] = useState(false);
  const [manual, setManual] = useState<Reservation | null>(null);
  const [proof, setProof] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!statusOnly) return;
    const controller = new AbortController();
    void apiFetch(route, { signal: controller.signal }).then(async response => {
      if (!response.ok) return;
      const state: Closure = await response.json();
      if (['em_encerramento', 'encerrada'].includes(state.estado) && !controller.signal.aborted) setData(state);
    }).catch(() => {});
    return () => controller.abort();
  }, [statusOnly]);

  async function request(date?: string, body?: object, endpoint = route) {
    const res = await apiFetch(endpoint + (date ? `?corte=${encodeURIComponent(date)}` : ''), body ? {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    } : { cache: 'no-store' });
    const result = await res.json();
    if (!res.ok) throw new Error(result.error || 'Não foi possível consultar o encerramento.');
    if (!['disponivel', 'em_encerramento', 'encerrada'].includes(result.estado)) throw new Error('Resumo do encerramento indisponível.');
    return result as Closure;
  }

  async function refresh(date?: string) {
    setBusy(true);
    setError('');
    setAcceptEarlier(false);
    try { setData(await request(date)); }
    catch (failure) { setError(String((failure as Error).message)); }
    finally { setBusy(false); }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !password || !data) return;
    setBusy(true);
    setError('');
    try {
      const result = manual
        ? await request(undefined, { senha_atual: password, comprovante: proof }, `${route}/reservas/${manual.id}/estorno`)
        : await request(undefined, { senha_atual: password, corte: data.corte, revisao: data.revisao, confirmar_antecipacao: acceptEarlier });
      setData(result);
      setManual(null);
      setProof('');
    } catch (failure) { setError(String((failure as Error).message)); }
    finally { setPassword(''); setBusy(false); }
  }

  if (statusOnly && !data) return null;
  const active = data && data.estado !== 'disponivel';
  return (
    <section className="my-4 rounded-xl border border-[#ded6ca] bg-white p-4 text-[#071915]">
      <h3 className="font-semibold">Encerramento da arena</h3>
      <p className="my-2 text-sm">{active ? `Corte operacional em ${day(data.corte)}.` : 'Consulte o impacto nas reservas, nos pagamentos e no acesso.'}</p>
      <Button variant="secondary" onClick={() => { setOpen(true); void refresh(); }}>
        {active ? 'Acompanhar encerramento' : 'Encerrar arena'}
      </Button>
      <Modal open={open} onClose={() => { if (!busy) { setOpen(false); setManual(null); setPassword(''); } }} title="Encerramento da arena" size="md">
        <form onSubmit={submit} className="space-y-4 text-sm">
          {error && <p role="alert" className="text-red-700">{error}</p>}
          {busy && <p role="status">Atualizando encerramento…</p>}
          {data && <>
            {active ? <p role="status" className="font-semibold">{data.estado === 'encerrada' ? 'Arena encerrada' : 'Encerramento solicitado'} · {day(data.corte)}</p> : <>
              <p>A confirmação suspende novas reservas, cobranças e renovações. A operação termina no início do dia escolhido.</p>
              <Field label="Data de encerramento">
                <Input type="date" min={data.hoje} max={data.data_sugerida} value={data.corte} disabled={busy}
                  onChange={event => { if (event.target.value) void refresh(event.target.value); }} />
              </Field>
              {data.antecipado && <label className="flex gap-2"><input type="checkbox" checked={acceptEarlier}
                onChange={event => setAcceptEarlier(event.target.checked)} />Confirmo o encerramento antes do fim da vigência.</label>}
            </>}
            <p>Meios conectados: {Object.entries({ 'Mercado Pago': data.meios.mercado_pago, 'Pix manual': data.meios.pix_manual, Terminal: data.meios.terminal })
              .filter(([, connected]) => connected).map(([name]) => name).join(', ') || 'nenhum'}.</p>
            {data.estado === 'encerrada' && <p>Se a arena usava Mercado Pago, revogue também a autorização do Arenix na sua conta do Mercado Pago.</p>}
            <p>{data.faturas_em_aberto.length} fatura(s) em aberto · {data.faturas_a_cancelar.length} a cancelar</p>
            <ClosureBlockers items={data.impedimentos ?? []} />
            <div>
              <h4 className="font-semibold">Reservas afetadas ({data.reservas.length})</h4>
              <ul className="max-h-44 space-y-2 overflow-auto">
                {data.reservas.map(reservation => <li key={reservation.id}>
                  #{reservation.id} · {day(reservation.data_reserva)} · {active ? reservation.status : reservation.classificacao}
                  {active && reservation.classificacao === 'estorno parcial em revisão' && ' · Devolução parcial com o provedor em revisão'}
                  {reservation.saldo_centavos > 0 && ` · ${currency.format(reservation.saldo_centavos / 100)}`}
                  {active && reservation.classificacao === 'revisão manual' && reservation.saldo_centavos > 0 && <Button type="button" variant="ghost"
                    onClick={() => { setManual(reservation); setProof(''); setPassword(''); }}>Registrar devolução da reserva #{reservation.id}</Button>}
                </li>)}
              </ul>
            </div>
            {manual && <Field label={`Referência do comprovante da reserva #${manual.id}`}><Input value={proof} onChange={event => setProof(event.target.value)} maxLength={120} /></Field>}
            {(!active || manual) && <Field label="Senha atual"><Input type="password" value={password}
              onChange={event => setPassword(event.target.value)} autoComplete="current-password" /></Field>}
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="ghost" disabled={busy} onClick={() => { setOpen(false); setManual(null); setPassword(''); }}>Voltar</Button>
              {active && !manual ? <>
                <a className="self-center underline" href={`${route}/historico`} download>Baixar histórico</a>
                <Button type="button" variant="secondary" disabled={busy} onClick={() => void refresh()}>Atualizar situação</Button>
              </>
                : <Button type="submit" variant="danger" disabled={busy || !password || (data.antecipado && !acceptEarlier && !active) || Boolean(manual && !proof.trim())}>
                  {manual ? 'Registrar devolução' : 'Confirmar encerramento'}
                </Button>}
            </div>
          </>}
        </form>
      </Modal>
    </section>
  );
}
