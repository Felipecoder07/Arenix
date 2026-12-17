import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Button, Card, Field, Input, Modal, Select } from '../../components/ui';
import { apiFetch, clearLocalSession, logout } from '../../utils/apiFetch';
import { ClosureBlockers, type ClosureBlocker } from '../../components/admin/ClosureBlockers';
import { safeStorage } from '../../utils/safeStorage';

type Arena = { id: number; nome: string };
type Ownership = Arena & { estado: string; candidatos: Arena[] };
type Blocker = { arena_id: number; arena: string; tipo: string; detalhes?: ClosureBlocker[] };
type Transfer = { id: string; titular_id: number; destinatario: string; arena: string };
type Account = { usuario_id: number; equipe: Arena | null; titularidades: Ownership[]; vinculos_cliente: Arena[];
  impedimentos: Blocker[]; transferencias: Transfer[]; pode_excluir: boolean; revisao: string };
type Action = { title: string; endpoint: string; payload: object; deletion?: boolean };
const transferLabels = { aceitar: 'Aceitar titularidade', recusar: 'Recusar titularidade', cancelar: 'Cancelar solicitação' };

const path = '/api/auth/conta';

export function StaffAccount() {
  const [account, setAccount] = useState<Account | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [proof, setProof] = useState('');
  const [candidate, setCandidate] = useState<Record<number, string>>({});
  const [action, setAction] = useState<Action | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [deleted, setDeleted] = useState(false);
  const [notice, setNotice] = useState('');

  async function load() {
    const response = await apiFetch(path, { cache: 'no-store' });
    if (response.status === 401 || response.status === 403) { setAccount(null); return; }
    if (!response.ok) throw new Error('Não foi possível consultar sua conta.');
    setAccount(await response.json());
  }

  useEffect(() => { void load().catch(failure => setError(failure.message)).finally(() => setLoading(false)); }, []);

  async function post(endpoint: string, body: object) {
    const response = await apiFetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Não foi possível concluir a operação.');
    return result;
  }

  async function signIn(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try { await post(`${path}/sessao`, { email, senha: password }); await load(); }
    catch (failure) { setError((failure as Error).message); }
    finally { setPassword(''); setBusy(false); }
  }

  function prompt(next: Action) {
    setProof('');
    setError('');
    setAction(next);
  }

  async function confirm(event: FormEvent) {
    event.preventDefault();
    if (!action || !proof || busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await post(action.endpoint, { ...action.payload, senha_atual: proof });
      if (action.deletion) {
        clearLocalSession();
        try {
          safeStorage.removeItem('arena_nome');
          safeStorage.setItem('cm:account-removed', String(Date.now()));
        } catch { /* The server already revoked sessions when local storage is unavailable. */ }
        window.dispatchEvent(new Event('cm:session-expired'));
        setDeleted(true);
        setAccount(null);
      } else if (result.novo_login) {
        await logout();
        setAccount(null);
        setNotice('Titularidade aceita. Entre novamente para acessar como administrador.');
      } else setAccount(result);
      setAction(null);
    } catch (failure) {
      setError((failure as Error).message);
      await load().catch(() => {});
    } finally { setProof(''); setBusy(false); }
  }

  return <main className="min-h-screen bg-cream px-4 py-10 text-charcoal">
    <Card className="mx-auto max-w-2xl space-y-5 p-5 md:p-8">
      <h1 className="text-2xl font-semibold">Minha conta</h1>
      {loading ? <p role="status">Consultando sua conta…</p> : deleted ? <>
        <p role="status">Sua conta foi excluída e suas sessões foram encerradas.</p><Link className="underline" to="/login">Ir para entrar</Link>
      </> : !account ? <form onSubmit={signIn} className="space-y-4">
        <p>Entre para administrar sua conta pessoal.</p>
        {notice && <p role="status">{notice}</p>}
        {error && <p role="alert" className="text-red-700">{error}</p>}
        <Field label="E-mail"><Input type="email" autoComplete="username" value={email} onChange={event => setEmail(event.target.value)} required /></Field>
        <Field label="Senha"><Input type="password" autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} required /></Field>
        <Button type="submit" disabled={busy}>Entrar em Minha conta</Button>
        <Link className="ml-3 underline" to="/esqueci-senha">Recuperar senha</Link>
      </form> : <>
        <p>{account.equipe ? `Vínculo de equipe: ${account.equipe.nome}.` : 'Sua conta está sem vínculo de equipe.'}</p>
        {account.vinculos_cliente.length > 0 && <p>Vínculos de cliente: {account.vinculos_cliente.map(item => item.nome).join(', ')}.</p>}
        <section className="space-y-3 border-t border-border-passive pt-4">
          <h2 className="text-lg font-semibold">Titularidade de arenas</h2>
          {account.titularidades.map(arena => <div key={arena.id} className="space-y-2">
            <p className="font-medium">{arena.nome}</p>
            {arena.estado === 'ativa' && arena.candidatos.length > 0 && <>
              <Field label={`Novo titular de ${arena.nome}`}><Select value={candidate[arena.id] || ''}
                onChange={event => setCandidate({ ...candidate, [arena.id]: event.target.value })}>
                <option value="">Selecione um administrador ou gerente</option>
                {arena.candidatos.map(member => <option key={member.id} value={member.id}>{member.nome}</option>)}
              </Select></Field>
              <Button type="button" variant="secondary" disabled={!candidate[arena.id]} onClick={() => prompt({ title: 'Solicitar transferência',
                endpoint: `${path}/titularidade`, payload: { arena_id: arena.id, destinatario_id: Number(candidate[arena.id]) } })}>Solicitar transferência</Button>
            </>}
            {arena.estado === 'ativa' && !arena.candidatos.length && <p>Convide um administrador ou gerente elegível para transferir a titularidade.</p>}
          </div>)}
          {account.transferencias.map(item => <div key={item.id} className="space-y-2">
            <p>{item.arena} · {item.titular_id === account.usuario_id ? `Aguardando aceite de ${item.destinatario}` : 'Você recebeu uma solicitação de titularidade'}</p>
            {(item.titular_id === account.usuario_id ? ['cancelar'] as const : ['aceitar', 'recusar'] as const).map(choice => {
              const label = transferLabels[choice];
              return <Button key={choice} type="button" variant="secondary" onClick={() => prompt({ title: label,
                endpoint: `${path}/titularidade/${item.id}`, payload: { acao: choice } })}>{label}</Button>;
            })}
          </div>)}
        </section>
        <section className="space-y-3 border-t border-border-passive pt-4">
          <h2 className="text-lg font-semibold">Excluir minha conta</h2>
          <p>A exclusão encerra suas sessões e remove seus vínculos pessoais. Registros da operação que precisam ser mantidos continuam no histórico.</p>
          {account.impedimentos.map(item => <div key={`${item.tipo}-${item.arena_id}`} className="rounded-xl bg-[#f7f2ea] p-3">
            <p className="font-semibold">{item.arena}</p>
            {item.tipo === 'transferir_ou_encerrar' && <p>Transfira a titularidade ou conclua o encerramento da arena. <Link className="underline" to="/admin/configuracoes?tab=arena">Abrir configurações</Link></p>}
            {item.tipo === 'titularidade_nao_verificada' && <p>Solicite ao suporte a verificação da titularidade desta arena.</p>}
            {item.tipo === 'remocao_legada' && <p>A remoção anterior da arena precisa ser conferida pelo suporte antes de excluir a conta.</p>}
            {item.tipo === 'encerramento_em_andamento' && <><ClosureBlockers items={item.detalhes || []} />
              <Link className="underline" to="/admin/assinatura">Acompanhar encerramento</Link></>}
          </div>)}
          {error && !action && <p role="alert" className="text-red-700">{error}</p>}
          <Button type="button" variant="danger" disabled={!account.pode_excluir} onClick={() => prompt({ title: 'Excluir minha conta',
            endpoint: `${path}/exclusao`, payload: { revisao: account.revisao }, deletion: true })}>Excluir minha conta</Button>
          <Button type="button" variant="ghost" onClick={() => { setError(''); void load().catch(failure => setError(failure.message)); }}>Atualizar situação</Button>
        </section>
        <div className="flex gap-4"><Link className="underline" to="/admin/dashboard">Voltar ao painel</Link>
          <button className="underline" type="button" onClick={() => { void logout().then(() => setAccount(null)).catch(failure => setError(failure.message)); }}>Sair</button></div>
      </>}
    </Card>
    <Modal open={!!action} title={action?.title || 'Confirmar ação'} onClose={() => { if (!busy) { setAction(null); setProof(''); } }} size="sm">
      <form onSubmit={confirm} className="space-y-4">
        {action?.deletion && <p>Após confirmar, você perderá o acesso a esta conta.</p>}
        {error && <p role="alert" className="text-red-700">{error}</p>}
        <Field label="Senha atual"><Input type="password" autoComplete="current-password" value={proof} onChange={event => setProof(event.target.value)} /></Field>
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" disabled={busy} onClick={() => { setAction(null); setProof(''); }}>Voltar</Button>
          <Button type="submit" variant={action?.deletion ? 'danger' : 'primary'} disabled={!proof || busy}>Confirmar</Button></div>
      </form>
    </Modal>
  </main>;
}
