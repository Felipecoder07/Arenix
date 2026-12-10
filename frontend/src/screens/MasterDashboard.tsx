import type { SaaSArena, SaaSInvoice } from '../types/api';
import { apiFetch as fetch } from '../utils/apiFetch';
import { useState, useEffect } from 'react';
import { LayoutGrid, Users, Wallet, AlertCircle, ArrowRight, ArrowUpRight, TrendingUp, Bell } from 'lucide-react';
import { formatBRL } from '../data/mock';
import { MasterArenasChart } from '../components/MasterArenasChart';
import { Button } from '../components/ui';
import '../assets/css/master-dashboard.css';

interface Props { onNavigate: (id: string) => void; }

type GrowthPoint = { month: string; count: number };
type DashboardMetrics = {
  data_faturamento?: string;
  totalQuadras: number;
  totalClientes: number;
  totalReceitaSaaS: number;
  mrrVariacao: number | null;
  churnRate: number | null;
  recebimentosMes?: number;
  recebimentosMesAnterior?: number;
  saldoVencido?: number;
  reservasHoje: number;
  reservasSemana: number;
  reservasMes: number;
  reservasVariacao: number | null;
  growthChart: GrowthPoint[];
};
type DashboardInvoice = SaaSInvoice & { tenant_id: number };
type RadarArena = Pick<SaaSArena, 'id' | 'nome' | 'plano_nome' | 'faturas_atrasadas'>;
type Resource<T> = { status: 'loading' | 'error'; data?: undefined } | { status: 'ready'; data: T };

function isMetrics(value: unknown): value is DashboardMetrics {
  if (!value || typeof value !== 'object') return false;
  const metrics = value as Partial<DashboardMetrics>;
  return [metrics.totalQuadras, metrics.totalClientes, metrics.totalReceitaSaaS,
    metrics.reservasHoje, metrics.reservasSemana, metrics.reservasMes].every(Number.isFinite)
    && Array.isArray(metrics.growthChart)
    && metrics.growthChart.every(item => typeof item?.month === 'string' && Number.isFinite(item.count));
}

function useResource<T>(path: string, isValid: (value: unknown) => boolean) {
  const [revision, setRevision] = useState(0);
  const [resource, setResource] = useState<Resource<T>>({ status: 'loading' });

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(path, { signal: controller.signal });
        if (!response.ok) throw new Error('Falha na consulta.');
        const data = await response.json();
        if (!isValid(data)) throw new Error('Resposta inválida.');
        if (!controller.signal.aborted) setResource({ status: 'ready', data });
      } catch {
        if (!controller.signal.aborted) setResource({ status: 'error' });
      }
    }
    void load();
    return () => controller.abort();
  }, [path, revision, isValid]);

  const retry = () => {
    setResource({ status: 'loading' });
    setRevision(current => current + 1);
  };
  return { ...resource, retry };
}

function ResourceStatus({ status, label, retry }: Readonly<{
  status: 'loading' | 'error'; label: string; retry: () => void;
}>) {
  if (status === 'loading') return <p role="status" className="text-xs">Carregando {label}…</p>;
  return <div className="space-y-2">
    <p role="alert" className="text-xs">Não foi possível carregar as {label}.</p>
    <Button size="sm" variant="secondary" onClick={retry} aria-label={`Tentar novamente: ${label}`}>Tentar novamente</Button>
  </div>;
}

function growthCalendar(data: GrowthPoint[], date?: string): GrowthPoint[] {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date))) return [];
  const [year, month] = date.split('-').map(Number);
  const counts = new Map(data.map(item => [item.month, item.count]));
  return Array.from({ length: 12 }, (_, index) => {
    const key = new Date(Date.UTC(year, month - 12 + index, 1)).toISOString().slice(0, 7);
    return { month: key, count: counts.get(key) ?? 0 };
  });
}

function percentage(value: number) {
  return `${value.toLocaleString('pt-BR')}%`;
}

function moneyOrUnknown(value?: number) {
  return Number.isFinite(value) && value !== undefined ? formatBRL(value) : '—';
}

function invoiceRadar(invoices: DashboardInvoice[]): RadarArena[] {
  const arenas = new Map<number, RadarArena>();
  for (const invoice of invoices) {
    if (invoice.status !== 'Atrasada') continue;
    const arena = arenas.get(invoice.tenant_id);
    if (arena) arena.faturas_atrasadas++;
    else arenas.set(invoice.tenant_id, {
      id: invoice.tenant_id, nome: invoice.arena_nome, plano_nome: invoice.plano_nome, faturas_atrasadas: 1,
    });
  }
  return [...arenas.values()];
}

