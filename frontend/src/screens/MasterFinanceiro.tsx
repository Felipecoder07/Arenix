import type { SaaSPlan, SaaSInvoice } from '../types/api';
import { MasterPageHeader as PageHeader } from '../components/MasterPageHeader';
import { apiFetch as fetch } from '../utils/apiFetch';
import { useState, useEffect, useCallback } from 'react';
import { Pencil, Wallet, Clock, CheckCircle, Download, Plus, TrendingUp } from 'lucide-react';
import { Card, Badge, Button, Modal, Field, Input, ConfirmModal } from '../components/ui';
import { exportMasterCsv } from '../utils/masterExport';
import { MasterRevenueChart } from '../components/MasterRevenueChart';
import { MasterInvoiceReconciliation } from '../components/MasterInvoiceReconciliation';
import { formatBRL, formatDate } from '../data/mock';
import { annualEquivalentFromDiscount, annualPricing } from '../utils/annualPricing';

async function readFinanceData(path: string) {
  const response = await fetch(`/api/saas/${path}`);
  if (!response.ok) throw new Error(`Falha ao carregar ${path}`);
  return response.json();
}

export function MasterFinanceiro() {
  const [billingPolicy, setBillingPolicy] = useState<{ days: number; today: string } | null>(null);
  const [editPlan, setEditPlan] = useState<(Omit<SaaSPlan, 'valor_mensal' | 'valor_anual'> & { valor_mensal: string; valor_anual: string }) | null>(null);
  const [discountInput, setDiscountInput] = useState('');
  const [discountError, setDiscountError] = useState('');
  const [planos, setPlanos] = useState<SaaSPlan[]>([]);
  const [faturas, setFaturas] = useState<SaaSInvoice[]>([]);
  const [filtroStatus, setFiltroStatus] = useState<string>('todas');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [payTarget, setPayTarget] = useState<SaaSInvoice | null>(null);
  const [reconciliationTarget, setReconciliationTarget] = useState<SaaSInvoice | null>(null);
  const [metrics, setMetrics] = useState({
    mrr: null as number | null,
    mrrVariacao: null as number | null,
    faturamentoHistorico: [] as Array<{ month: string; total: number }>
  });

  const faturasFiltradas = faturas.filter(f => {
    if (filtroStatus === 'todas') return true;
    if (filtroStatus === 'Pix Online') return f.metodo_pagamento === 'Pix Online';
    if (filtroStatus === 'Manual') return f.metodo_pagamento === 'Manual';
    return f.status === filtroStatus;
  });

  const formatCurrencyInput = (value: string) => {
    const digits = value.replace(/\D/g, '');
    if (!digits) return '';
    const num = Number.parseInt(digits, 10) / 100;
    return num.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  };

  const formatFloatToCurrencyInput = (num: number) => {
    return num.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  };

  const parseCurrencyToFloat = (value: string) => {
    if (!value) return 0;
    const clean = value.replace(/\./g, '').replace(',', '.');
    return Number.parseFloat(clean) || 0;
  };

  const monthlyCents = Math.round(parseCurrencyToFloat(editPlan?.valor_mensal ?? '') * 100);
  const annualEquivalentCents = Math.round(parseCurrencyToFloat(editPlan?.valor_anual ?? '') * 100);
  const pricePreview = annualPricing(monthlyCents, annualEquivalentCents);
  const showAnnualPricing = editPlan && !/^(enterprise|empresa)$/i.test(editPlan.nome.trim())
    && (monthlyCents > 0 || annualEquivalentCents > 0);

  function applyAnnualDiscount() {
    if (!editPlan) return;
    const annualCents = annualEquivalentFromDiscount(monthlyCents, discountInput);
    if (annualCents === null) {
      setDiscountError('Informe um desconto de 0% a menos de 100%, com até duas casas decimais, que deixe o valor de pelo menos R$ 0,01 por mês.');
      return;
    }
    setDiscountError('');
    setEditPlan({ ...editPlan, valor_anual: formatFloatToCurrencyInput(annualCents / 100) });
  }

  const loadData = useCallback(async () => {
    setLoading(true);
    const [invoices, indicators, plans, billing] = await Promise.allSettled(
      ['faturas', 'metrics', 'planos', 'configuracoes'].map(readFinanceData),
    );
    const missing: string[] = [];
    if (invoices.status === 'fulfilled' && Array.isArray(invoices.value)) setFaturas(invoices.value);
    else missing.push('faturas');
    if (plans.status === 'fulfilled' && Array.isArray(plans.value)) setPlanos(plans.value);
    else missing.push('planos');
    if (indicators.status === 'fulfilled' && typeof indicators.value?.totalReceitaSaaS === 'number') {
      const metricsRes = indicators.value;
      setMetrics({
        mrr: metricsRes.totalReceitaSaaS,
        mrrVariacao: typeof metricsRes.mrrVariacao === 'number' ? metricsRes.mrrVariacao : null,
        faturamentoHistorico: Array.isArray(metricsRes.faturamentoHistorico) ? metricsRes.faturamentoHistorico : [],
      });
    } else missing.push('indicadores');
    if (billing.status === 'fulfilled' && Number.isInteger(billing.value?.dias_tolerancia_bloqueio) && billing.value?.data_faturamento) {
      setBillingPolicy({ days: billing.value.dias_tolerancia_bloqueio, today: billing.value.data_faturamento });
    }
    setLoadError(missing.length ? `Não foi possível atualizar ${missing.join(', ')}.` : '');
    setLoading(false);
  }, []);

  const handleSavePlan = async () => {
    if (!editPlan) return;
    try {
      const res = await fetch(`/api/saas/planos/${editPlan.id}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          nome: editPlan.nome,
          valor_mensal: parseCurrencyToFloat(editPlan.valor_mensal),
          valor_anual: parseCurrencyToFloat(editPlan.valor_anual),
          max_quadras: editPlan.max_quadras,
          max_usuarios: editPlan.max_usuarios
        })
      });

      if (res.ok) {
        setEditPlan(null);
        loadData();
      } else {
        const errData = await res.json().catch(() => ({}));
        alert(errData.error || 'Erro ao atualizar plano.');
      }
    } catch (err) {
      console.error(err);
      alert('Erro de conexão ao salvar plano.');
    }
  };

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handlePay = async (faturaId: number) => {
    try {
      const res = await fetch(`/api/saas/faturas/${faturaId}/pagar`, {
        method: 'POST',
        headers: {}
      });
      if (res.ok) {
        setPayTarget(null);
        loadData();
      } else {
        alert('Erro ao pagar fatura.');
      }
    } catch (e) {
      console.error(e);
    }
  };

  const getStatusColor = (status: string) => {
    if (status === 'Paga') return 'success';
    if (status === 'Atrasada') return 'danger';
    return 'warning';
  };

  const calcAtraso = (dataVencimento: string, status: string) => {
    if (status === 'Paga') return 0;
    if (!billingPolicy) return 0;
    const diff = Date.parse(billingPolicy.today + 'T00:00:00Z') - Date.parse(dataVencimento.slice(0, 10) + 'T00:00:00Z');
    if (diff <= 0) return 0;
    return Math.floor(diff / (1000 * 3600 * 24));
  };

  return (
    <div className="master-reference-page master-finance-page">
      <PageHeader
        title="Financeiro & assinaturas"
        description="Planos, faturamento e inadimplência de toda a plataforma" context={false}
        actions={<><Button variant="ghost" onClick={() => exportMasterCsv('faturas.csv', [['Arena', 'Fatura', 'Vencimento', 'Valor', 'Status'], ...faturasFiltradas.map(f => [f.arena_nome, f.id, f.data_vencimento, f.valor, f.status])])}><Download size={13} /> Exportar</Button><Button variant="primary" onClick={() => document.getElementById('master-invoices')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}><Plus size={14} /> Ver faturas para pagamento</Button></>}
      />

      {loadError && <div className="flex items-center gap-3 mb-3"><p role="alert" className="text-sm text-danger">{loadError}</p>
        <Button variant="secondary" size="sm" disabled={loading} onClick={() => void loadData()}>Tentar novamente</Button></div>}

      {/* MRR + history */}
      <div className="master-finance-summary">
        <section className="master-finance-mrr"><header><span>MRR DA PLATAFORMA</span><TrendingUp size={18} /></header><strong>{metrics.mrr === null ? '—' : formatBRL(metrics.mrr)}</strong><p>{metrics.mrrVariacao === null ? 'Comparativo mensal indisponível' : <><span>{metrics.mrrVariacao >= 0 ? '↗' : '↘'} {metrics.mrrVariacao.toLocaleString('pt-BR')}%</span> vs. mês anterior</>}</p><footer><span>Receita recorrente mensal</span>{metrics.mrr !== null && <span>ARR · {formatBRL(metrics.mrr * 12)}</span>}</footer></section>
        <Card className="master-finance-history master-soft">
          <div className="flex items-center justify-between mb-3">
            <div>
              <h3 className="text-sm font-semibold">Histórico de faturamento</h3>
              <p className="text-xs text-muted">Últimos 6 meses</p>
            </div>
            {metrics.faturamentoHistorico.length >= 2 && (() => {
              const first = metrics.faturamentoHistorico[0].total;
              const last = metrics.faturamentoHistorico[metrics.faturamentoHistorico.length - 1].total;
              const pct = first > 0 ? ((last - first) / first) * 100 : 0;
              return (
                <div className="text-xs font-bold" style={{ color: pct >= 0 ? '#16845B' : '#B93A32' }}>
                  {pct >= 0 ? '↗' : '↘'} {Math.abs(pct).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}% no período
                </div>
              );
            })()}
          </div>
          <MasterRevenueChart data={metrics.faturamentoHistorico} />
        </Card>
      </div>

      {/* Auto-block notice */}
      <div className="master-notice flex items-center gap-2.5 px-4 py-3 rounded-xl bg-cream-surface border border-border-passive text-sm">
        <Clock size={15} className="text-muted" />
        <span className="text-charcoal/80">{billingPolicy ? <>Arenas com faturas vencidas há <strong>mais de {billingPolicy.days} dias</strong> são bloqueadas na verificação diária da plataforma.</> : 'Prazo de bloqueio indisponível. Atualize a página para consultar a configuração.'}</span>
      </div>

      {/* Plans */}
      <div className="master-plans-section">
        <header><h3>Planos da plataforma</h3><span>Edite preços e limites por plano</span></header>
        <div className="master-plans grid grid-cols-1 md:grid-cols-3 gap-4">
          {planos.map((p) => {
            return (
              <Card key={p.id} className={`p-5 ${p.nome === 'Pro' ? 'master-dark' : ''}`}>
                <div className="flex items-start justify-between">
                  <div>
                    <div className="text-base font-semibold text-charcoal">{p.nome}</div>
                    <div className="text-2xl font-semibold text-charcoal tabular mt-1">
                      {p.valor_mensal > 0 ? (
                        <>
                          {formatBRL(p.valor_mensal)}
                          <span className="text-sm font-normal text-muted">/mês</span>
                        </>
                      ) : (
                        'Sob consulta'
                      )}
                    </div>
                    <div className="text-[11px] text-muted font-medium mt-0.5">
                      {p.valor_mensal > 0 ? (
                        `${formatBRL(p.valor_anual || 0)}/mês no anual`
                      ) : (
                        'múltiplas unidades'
                      )}
                    </div>
                  </div>
                  <Button size="sm" variant="ghost" onClick={() => {
                    setDiscountInput('');
                    setDiscountError('');
                    setEditPlan({
                      ...p,
                      valor_mensal: formatFloatToCurrencyInput(p.valor_mensal),
                      valor_anual: formatFloatToCurrencyInput(p.valor_anual || 0),
                    });
                  }}><Pencil size={13} /> Editar</Button>
                </div>
                <div className="master-plan-limits"><span>{p.max_quadras} quadras</span><span>{p.max_usuarios} usuários</span></div>
              </Card>
            );
          })}
        </div>
      </div>

      {/* Payment status table */}
      <div id="master-invoices"><Card className="master-invoices overflow-hidden">
        <div className="px-5 py-4 border-b border-border-passive flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Wallet size={16} className="text-muted" />
            <h3 className="text-base font-semibold">Faturas globais</h3>
          </div>
          {/* Filtros de Faturas */}
          <div className="flex items-center gap-1.5 overflow-x-auto text-sm">
            <button
              onClick={() => setFiltroStatus('todas')}
              className={`px-3 py-1.5 rounded-lg transition-colors font-medium ${filtroStatus === 'todas' ? 'bg-charcoal text-white' : 'bg-cream/60 text-muted hover:bg-cream'}`}
            >
              Todas ({faturas.length})
            </button>
            <button
              onClick={() => setFiltroStatus('Pendente')}
              className={`px-3 py-1.5 rounded-lg transition-colors font-medium ${filtroStatus === 'Pendente' ? 'bg-warning text-white' : 'bg-warning-soft text-warning-dark hover:bg-warning-soft/80'}`}
            >
              Pendentes ({faturas.filter(f => f.status === 'Pendente').length})
            </button>
            <button
              onClick={() => setFiltroStatus('Atrasada')}
              className={`px-3 py-1.5 rounded-lg transition-colors font-medium ${filtroStatus === 'Atrasada' ? 'bg-danger text-white' : 'bg-danger-soft text-danger-dark hover:bg-danger-soft/80'}`}
            >
              Atrasadas ({faturas.filter(f => f.status === 'Atrasada').length})
            </button>
            <button
              onClick={() => setFiltroStatus('Pix Online')}
              className={`px-3 py-1.5 rounded-lg transition-colors font-medium ${filtroStatus === 'Pix Online' ? 'bg-success text-white' : 'bg-success-soft text-success-dark hover:bg-success-soft/80'}`}
            >
              Pix Online ({faturas.filter(f => f.metodo_pagamento === 'Pix Online').length})
            </button>
            <button
              onClick={() => setFiltroStatus('Manual')}
              className={`px-3 py-1.5 rounded-lg transition-colors font-medium ${filtroStatus === 'Manual' ? 'bg-charcoal-04 text-charcoal' : 'bg-cream/60 text-muted hover:bg-cream'}`}
            >
              Manual ({faturas.filter(f => f.metodo_pagamento === 'Manual').length})
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          {loading ? (
            <div className="p-8 text-center text-charcoal animate-pulse">Carregando faturas...</div>
          ) : (
            <table className="w-full text-sm">
              <thead><tr className="bg-cream/60 text-left text-xs text-muted uppercase tracking-wide">
                <th className="px-5 py-3 font-medium">Arena</th>
                <th className="px-5 py-3 font-medium">Fatura</th>
                <th className="px-5 py-3 font-medium">Vencimento</th>
                <th className="px-5 py-3 font-medium">Valor</th>
                <th className="px-5 py-3 font-medium">Método</th>
                <th className="px-5 py-3 font-medium">Status</th>
                <th className="px-5 py-3 font-medium text-right">Ação</th>
              </tr></thead>
              <tbody className="divide-y divide-border-passive">
                {faturasFiltradas.map((f) => {
                  const overdueDays = calcAtraso(f.data_vencimento, f.status);
                  const rowTint = f.status === 'Atrasada' && billingPolicy && overdueDays > billingPolicy.days
                    ? 'bg-danger-soft/40'
                    : f.status === 'Atrasada' ? 'bg-warning-soft/40' : '';
                  return (
                    <tr key={f.id} className={`hover:bg-cream/50 transition-colors ${rowTint}`}>
                      <td className="px-5 py-3 font-medium text-charcoal">{f.arena_nome}</td>
                      <td className="px-5 py-3 text-muted">#{f.id} - {f.plano_nome}</td>
                      <td className="px-5 py-3 tabular text-muted">
                        {formatDate(f.data_vencimento)}
                        {overdueDays > 0 && <span className="text-danger ml-2 text-xs">({overdueDays} dias)</span>}
                      </td>
                      <td className="px-5 py-3 tabular font-semibold">{formatBRL(f.valor)}</td>
                      <td className="px-5 py-3">
                        {f.metodo_pagamento === 'Pix Online' ? (
                          <span className="inline-flex items-center gap-1 text-sm font-semibold px-2.5 py-0.5 rounded-full bg-success-soft text-success-dark border border-success/20">
                            ⚡ Pix Online
                          </span>
                        ) : f.metodo_pagamento === 'Manual' ? (
                          <span className="inline-flex items-center gap-1 text-sm font-medium px-2.5 py-0.5 rounded-full bg-charcoal-04 text-charcoal border border-border-passive">
                            👤 Manual
                          </span>
                        ) : (
                          <span className="text-xs text-muted">-</span>
                        )}
                      </td>
                      <td className="px-5 py-3"><Badge status={getStatusColor(f.status)}>{f.status}</Badge></td>
                      <td className="px-5 py-3 text-right">
                        <div className="flex flex-wrap items-center justify-end gap-1">
                          <Button size="sm" variant="ghost" aria-label={`Detalhes da fatura #${f.id}`} onClick={() => setReconciliationTarget(f)}>Detalhes</Button>
                          {f.status !== 'Paga' ? (
                            <Button size="sm" variant="ghost" onClick={() => setPayTarget(f)}>Registrar pagamento</Button>
                          ) : (
                            <span className="text-success text-sm font-medium flex items-center justify-end gap-1"><CheckCircle size={13}/> Pago em {formatDate(f.data_pagamento)}</span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {faturasFiltradas.length === 0 && (
                  <tr><td colSpan={7} className="p-5 text-center text-muted">Nenhuma fatura encontrada com este filtro.</td></tr>
                )}
              </tbody>
            </table>
          )}
        </div>
      </Card>

      </div>

      {/* Edit plan modal */}
      <Modal open={!!editPlan} onClose={() => setEditPlan(null)} title={`Editar plano ${editPlan?.nome || ''}`}
        footer={<><Button variant="ghost" onClick={() => setEditPlan(null)}>Cancelar</Button><Button variant="primary" onClick={handleSavePlan}>Salvar</Button></>}
      >
        {editPlan && (
          <div className="space-y-4">
            <Field label="Nome do plano">
              <Input 
                value={editPlan.nome} 
                onChange={(e) => setEditPlan({ ...editPlan, nome: e.target.value })}
              />
            </Field>
            <div className="grid grid-cols-2 gap-4">
              <Field label="Preço mensal (R$)">
                <Input 
                  type="text" 
                  value={editPlan.valor_mensal} 
                  onChange={(e) => {
                    setDiscountError('');
                    setEditPlan({ ...editPlan, valor_mensal: formatCurrencyInput(e.target.value) });
                  }}
                />
              </Field>
              <Field label="Valor por mês no plano anual (R$)">
                <Input 
                  type="text" 
                  value={editPlan.valor_anual} 
                  onChange={(e) => setEditPlan({ ...editPlan, valor_anual: formatCurrencyInput(e.target.value) })}
                />
              </Field>
            </div>
            <p className="text-[11px] text-muted -mt-2">
              Use <strong>0,00</strong> nos dois preços para deixar o plano sob consulta.
            </p>
            {showAnnualPricing && (
              <div className="space-y-3 rounded-xl border border-border-passive bg-cream/40 p-3 sm:p-4">
                {monthlyCents > 0 && (
                  <div className="flex flex-wrap items-end gap-2">
                    <div className="min-w-[150px] flex-1">
                      <Field label="Calcular pelo desconto (%)">
                        <Input type="text" inputMode="decimal" placeholder="Ex. 20"
                          value={discountInput} aria-invalid={!!discountError}
                          aria-describedby={discountError ? 'annual-discount-error' : undefined}
                          onChange={(event) => {
                            setDiscountInput(event.target.value);
                            setDiscountError('');
                          }}
                        />
                      </Field>
                    </div>
                    <Button type="button" variant="secondary" onClick={applyAnnualDiscount}>Aplicar desconto</Button>
                  </div>
                )}
                {discountError && <p id="annual-discount-error" role="alert" className="text-xs text-danger">{discountError}</p>}
                <dl aria-live="polite" className="grid grid-cols-2 gap-3 text-sm">
                  <div>
                    <dt className="text-xs text-muted">Total cobrado por ano</dt>
                    <dd className="font-semibold text-charcoal tabular-nums">
                      {annualEquivalentCents > 0 ? formatBRL(pricePreview.total / 100) : 'Indisponível'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted">Economia em 12 meses</dt>
                    <dd className="font-semibold text-charcoal tabular-nums">
                      {pricePreview.savings > 0
                        ? <>{formatBRL(pricePreview.savings / 100)}{pricePreview.discount && ` (${pricePreview.discount})`}</>
                        : '—'}
                    </dd>
                  </div>
                </dl>
              </div>
            )}
            <div className="grid grid-cols-2 gap-4">
              <Field label="Limite de quadras">
                <Input 
                  type="number" 
                  value={editPlan.max_quadras} 
                  onChange={(e) => setEditPlan({ ...editPlan, max_quadras: Number.parseInt(e.target.value, 10) || 0 })}
                />
              </Field>
              <Field label="Limite de usuários">
                <Input 
                  type="number" 
                  value={editPlan.max_usuarios} 
                  onChange={(e) => setEditPlan({ ...editPlan, max_usuarios: Number.parseInt(e.target.value, 10) || 0 })}
                />
              </Field>
            </div>
          </div>
        )}
      </Modal>

      {reconciliationTarget && <MasterInvoiceReconciliation key={reconciliationTarget.id} invoice={reconciliationTarget}
        onClose={() => setReconciliationTarget(null)} onUpdated={() => void loadData()} />}

      {/* Manual payment confirm */}
      <ConfirmModal
        open={!!payTarget}
        onClose={() => setPayTarget(null)}
        onConfirm={() => { if (payTarget) void handlePay(payTarget.id); }}
        title="Registrar pagamento manual"
        message={<>Você está confirmando que recebeu manualmente o pagamento da fatura <strong>#{payTarget?.id}</strong> da arena <strong>{payTarget?.arena_nome}</strong> no valor de {formatBRL(payTarget?.valor || 0)}?</>}
        confirmLabel="Confirmar pagamento"
      />
    </div>
  );
}
