import type { ArenaDetails, ArenaInvitation, ArenaStaff, ArenaLog, SaaSPlan, SaaSInvoice } from '../types/api';
import { MasterPageHeader as PageHeader } from '../components/MasterPageHeader';
import { apiFetch as fetch } from '../utils/apiFetch';
import { useState, useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Ban, CheckCircle, Pencil, Trash2, ShieldAlert, FileText, Wallet, Users, History, ArrowLeft } from 'lucide-react';
import { Card, Badge, Button, ConfirmModal, Field, Input, Select, EmptyState } from '../components/ui';
import { formatDate, formatBRL, formatDateTime, relativeTime } from '../data/mock';

interface Props { onNavigate: (id: string) => void; }

type Tab = 'dados' | 'financeiro' | 'usuarios' | 'logs';
const TABS: { id: Tab; label: string; icon: typeof FileText }[] = [
  { id: 'dados', label: 'Dados cadastrais', icon: FileText },
  { id: 'financeiro', label: 'Financeiro', icon: Wallet },
  { id: 'usuarios', label: 'Usuários da arena', icon: Users },
  { id: 'logs', label: 'Logs de auditoria', icon: History },
];

const activationLabels = {
  pendente: 'Ativação pendente', ativado: 'Conta ativada', desconhecido: 'Responsável não identificado',
};
const invitationLabels = {
  enviando: 'Envio em andamento', aceito: 'Aceito pelo serviço de e-mail',
  falhou: 'Falha no envio', incerto: 'Envio sem confirmação',
};
const blockReasons = {
  manual: 'Bloqueio manual', inadimplencia: 'Inadimplência', estorno: 'Estorno',
  cadastro: 'Ativação da assinatura', desconhecido: 'Motivo não registrado',
};

function ArenaClosureCard({ arena }: Readonly<{ arena: ArenaDetails }>) {
  const endpoint = `/api/saas/arenas/${arena.id}`;
  const [data, setData] = useState<{ estado: string; corte: string; titular_id: number | null; reservas: { status: string }[] } | null>(null);
  const [adminId, setAdminId] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function load() {
    setBusy(true);
    setError('');
    try {
      const response = await fetch(`${endpoint}/encerramento`);
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setData(result);
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }

  async function verify() {
    setBusy(true);
    setError('');
    try {
      const response = await fetch(`${endpoint}/titular-verificado`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ usuario_id: Number(adminId), senha_atual: password }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      await load();
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); setPassword(''); }
  }

  return <Card className="mb-4 space-y-3 p-5 text-sm">
    <h3 className="font-semibold">Encerramento da arena</h3>
    <Button variant="secondary" disabled={busy} onClick={load}>{data ? 'Atualizar situação' : 'Consultar situação'}</Button>
    {error && <p role="alert" className="text-red-700">{error}</p>}
    {data && <>
      <p>{data.estado === 'disponivel' ? 'Sem solicitação de encerramento' : `${data.estado === 'encerrada' ? 'Encerrada' : 'Em encerramento'} · ${formatDate(data.corte)}`}</p>
      {data.estado !== 'disponivel' && <p>{data.reservas.filter(row => row.status !== 'Cancelada').length} reserva(s) aguardando resolução</p>}
      {data.titular_id ? <p>Titular registrado: {arena.administradores.find(admin => Number(admin.id) === data.titular_id)?.name || `#${data.titular_id}`}</p> : <>
        <Field label="Administrador com titularidade verificada">
          <Select value={adminId} onChange={event => setAdminId(event.target.value)}>
            <option value="">Selecione o administrador</option>
            {arena.administradores.map(admin => <option key={admin.id} value={admin.id}>{admin.name}</option>)}
          </Select>
        </Field>
        <Field label="Senha atual do Master"><Input type="password" autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} /></Field>
        <Button variant="secondary" onClick={verify} disabled={busy || !adminId || !password}>Registrar titular verificado</Button>
      </>}
    </>}
  </Card>;
}

