import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Link, MemoryRouter } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';
import { MasterArenaDetalhe } from '../src/screens/MasterArenaDetalhe';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const pending = { status: 'pendente', ultimo_envio_em: null, resultado_envio: null, pode_reenviar: true };
const failed = { ...pending, ultimo_envio_em: 10, resultado_envio: 'falhou' };
const accepted = { ...pending, ultimo_envio_em: 20, resultado_envio: 'aceito' };
const sendingInvitation = { ...pending, ultimo_envio_em: 30, resultado_envio: 'enviando', pode_reenviar: false };
const arenaWithInvitation = (invitation = pending, id = 1) => ({
  id, nome: `Arena ${id}`, email: `arena${id}@example.test`, telefone: '', endereco: '', plano_id: 1,
  plano_nome: 'Basic', dia_vencimento: 17, status: 1, quadras: 1, usuarios: [], administradores: [], logs: [],
  ativacao_responsavel: invitation,
});
const responseFor = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body });
const oneInvitation = () => expect(screen.getAllByRole('heading', { name: 'Ativação do responsável' })).toHaveLength(1);

function renderArena() {
  render(<MemoryRouter initialEntries={['/?id=1']}>
    <Link to="/?id=1">Abrir arena 1</Link>
    <Link to="/?id=2">Abrir arena 2</Link>
    <MasterArenaDetalhe onNavigate={() => {}} />
  </MemoryRouter>);
}

test.each([true, false])('salva dados e plano em uma requisição; sucesso=%s', async success => {
  const alert = vi.spyOn(window, 'alert').mockImplementation(() => {});
  const writes: Array<{ url: string; body: Record<string, unknown> }> = [];
  const arena = { id: 1, nome: 'Arena A', email: 'a@example.test', telefone: '', endereco: '', plano_id: 1,
    plano_nome: 'Basic', dia_vencimento: 17, status: 1, quadras: 1, usuarios: [], administradores: [], logs: [] };
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
    const url = String(input);
    if (options?.method === 'PUT' || options?.method === 'PATCH') {
      writes.push({ url, body: JSON.parse(String(options.body)) });
      return { ok: success, json: async () => ({ error: 'Plano excede o limite.' }) };
    }
    const body = url.endsWith('/planos') ? [
      { id: 1, nome: 'Basic', valor_mensal: 100 }, { id: 2, nome: 'Pro', valor_mensal: 200 }
    ] : url.endsWith('/faturas') ? [] : arena;
    return { ok: true, json: async () => body };
  }));
  render(<MemoryRouter initialEntries={['/?id=1']}><MasterArenaDetalhe onNavigate={() => {}} /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: 'Editar' }));
  fireEvent.change(screen.getByDisplayValue('Arena A'), { target: { value: 'Novo nome' } });
  fireEvent.change(screen.getByRole('combobox'), { target: { value: '2' } });
  fireEvent.click(screen.getByRole('button', { name: 'Salvar alterações' }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({ url: '/api/saas/arenas/1', body: { nome: 'Novo nome', plano_id: 2, dia_vencimento: 17 } });
  if (!success) {
    await waitFor(() => expect(alert).toHaveBeenCalledWith('Plano excede o limite.'));
    expect(screen.getByRole('button', { name: 'Salvar alterações' })).toBeInTheDocument();
    expect(screen.getByDisplayValue('Novo nome')).toBeInTheDocument();
  } else {
    await screen.findByRole('button', { name: 'Editar' });
  }
  expect(writes).toHaveLength(1);
});

test('mostra a falha do convite e confirma o reenvio na mesma arena sem repetir a solicitação em curso', async () => {
  const arena = arenaWithInvitation(accepted);
  let finishResend!: (response: { ok: boolean; status: number; json: () => Promise<unknown> }) => void;
  const resendResponse = new Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>(resolve => { finishResend = resolve; });
  const writes: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
    const url = String(input);
    if (options?.method === 'POST') {
      writes.push(url);
      if (writes.length === 1) {
        return { ok: false, status: 503, json: async () => ({ error: 'Falha no envio do convite.', ativacao_responsavel: failed }) };
      }
      return resendResponse;
    }
    return { ok: true, json: async () => (url.endsWith('/planos') || url.endsWith('/faturas') ? [] : arena) };
  }));

  renderArena();
  const invite = await screen.findByRole('button', { name: 'Reenviar convite' });
  oneInvitation();
  expect(screen.getAllByRole('heading', { name: 'Encerramento da arena' })).toHaveLength(1);
  fireEvent.click(invite);
  expect(await screen.findByRole('alert')).toHaveTextContent('Falha no envio do convite.');
  expect(screen.getByText('Falha no envio')).toBeInTheDocument();
  expect(screen.queryByText('Aceito pelo serviço de e-mail')).not.toBeInTheDocument();
  oneInvitation();

  fireEvent.click(screen.getByRole('button', { name: 'Reenviar convite' }));
  const sending = screen.getByRole('button', { name: 'Enviando…' });
  expect(sending).toBeDisabled();
  fireEvent.click(sending);
  finishResend({ ok: true, status: 200, json: async () => ({ ativacao_responsavel: { ...accepted, ultimo_envio_em: 40 } }) });

  expect(await screen.findByText('Aceito pelo serviço de e-mail')).toBeInTheDocument();
  expect(screen.getByText('Ativação pendente')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.queryByText('Falha no envio')).not.toBeInTheDocument();
  oneInvitation();
  expect(writes).toEqual(['/api/saas/arenas/1/convite/reenvio', '/api/saas/arenas/1/convite/reenvio']);
});