export function MasterDashboard({ onNavigate }: Readonly<Props>) {
  const metricsResource = useResource<DashboardMetrics>('/api/saas/metrics', isMetrics);
  const arenasResource = useResource<SaaSArena[]>('/api/saas/arenas', Array.isArray);
  const invoicesResource = useResource<DashboardInvoice[]>('/api/saas/faturas', Array.isArray);
  const metrics = metricsResource.data;
  const arenas = arenasResource.data;
  const invoices = invoicesResource.data;
  const overdue = arenas?.filter(arena => arena.faturas_atrasadas > 0) ?? (invoices && invoiceRadar(invoices));
  const total = arenas?.length;
  const growthChart = metrics ? growthCalendar(metrics.growthChart, metrics.data_faturamento) : [];
  const currentMonth = growthChart[growthChart.length - 1];

  const formatMonthLabel = (monthStr: string) => {
    if (!monthStr) return '';
    const parts = monthStr.split('-');
    if (parts.length !== 2) return monthStr;
    const months = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
    const monthIndex = Number.parseInt(parts[1], 10) - 1;
    return months[monthIndex] || monthStr;
  };

  const bestMonth = growthChart.reduce<GrowthPoint | null>((best, item) => item.count > 0 && (!best || item.count >= best.count) ? item : best, null);
  const compactMoney = (value: number) => value >= 1000
    ? `R$ ${(value / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mil`
    : formatBRL(value);
  const composition = arenas ? [
    { label: 'Ativas', value: arenas.filter(arena => arena.status === 1 && !arena.em_trial).length, color: '#C9FF3B' },
    { label: 'Em período de teste', value: arenas.filter(arena => arena.status === 1 && arena.em_trial).length, color: '#F0B84C' },
    { label: 'Bloqueadas', value: arenas.filter(arena => arena.status === 0).length, color: '#E56B60' },
  ] : [];

  return (
    <div className="master-dashboard">
      <header className="master-dashboard-header">
        <div><h1>Dashboard Master</h1><p>Visão geral de toda a operação Courtly</p></div>
        <div className="master-dashboard-actions"><button className="master-dashboard-bell" aria-label="Abrir comunicação" onClick={() => onNavigate('comunicacao')}><Bell size={17} /></button><span className="master-context"><i /> Painel Master</span></div>
      </header>
      <div className="master-pulse" style={{ height: 'auto', minHeight: 202 }}>
        <section className="master-network" aria-label="Panorama da rede">
          <div className="master-network-summary"><span className="master-network-live"><i /> REDE AO VIVO</span>
            {arenasResource.status === 'ready' ? <>
              <strong className="master-network-total">{total}</strong>
              <p>{total ? 'arenas conectadas à plataforma' : 'Nenhuma arena cadastrada.'}</p>
              {currentMonth && <span className="master-network-growth"><TrendingUp size={13} /> +{currentMonth.count} novas neste mês</span>}
            </> : <ResourceStatus status={arenasResource.status} label="arenas" retry={arenasResource.retry} />}
          </div>
          <div className="master-composition">
            {arenas && <>
              <div className="master-composition-heading"><span>COMPOSIÇÃO DA REDE</span><span>{total ? '100%' : '0%'}</span></div>
              {composition.map(item => <div key={item.label}>
                <div className="master-composition-label"><span>{item.label}</span><strong style={{ color: item.color }}>{item.value} · {total ? Math.round(item.value / total * 100) : 0}%</strong></div>
                <div className="master-progress"><span style={{ width: (total ? item.value / total * 100 : 0) + '%', background: item.color }} /></div>
              </div>)}
            </>}
            <div className="master-network-base">
              <div><span className="master-base-icon"><LayoutGrid size={14} /></span><div><strong>{metrics?.totalQuadras.toLocaleString('pt-BR') ?? '—'}</strong><small>quadras</small></div></div>
              <div><span className="master-base-icon"><Users size={14} /></span><div><strong>{metrics?.totalClientes.toLocaleString('pt-BR') ?? '—'}</strong><small>jogadores</small></div></div>
            </div>
          </div>
        </section>
        <section className="master-revenue" aria-label="Receita recorrente">
          <div className="master-revenue-heading"><span>RECEITA RECORRENTE</span><span className="master-revenue-icon"><Wallet size={15} /></span></div>
          {metricsResource.status === 'ready' ? <>
            <strong title={formatBRL(metricsResource.data.totalReceitaSaaS)}>{compactMoney(metricsResource.data.totalReceitaSaaS)}</strong>
            <p>
              {typeof metricsResource.data.mrrVariacao === 'number' ? `${percentage(metricsResource.data.mrrVariacao)} sobre o mês anterior` : 'Sem histórico para comparar a receita recorrente.'}
              {' · '}
              {typeof metricsResource.data.churnRate === 'number' ? `Cancelamento ${percentage(metricsResource.data.churnRate)}` : 'Cancelamento sem histórico.'}
            </p>
            <footer className="gap-3">
              <div><span className="block">Recebido no mês</span><strong className="block">{moneyOrUnknown(metricsResource.data.recebimentosMes)}</strong>
                <small>Mês anterior {moneyOrUnknown(metricsResource.data.recebimentosMesAnterior)}</small></div>
              <div className="text-right"><span className="block">Saldo vencido</span><strong className="block">{moneyOrUnknown(metricsResource.data.saldoVencido)}</strong></div>
            </footer>
          </> : <ResourceStatus status={metricsResource.status} label="métricas" retry={metricsResource.retry} />}
        </section>
      </div>
      <div className="master-operations">
        <section className="master-growth">
          <header><div><h2>Novas arenas</h2><p>Ritmo de expansão · últimos 12 meses</p></div>{bestMonth && <button className="master-best-month" onClick={() => onNavigate('arenas')} aria-label="Ver arenas — melhor mês"><i />{formatMonthLabel(bestMonth.month).toUpperCase()} · {bestMonth.count}</button>}</header>
          {bestMonth ? <MasterArenasChart data={growthChart} /> : <p className="py-16 text-center">{
            metricsResource.status === 'loading' ? 'Carregando o histórico de arenas…'
              : growthChart.length ? 'Nenhuma arena cadastrada no período.' : 'Histórico de arenas indisponível.'
          }</p>}
        </section>
        <div className="master-operational-aside">
          <section className="master-reservations"><header><h2>Pulso de reservas</h2>{metrics && <span className="master-live-status"><i /> tempo real</span>}</header>
            {metrics ? <div className="master-reservation-periods">
              <div><span>HOJE</span><strong>{metrics.reservasHoje.toLocaleString('pt-BR')}</strong>
                {typeof metrics.reservasVariacao === 'number' && <small className={metrics.reservasVariacao < 0 ? 'is-negative' : ''}>{metrics.reservasVariacao >= 0 ? '↗ +' : '↘ '}{percentage(metrics.reservasVariacao)}</small>}
              </div>
              <div><span>SEMANA</span><strong>{metrics.reservasSemana.toLocaleString('pt-BR')}</strong><small className="period-description">últimos 7 dias</small></div>
              <div><span>MÊS</span><strong>{metrics.reservasMes.toLocaleString('pt-BR')}</strong><small className="period-description">mês atual</small></div>
            </div> : <p className="text-xs text-muted">{metricsResource.status === 'loading' ? 'Carregando reservas…' : 'Indicadores de reservas indisponíveis.'}</p>}
          </section>
          <section className="master-overdue">
            <header><h2><AlertCircle size={15} />Radar de inadimplência</h2>{overdue && <span className="master-overdue-count">{overdue.length} arenas</span>}</header>
            {overdue?.slice(0, 2).map(arena => {
              const pending = invoices?.filter(invoice => invoice.tenant_id === arena.id && invoice.status === 'Atrasada') ?? [];
              const billingDate = Date.parse(metrics?.data_faturamento ?? '');
              const days = pending.map(invoice => Math.floor((billingDate - Date.parse(invoice.data_vencimento?.slice(0, 10))) / 86400000))
                .filter(Number.isFinite).reduce<number | null>((max, value) => Math.max(max ?? 0, value), null);
              const amount = pending.reduce((sum, invoice) => sum + Number(invoice.valor), 0);
              return <button key={arena.id} onClick={() => onNavigate('arena-detalhe?id=' + arena.id)} className="master-overdue-row">
                <span className="master-overdue-days"><strong>{days ?? arena.faturas_atrasadas}</strong><small>{days === null ? 'faturas' : 'dias'}</small></span>
                <span className="master-overdue-name"><strong>{arena.nome}</strong><small>{arena.plano_nome || 'Plano não informado'}{days !== null ? ` · ${days} dias` : ''}</small></span>
                <span className="master-overdue-amount">{pending.length && Number.isFinite(amount) ? formatBRL(amount) : `${arena.faturas_atrasadas} faturas`}</span><ArrowUpRight size={13} />
              </button>;
            })}
            {overdue?.length === 0 && <p className="master-overdue-empty">Nenhuma arena inadimplente.</p>}
            {arenasResource.status === 'error' && invoices && <p className="text-xs text-muted">Radar calculado a partir das faturas disponíveis.</p>}
            {invoicesResource.status === 'ready' ? invoicesResource.data.length === 0 && <p className="text-xs text-muted">Nenhuma fatura disponível para detalhar.</p>
              : <ResourceStatus status={invoicesResource.status} label="faturas" retry={invoicesResource.retry} />}
            <button className="master-finance-link" onClick={() => onNavigate('financeiro')}>Abrir central financeira <ArrowRight size={13} /></button>
          </section>
        </div>
      </div>
    </div>
  );
}