function ArenaInviteCard({ arenaId, invitation, onUpdate, hidden }: Readonly<{
  arenaId: number;
  invitation: ArenaInvitation;
  onUpdate: (invitation: ArenaInvitation) => void;
  hidden: boolean;
}>) {
  const endpoint = `/api/saas/arenas/${arenaId}`;
  const request = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState<'sending' | 'checking' | null>(null);
  const [needsConfirmation, setNeedsConfirmation] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => () => request.current?.abort(), []);

  async function checkInvitation(signal: AbortSignal, lostResponse = false) {
    setNeedsConfirmation(true);
    try {
      const response = await fetch(endpoint, { signal, cache: 'no-store' });
      if (!response.ok) throw new Error('Consulta indisponível.');
      const data: ArenaDetails = await response.json();
      if (signal.aborted) return;
      const current = data.ativacao_responsavel;
      if (!current) throw new Error('Estado do convite indisponível.');
      onUpdate(current);
      const changed = current.ultimo_envio_em !== invitation.ultimo_envio_em ||
        current.resultado_envio !== invitation.resultado_envio || current.status !== invitation.status;
      setNeedsConfirmation(lostResponse && !changed);
    } catch {
      if (!signal.aborted) setError(previous => previous || 'Não foi possível consultar o estado do convite.');
    }
  }

  async function run(action: 'sending' | 'checking') {
    if (request.current || (action === 'sending' && (!invitation.pode_reenviar || needsConfirmation))) return;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setBusy(action);
    setError('');
    try {
      if (action === 'checking') {
        await checkInvitation(signal);
        return;
      }
      const response = await fetch(`${endpoint}/convite/reenvio`, { method: 'POST', signal });
      const data = await response.json().catch(() => ({}));
      if (signal.aborted) return;
      if (data.ativacao_responsavel) {
        onUpdate(data.ativacao_responsavel);
      } else if (response.ok) {
        throw new Error('Resultado do envio indisponível.');
      }
      if (!response.ok) setError(data.error || 'Não foi possível reenviar o convite.');
      if (response.status === 409 || (response.status >= 500 && !data.ativacao_responsavel)) {
        await checkInvitation(signal, response.status !== 409);
      }
    } catch {
      if (signal.aborted) return;
      setError('Não foi possível confirmar o envio. Consulte o estado do convite antes de tentar novamente.');
      await checkInvitation(signal, true);
    } finally {
      request.current = null;
      if (!signal.aborted) setBusy(null);
    }
  }

  const showCheck = needsConfirmation || invitation.resultado_envio === 'enviando';
  const resultLabel = busy === 'sending' ? invitationLabels.enviando
    : needsConfirmation ? invitationLabels.incerto
    : invitation.resultado_envio && invitationLabels[invitation.resultado_envio];

  return <section aria-label="Ativação do responsável" hidden={hidden}>
    <Card className="p-5 mb-4 max-w-2xl">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-semibold text-sm">Ativação do responsável</h3>
          <div className="mt-2" aria-live="polite">
            <Badge status={invitation.status === 'ativado' ? 'success' : 'neutral'}>{activationLabels[invitation.status]}</Badge>
            {invitation.ultimo_envio_em !== null && (
              <p className="mt-2 text-sm text-muted">Última tentativa em {formatDateTime(new Date(invitation.ultimo_envio_em).toISOString())}</p>
            )}
            {resultLabel && <p className="text-sm text-muted">{resultLabel}</p>}
          </div>
        </div>
        {showCheck ? (
          <Button variant="secondary" disabled={busy !== null} onClick={() => void run('checking')}>
            {busy === 'checking' ? 'Consultando…' : 'Consultar estado do convite'}
          </Button>
        ) : invitation.pode_reenviar && (
          <Button variant="secondary" disabled={busy !== null} onClick={() => void run('sending')}>
            {busy === 'sending' ? 'Enviando…' : 'Reenviar convite'}
          </Button>
        )}
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
    </Card>
  </section>;
}