test.each(['resposta perdida', 'conflito de envio'])('consulta o estado da arena em caso de %s antes de permitir outro envio', async failure => {
  const lost = failure === 'resposta perdida';
  let posts = 0;
  let reads = 0;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
    if (options?.method === 'POST') {
      posts++;
      if (lost) throw new TypeError('Falha de rede simulada');
      return responseFor({ error: 'Já existe um envio de convite em andamento.' }, 409);
    }
    if (String(input) !== '/api/saas/arenas/1') return responseFor([]);
    const state = [accepted, lost ? accepted : sendingInvitation, { ...accepted, ultimo_envio_em: 40 }][reads++];
    return responseFor(arenaWithInvitation(state));
  }));

  renderArena();
  fireEvent.click(await screen.findByRole('button', { name: 'Reenviar convite' }));
  const check = await screen.findByRole('button', { name: 'Consultar estado do convite' });
  await waitFor(() => expect(check).toBeEnabled());
  expect(screen.getByRole('alert')).toHaveTextContent(lost ? 'Não foi possível confirmar' : 'Já existe um envio');
  expect(screen.getByText(lost ? 'Envio sem confirmação' : 'Envio em andamento', { exact: true })).toBeInTheDocument();
  expect(screen.queryByText('Aceito pelo serviço de e-mail')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Reenviar convite' })).not.toBeInTheDocument();
  oneInvitation();
  expect(reads).toBe(2);
  expect(posts).toBe(1);

  fireEvent.click(check);
  expect(await screen.findByText('Aceito pelo serviço de e-mail')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Reenviar convite' })).toBeEnabled();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(reads).toBe(3);
  expect(posts).toBe(1);
  oneInvitation();
});

test('exibe envio incerto sob o mesmo cartão e aguarda decisão do Master', async () => {
  let posts = 0;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
    if (options?.method === 'POST') {
      posts++;
      return responseFor({ error: 'Envio sem confirmação. Confira com o responsável antes de reenviar.',
        ativacao_responsavel: { ...pending, ultimo_envio_em: 30, resultado_envio: 'incerto' } }, 503);
    }
    return responseFor(String(input) === '/api/saas/arenas/1' ? arenaWithInvitation(accepted) : []);
  }));
  renderArena();
  fireEvent.click(await screen.findByRole('button', { name: 'Reenviar convite' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Envio sem confirmação. Confira com o responsável');
  expect(screen.getByText('Envio sem confirmação', { exact: true })).toBeInTheDocument();
  expect(screen.queryByText('Falha no envio')).not.toBeInTheDocument();
  expect(screen.queryByText('Aceito pelo serviço de e-mail')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Reenviar convite' })).toBeEnabled();
  expect(posts).toBe(1);
  oneInvitation();
});

test('ignora a resposta tardia da arena anterior e consulta o estado ao voltar', async () => {
  let finishPost!: (response: ReturnType<typeof responseFor>) => void;
  const post = new Promise<ReturnType<typeof responseFor>>(resolve => { finishPost = resolve; });
  let postSignal: AbortSignal | null | undefined;
  let arenaA = pending;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
    if (options?.method === 'POST') {
      postSignal = options.signal;
      return post;
    }
    if (String(input) === '/api/saas/arenas/1') return responseFor(arenaWithInvitation(arenaA));
    if (String(input) === '/api/saas/arenas/2') return responseFor(arenaWithInvitation({ ...pending, status: 'desconhecido', pode_reenviar: false }, 2));
    return responseFor([]);
  }));
  renderArena();
  fireEvent.click(await screen.findByRole('button', { name: 'Reenviar convite' }));
  await screen.findByRole('button', { name: 'Enviando…' });
  fireEvent.click(screen.getByRole('link', { name: 'Abrir arena 2' }));
  await screen.findByText('Responsável não identificado', { exact: true });
  expect(postSignal?.aborted).toBe(true);
  oneInvitation();
  expect(screen.queryByRole('button', { name: 'Reenviar convite' })).not.toBeInTheDocument();
  await act(async () => {
    arenaA = accepted;
    finishPost(responseFor({ ativacao_responsavel: failed }, 503));
  });
  expect(screen.getByText('Responsável não identificado')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('link', { name: 'Abrir arena 1' }));
  expect(await screen.findByText('Aceito pelo serviço de e-mail')).toBeInTheDocument();
  expect(screen.queryByText('Falha no envio')).not.toBeInTheDocument();
  oneInvitation();
});