interface ArenaTabDadosProps {
  arena: ArenaDetails;
  nome: string;
  setNome: (v: string) => void;
  email: string;
  setEmail: (v: string) => void;
  telefone: string;
  setTelefone: (v: string) => void;
  endereco: string;
  setEndereco: (v: string) => void;
  planoId: number;
  setPlanoId: (v: number) => void;
  diaVencimento: number;
  setDiaVencimento: (v: number) => void;
  planosSaaS: SaaSPlan[];
  editing: boolean;
  setEditing: (v: boolean) => void;
  adminResponsavel: string;
  onSave: () => void;
  onCancelEdit: () => void;
}

const ArenaTabDados: React.FC<ArenaTabDadosProps> = ({
  arena,
  nome,
  setNome,
  email,
  setEmail,
  telefone,
  setTelefone,
  endereco,
  setEndereco,
  planoId,
  setPlanoId,
  diaVencimento,
  setDiaVencimento,
  planosSaaS,
  editing,
  adminResponsavel,
  onSave,
  onCancelEdit
}) => {
  return (
    <Card className="p-6 max-w-2xl">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
        <Field label="Nome da arena"><Input value={nome} onChange={(e) => setNome(e.target.value)} disabled={!editing} /></Field>
        <Field label="E-mail"><Input value={email} onChange={(e) => setEmail(e.target.value)} disabled={!editing} /></Field>
        <Field label="Telefone"><Input value={telefone} onChange={(e) => setTelefone(e.target.value)} disabled={!editing} /></Field>
        <Field label="Endereço"><Input value={endereco} onChange={(e) => setEndereco(e.target.value)} disabled={!editing} /></Field>
        <Field label="Plano">
          <Select disabled={!editing} value={String(planoId)} onChange={(e) => setPlanoId(Number(e.target.value))}>
            {planosSaaS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.nome} — {p.valor_mensal > 0 ? `${formatBRL(p.valor_mensal)}/mês` : 'Sob consulta'}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Dia de vencimento da fatura">
          <Input type="number" value={String(diaVencimento)} onChange={(e) => setDiaVencimento(Number(e.target.value))} disabled={!editing} min={1} max={31} step={1} />
          {editing && <p className="text-xs text-muted">Após a primeira fatura, o novo dia vale na primeira data possível após o período já faturado. Os dias de transição não têm custo adicional. Meses curtos usam o último dia do mês.</p>}
        </Field>
        <Field label="Admin responsável (Criador)"><Input value={adminResponsavel} disabled /></Field>
        <Field label="Quadras cadastradas"><Input value={String(arena.quadras)} disabled /></Field>
      </div>
      {editing && (
        <div className="flex justify-end gap-2 mt-6 pt-4 border-t border-border-passive">
          <Button variant="ghost" onClick={onCancelEdit}>Cancelar</Button>
          <Button variant="primary" onClick={onSave}>Salvar alterações</Button>
        </div>
      )}
    </Card>
  );
};

interface ArenaTabFinanceiroProps {
  arena: ArenaDetails;
  faturas: SaaSInvoice[];
}

const ArenaTabFinanceiro: React.FC<ArenaTabFinanceiroProps> = ({ arena, faturas }) => {
  return (
    <Card className="overflow-hidden">
      <div className="px-5 py-4 border-b border-border-passive flex items-center justify-between">
        <h3 className="text-sm font-semibold">Histórico de faturamento</h3>
        <Badge status={arena.status === 1 ? 'success' : 'neutral'}>{arena.status === 1 ? 'Contrato ativo' : 'Contrato inativo'}</Badge>
      </div>
      {faturas.length === 0 ? <EmptyState message="Sem faturas registradas." /> : (
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-cream/60 text-left text-xs text-muted uppercase tracking-wide">
              <th className="px-5 py-3 font-medium">Fatura ID</th>
              <th className="px-5 py-3 font-medium">Plano</th>
              <th className="px-5 py-3 font-medium">Valor</th>
              <th className="px-5 py-3 font-medium">Status</th>
              <th className="px-5 py-3 font-medium">Vencimento</th>
              <th className="px-5 py-3 font-medium">Pago em</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border-passive">
            {faturas.map((inv) => {
              const finSt = inv.status === 'Paga' ? 'pago' : inv.status === 'Atrasada' ? 'atrasado' : 'pendente';
              return (
                <tr key={inv.id} className="hover:bg-cream/50 transition-colors">
                  <td className="px-5 py-3 font-mono text-xs text-muted">#{inv.id}</td>
                  <td className="px-5 py-3 tabular">{inv.plano_nome}</td>
                  <td className="px-5 py-3 font-medium tabular">{formatBRL(inv.valor)}</td>
                  <td className="px-5 py-3"><Badge status={finSt}>{inv.status}</Badge></td>
                  <td className="px-5 py-3 text-muted tabular">{formatDate(inv.data_vencimento)}</td>
                  <td className="px-5 py-3 text-muted tabular">{inv.data_pagamento ? formatDate(inv.data_pagamento) : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </Card>
  );
};

interface ArenaTabUsuariosProps {
  usuarios?: ArenaStaff[];
}

const ArenaTabUsuarios: React.FC<ArenaTabUsuariosProps> = ({ usuarios }) => {
  return (
    <Card className="overflow-hidden">
      {(!usuarios || usuarios.length === 0) ? <EmptyState message="Nenhum usuário vinculado a esta arena." /> : (
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-cream/60 text-left text-xs text-muted uppercase tracking-wide">
              <th className="px-5 py-3 font-medium">Nome</th>
              <th className="px-5 py-3 font-medium">E-mail</th>
              <th className="px-5 py-3 font-medium">Perfil</th>
              <th className="px-5 py-3 font-medium">Status</th>
              <th className="px-5 py-3 font-medium">Último login</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border-passive">
            {usuarios.map((u) => (
              <tr key={u.id} className="hover:bg-cream/50 transition-colors">
                <td className="px-5 py-3 font-medium text-charcoal">{u.name}</td>
                <td className="px-5 py-3 text-muted">{u.email}</td>
                <td className="px-5 py-3"><span className="capitalize">{u.role}</span></td>
                <td className="px-5 py-3"><Badge status={u.status}>{u.status === 'ativa' ? 'Ativo' : 'Bloqueado'}</Badge></td>
                <td className="px-5 py-3 text-muted">{u.lastAccess ? relativeTime(u.lastAccess) : 'Sem registro'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
};

interface ArenaTabLogsProps {
  logs?: ArenaLog[];
}

const ArenaTabLogs: React.FC<ArenaTabLogsProps> = ({ logs }) => {
  return (
    <Card className="p-5">
      <h3 className="text-sm font-semibold mb-4">Últimos acessos e ações nesta arena</h3>
      {(!logs || logs.length === 0) ? <EmptyState message="Nenhum log registrado para esta arena." /> : (
        <ol className="relative border-l border-border-passive ml-2 space-y-4">
          {logs.map((l) => (
            <li key={l.id} className="pl-4">
              <span className="absolute -left-[5px] w-2.5 h-2.5 rounded-full bg-charcoal/40 border-2 border-cream" />
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm text-charcoal">{l.action}</span>
                <span className="text-xs text-muted tabular">{formatDateTime(l.at)}</span>
              </div>
              <div className="text-xs text-muted mt-0.5">por {l.actor} · IP: {l.ip}</div>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
};

function ArenaDetailNotice({ title, onBack, onRetry }: Readonly<{
  title: string;
  onBack: () => void;
  onRetry?: () => void;
}>) {
  return (
    <div className="p-8 text-center" role="alert">
      <ShieldAlert size={48} className="mx-auto text-danger mb-4" />
      <h2 className="text-lg font-semibold mb-4">{title}</h2>
      <div className="flex flex-wrap justify-center gap-2">
        <Button onClick={onBack}><ArrowLeft size={14} /> Voltar para arenas</Button>
        {onRetry && <Button onClick={onRetry}>Tentar novamente</Button>}
      </div>
    </div>
  );
}

export function MasterArenaDetalhe({ onNavigate }: Readonly<Props>) {
  const [searchParams] = useSearchParams();
  const ids = searchParams.getAll('id');
  const arenaId = ids.length === 1 && /^\d+$/.test(ids[0]) ? Number(ids[0]) : 0;
  if (!Number.isSafeInteger(arenaId) || arenaId <= 0) {
    return <ArenaDetailNotice title="Link de arena inválido" onBack={() => onNavigate('arenas')} />;
  }
  return <ArenaDetail key={arenaId} arenaId={arenaId} onNavigate={onNavigate} />;
}

function ArenaDetail({ arenaId, onNavigate }: Readonly<Props & { arenaId: number }>) {
  const [arena, setArena] = useState<ArenaDetails | null>(null);
  const [faturas, setFaturas] = useState<SaaSInvoice[]>([]);
  const [planosSaaS, setPlanosSaaS] = useState<SaaSPlan[]>([]);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'not-found' | 'error'>('loading');
  const [reload, setReload] = useState(0);
  const [tab, setTab] = useState<Tab>('dados');
  const [blockOpen, setBlockOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [editing, setEditing] = useState(false);

  // Form states for editing
  const [nome, setNome] = useState('');
  const [email, setEmail] = useState('');
  const [telefone, setTelefone] = useState('');
  const [endereco, setEndereco] = useState('');
  const [planoId, setPlanoId] = useState<number>(1);
  const [diaVencimento, setDiaVencimento] = useState<number>(10);

  const fetchArenaDetails = () => {
    setLoadState('loading');
    setReload(attempt => attempt + 1);
  };

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function loadArena() {
      try {
        const resArena = await fetch(`/api/saas/arenas/${arenaId}`, { signal });
        if (signal.aborted) return;
        if (resArena.status === 404) {
          setLoadState('not-found');
          return;
        }
        if (!resArena.ok) throw new Error('Falha ao buscar arena');
        const [resPlanos, resFaturas] = await Promise.all([
          fetch('/api/saas/planos', { signal }),
          fetch(`/api/saas/arenas/${arenaId}/faturas`, { signal }),
        ]);
        if (!resPlanos.ok || !resFaturas.ok) throw new Error('Falha ao carregar dados da arena');
        const [data, planos, invoices] = await Promise.all([resArena.json(), resPlanos.json(), resFaturas.json()]);
        if (signal.aborted) return;
        setArena(data);
        setPlanosSaaS(planos);
        setFaturas(invoices);
        setNome(data.nome || '');
        setEmail(data.email || '');
        setTelefone(data.telefone || '');
        setEndereco(data.endereco || '');
        setPlanoId(data.plano_id || 1);
        setDiaVencimento(data.dia_vencimento || 10);
        setLoadState('ready');
      } catch {
        if (!signal.aborted) setLoadState('error');
      }
    }
    void loadArena();
    return () => controller.abort();
  }, [arenaId, reload]);

  if (loadState === 'loading') {
    return <div role="status" className="p-8 text-center text-charcoal animate-pulse">Carregando detalhes da arena...</div>;
  }

  if (loadState === 'not-found') {
    return <ArenaDetailNotice title="Arena não encontrada" onBack={() => onNavigate('arenas')} />;
  }

  if (loadState === 'error' || !arena) {
    return (
      <ArenaDetailNotice title="Não foi possível carregar os detalhes da arena"
        onBack={() => onNavigate('arenas')} onRetry={fetchArenaDetails} />
    );
  }

  const cancelEdit = () => {
    setEditing(false);
    setNome(arena.nome || '');
    setEmail(arena.email || '');
    setTelefone(arena.telefone || '');
    setEndereco(arena.endereco || '');
    setPlanoId(arena.plano_id || 1);
    setDiaVencimento(arena.dia_vencimento || 10);
  };

  const handleSave = async () => {
    try {
      
      // Update details
      const resUpdate = await fetch(`/api/saas/arenas/${arenaId}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          nome,
          email,
          telefone,
          endereco,
          dia_vencimento: Number(diaVencimento),
          plano_id: Number(planoId)
        })
      });

      if (!resUpdate.ok) {
        const errData = await resUpdate.json();
        alert(errData.error || 'Erro ao salvar dados cadastrais');
        return;
      }

      setEditing(false);
      fetchArenaDetails();
    } catch (e) {
      console.error(e);
      alert('Erro de conexão ao salvar alterações.');
    }
  };

  const handleToggleStatus = async (password: string) => {
    try {
      const nextStatus = arena.status === 0 ? 1 : 0;
      const res = await fetch(`/api/saas/arenas/${arenaId}/status`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ status: nextStatus, senha: password })
      });

      if (res.ok) {
        setBlockOpen(false);
        fetchArenaDetails();
      } else {
        alert('Falha ao alterar status da arena (senha incorreta?).');
      }
    } catch (e) {
      console.error(e);
      alert('Erro de conexão ao salvar alterações.');
    }
  };

  const handleDelete = async (password: string) => {
    try {
      const res = await fetch(`/api/saas/arenas/${arenaId}`, {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ senha_master: password })
      });

      if (res.ok) {
        setDeleteOpen(false);
        onNavigate('arenas');
      } else {
        alert('Falha ao excluir arena (senha incorreta?)');
      }
    } catch (e) {
      console.error(e);
    }
  };

  const statusLabel = arena.status === 1 ? 'Ativa' : arena.status === 0 ? 'Bloqueada' : 'Excluída';
  const statusBadgeType = arena.status === 1 ? 'ativa' : 'bloqueada';

  // Get Admin Responsável from the administradores list returned by API
  const adminResponsavel = arena.administradores && arena.administradores.length > 0 
    ? arena.administradores[0].name
    : 'Nenhum administrador associado';

  return (
    <div>
      <button onClick={() => onNavigate('arenas')} className="inline-flex items-center gap-1 text-sm text-muted hover:text-charcoal mb-3 transition-colors">
        <ArrowLeft size={14} /> Voltar para arenas
      </button>

      <PageHeader
        title={arena.nome}
        description={`Cadastrada em ${formatDate(arena.criado_em)}`}
        actions={
          <>
            <Badge status={statusBadgeType}>{statusLabel}</Badge>
            <Badge status="neutral">Plano {arena.plano_nome || 'Basic'}</Badge>
            {arena.gateway_conectado ? (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', background: '#dcfce7', color: '#15803d', padding: '3px 10px', borderRadius: '12px', fontSize: '12px', fontWeight: 600 }}>
                ✅ MP Conectado
              </span>
            ) : (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', background: '#fef3c7', color: '#b45309', padding: '3px 10px', borderRadius: '12px', fontSize: '12px', fontWeight: 600 }}>
                ⚠️ MP Pendente
              </span>
            )}
            <Button variant="secondary" onClick={() => {
              if (editing) {
                cancelEdit();
              } else {
                setEditing(true);
              }
            }}><Pencil size={14} /> {editing ? 'Cancelar' : 'Editar'}</Button>
            
            {arena.status === 0 ? (
              <Button variant="primary" onClick={() => setBlockOpen(true)}><CheckCircle size={14} /> Desbloquear</Button>
            ) : (
              <Button variant="warning" onClick={() => setBlockOpen(true)}><Ban size={14} /> Bloquear</Button>
            )}
            <Button variant="danger" onClick={() => setDeleteOpen(true)}><Trash2 size={14} /> Excluir</Button>
          </>
        }
      />

      {/* Inspection warning */}
      <div className="flex items-start gap-2.5 px-4 py-3 mb-5 rounded-xl bg-warning-soft border border-warning/20 text-sm">
        <ShieldAlert size={16} className="text-warning shrink-0 mt-0.5" />
        <div>
          <span className="font-medium text-warning">Modo inspeção ativo.</span>{' '}
          <span className="text-charcoal/80">Toda visualização desta arena pelo master fica registrada nos logs de auditoria da plataforma.</span>
        </div>
      </div>

      {arena.bloqueio && (
        <Card className="p-5 mb-4 max-w-2xl">
          <h3 className="font-semibold text-sm">Motivo do bloqueio</h3>
          <p className="mt-1 text-sm">{blockReasons[arena.bloqueio.motivo]}</p>
          <p className="mt-1 text-xs text-muted">
            {arena.bloqueio.registrado_em ? formatDateTime(arena.bloqueio.registrado_em) : 'Horário não registrado'}
            {' · '}{arena.bloqueio.responsavel || 'Responsável não registrado'}
          </p>
          {arena.bloqueio.faturas.length > 0 && (
            <ul className="mt-3 text-sm space-y-1">
              {arena.bloqueio.faturas.map(fatura => (
                <li key={fatura.id}>Fatura #{fatura.id} · {formatBRL(fatura.valor)} · {fatura.status} · vence em {formatDate(fatura.data_vencimento)}</li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {/* Tabs */}
      <div className="flex gap-1 mb-4 border-b border-border-passive overflow-x-auto">
        {TABS.map((t) => {
          const Icon = t.icon;
          return (
            <button key={t.id} onClick={() => setTab(t.id)}
              className={`flex items-center gap-1.5 px-3.5 py-2.5 text-sm font-medium border-b-2 -mb-px transition-colors whitespace-nowrap ${
                tab === t.id ? 'border-charcoal text-charcoal' : 'border-transparent text-muted hover:text-charcoal'
              }`}>
              <Icon size={15} /> {t.label}
            </button>
          );
        })}
      </div>

      {/* Tab content */}
      {arena.ativacao_responsavel && (
        <ArenaInviteCard key={`convite-${arena.id}`} arenaId={arena.id} invitation={arena.ativacao_responsavel} hidden={tab !== 'dados'}
          onUpdate={(invitation) => setArena((current) => current?.id === arena.id
            ? { ...current, ativacao_responsavel: invitation } : current)} />
      )}
      {tab === 'dados' && <ArenaClosureCard key={`encerramento-${arena.id}`} arena={arena} />}
      {tab === 'dados' && (
        <ArenaTabDados
          arena={arena}
          nome={nome}
          setNome={setNome}
          email={email}
          setEmail={setEmail}
          telefone={telefone}
          setTelefone={setTelefone}
          endereco={endereco}
          setEndereco={setEndereco}
          planoId={planoId}
          setPlanoId={setPlanoId}
          diaVencimento={diaVencimento}
          setDiaVencimento={setDiaVencimento}
          planosSaaS={planosSaaS}
          editing={editing}
          setEditing={setEditing}
          adminResponsavel={adminResponsavel}
          onSave={handleSave}
          onCancelEdit={cancelEdit}
        />
      )}

      {tab === 'financeiro' && (
        <ArenaTabFinanceiro arena={arena} faturas={faturas} />
      )}

      {tab === 'usuarios' && (
        <ArenaTabUsuarios usuarios={arena.usuarios} />
      )}

      {tab === 'logs' && (
        <ArenaTabLogs logs={arena.logs} />
      )}

      <ConfirmModal open={blockOpen} onClose={() => setBlockOpen(false)} onConfirm={handleToggleStatus}
        title={arena.status === 0 ? 'Desbloquear arena?' : 'Bloquear arena?'}
        destructive={arena.status !== 0}
        confirmLabel={arena.status === 0 ? 'Desbloquear' : 'Bloquear'}
        requirePassword
        message={arena.status === 0
          ? `Os usuários de "${arena.nome}" voltam a ter acesso ao painel.`
          : `Bloquear "${arena.nome}" impede o acesso de todos os seus usuários até o desbloqueio.`}
      />
      <ConfirmModal open={deleteOpen} onClose={() => setDeleteOpen(false)} onConfirm={handleDelete}
        title="Excluir arena" destructive requirePassword confirmLabel="Excluir"
        message={<>Exclusão lógica de <strong>{arena.nome}</strong>. Os dados são preservados; a arena deixa de aparecer na plataforma.</>}
      />
    </div>
  );
}
