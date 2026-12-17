import { fireEvent, render, screen, cleanup, within, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { AdminAssinatura } from '../src/screens/admin/AdminAssinatura';

vi.mock('react-router-dom', () => ({ useOutletContext: () => ({}) }));
vi.mock('../src/components/ArenaPortalButton', () => ({ ArenaPortalButton: () => null }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

test('mostra a vigência e as faturas antes de confirmar o cancelamento', async () => {
  localStorage.setItem('courtmanager_user', JSON.stringify({ perfil: 'Administrador' }));
  const submit = vi.fn();
  let cancelled = false;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/cancelamento')) {
      if (init?.method === 'POST') {
        submit(JSON.parse(String(init.body)));
        cancelled = true;
      }
      return Response.json({
        encerra_em: '2030-01-17', efeito_imediato: false, cancelada_em: null,
        faturas_a_cancelar: [{ id: 7, valor: 49.99, data_vencimento: '2030-01-17' }],
        faturas_em_aberto: [], troca_agendada: false, revisao: 'oferta-de-teste',
      });
    }
    return Response.json(url.endsWith('/plano') ? {
      arena_id: 1, arena_nome: 'Arena', arena_status: 1, dia_vencimento: 17, trial_expira_em: null,
      assinatura_encerra_em: cancelled ? '2030-01-17' : null,
      plano: { id: 1, nome: 'Inicial', valor_mensal: 50, max_quadras: 2, max_usuarios: 3 },
      uso: { quadras_usadas: 1, usuarios_usados: 1 }, fatura_atual: null,
    } : []);
  }));
  try {
    render(<AdminAssinatura />);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancelar assinatura' }));
    const modal = within(screen.getByRole('dialog'));
    await modal.findByText('Faturas que serão canceladas');
    expect(modal.getByText(/#7.*49,99/)).toBeInTheDocument();
    expect(modal.getByRole('button', { name: 'Confirmar cancelamento' })).toBeDisabled();
    fireEvent.change(modal.getByLabelText('Senha atual'), { target: { value: 'SenhaFixture' } });
    fireEvent.click(modal.getByRole('button', { name: 'Confirmar cancelamento' }));
    expect(await screen.findByText('Renovação cancelada')).toBeInTheDocument();
    expect(submit).toHaveBeenCalledExactlyOnceWith({ senha_atual: 'SenhaFixture', revisao: 'oferta-de-teste' });
    expect(screen.queryByRole('button', { name: 'Trocar plano' })).not.toBeInTheDocument();
  } finally {
    localStorage.removeItem('courtmanager_user');
  }
});

test.each([
  { total: 14, remaining: 14, active: true, expected: 0 },
  { total: 14, remaining: 7, active: true, expected: 50 },
  { total: 21, remaining: 14, active: true, expected: 33 },
  { total: 30, remaining: 30, active: true, expected: 0 },
  { total: null, remaining: 7, active: true, expected: null },
  { total: 14, remaining: 0, active: false, expected: null },
])('barra do trial com $remaining dias restantes de $total', async ({ total, remaining, active, expected }) => {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => Response.json(String(input).endsWith('/plano') ? {
    arena_id: 1, arena_nome: 'Arena', arena_status: 1, dia_vencimento: 17,
    em_trial: active, trial_expira_em: '2030-01-17', proximo_vencimento: '2030-02-17',
    dias_restantes_trial: remaining, dias_totais_trial: total, ciclo_cobranca: 'mensal',
    plano: { id: 1, nome: 'Inicial', valor_mensal: 50, max_quadras: 2, max_usuarios: 3 },
    uso: { quadras_usadas: 1, usuarios_usados: 1 }, fatura_atual: null,
  } : [])));
  render(<AdminAssinatura />);

  if (active) {
    await screen.findByText(new RegExp(`TRIAL ATIVO.*${remaining} DIAS RESTANTES`, 'i'));
    expect(screen.getByText('17/01/2030')).toBeInTheDocument();
  } else {
    await screen.findByRole('button', { name: /Trocar plano/ });
    expect(screen.queryByText(/TRIAL ATIVO/i)).not.toBeInTheDocument();
  }
  if (expected === null) {
    expect(screen.queryByRole('progressbar', { name: 'Trial consumido' })).not.toBeInTheDocument();
  } else {
    expect(screen.getByRole('progressbar', { name: 'Trial consumido' })).toHaveAttribute('aria-valuenow', String(expected));
    expect(screen.getByText(`${expected}%`, { selector: '[data-pencil-name="Valor Trial Progresso"]' })).toBeInTheDocument();
  }
});

test('falha no catálogo impede contratação e nova tentativa usa os dados reais', async () => {
  let failed = true;
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith('/planos-disponiveis')) return {
      ok: !failed,
      json: async () => [{ id: 42, nome: 'Plano Servidor', valor_mensal: 123, valor_anual: 101, max_quadras: 7, max_usuarios: 9 }],
    };
    if (url.endsWith('/prever-troca')) return { ok: true, json: async () => ({
      tipo: 'integral', valor_centavos: 121200, recorrencia_centavos: 121200, credito_centavos: 0,
      inicio: '2026-12-14', fim: '2027-12-14',
    }) };
    return { ok: true, json: async () => url.endsWith('/plano') ? {
      arena_id: 1, arena_nome: 'Arena', arena_status: 1, dia_vencimento: 10,
      trial_expira_em: null, em_trial: false, ciclo_cobranca: 'mensal',
      plano: { id: 1, nome: 'Inicial', valor_mensal: 50, max_quadras: 2, max_usuarios: 3 },
      uso: { quadras_usadas: 1, usuarios_usados: 1 }, fatura_atual: null,
    } : [] };
  });
  vi.stubGlobal('fetch', fetchMock);
  render(<AdminAssinatura />);
  fireEvent.click(await screen.findByRole('button', { name: /Trocar plano/ }));
  await screen.findByRole('alert');
  expect(screen.queryByText('Basic')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Selecionar plano' })).not.toBeInTheDocument();
  expect(screen.queryByText(/ATIVAÇÃO IMEDIATA/)).not.toBeInTheDocument();
  failed = false;
  fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));
  await screen.findByText('Plano Servidor');
  expect(screen.getByText('Até 7 quadras')).toBeInTheDocument();
  expect(screen.getByText('Até 9 usuários')).toBeInTheDocument();
  expect(screen.queryByText('-20%')).not.toBeInTheDocument();
  expect(fetchMock.mock.calls.every(([url]) => !String(url).includes('solicitar-upgrade'))).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Anual 12 meses' }));
  fireEvent.click(screen.getByRole('button', { name: 'Selecionar plano' }));
  const confirmation = within(screen.getByRole('region', { name: 'Confirmar troca de plano' }));
  expect(confirmation.getByText(/Plano atual: Inicial/)).toBeInTheDocument();
  expect(confirmation.getByText(/Plano escolhido: Plano Servidor/)).toBeInTheDocument();
  expect(await confirmation.findByText(/Total do Pix/)).toHaveTextContent('1.212,00');
  expect(confirmation.getByText(/após a confirmação do pagamento/)).toBeInTheDocument();
  expect(fetchMock.mock.calls.every(([url]) => !String(url).includes('solicitar-upgrade'))).toBe(true);
});

test('confirma o total em centavos e atualiza limites somente após o pagamento', async () => {
  let paid = false;
  const post = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    let body: unknown = [];
    if (url.endsWith('/plano')) body = {
      arena_id: 1, arena_nome: 'Arena', arena_status: 1, dia_vencimento: 10,
      trial_expira_em: null, em_trial: false, ciclo_cobranca: 'mensal',
      plano: { id: paid ? 2 : 1, nome: paid ? 'Maior' : 'Inicial', valor_mensal: paid ? 123 : 50, max_quadras: paid ? 7 : 2, max_usuarios: paid ? 9 : 3 },
      uso: { quadras_usadas: 1, usuarios_usados: 1 }, fatura_atual: null,
    };
    if (url.endsWith('/planos-disponiveis')) body = [{ id: 2, nome: 'Maior', valor_mensal: 123, valor_anual: 101, max_quadras: 7, max_usuarios: 9 }];
    if (url.endsWith('/prever-troca')) body = {
      tipo: 'proporcional', valor_centavos: 3650, recorrencia_centavos: 12300, credito_centavos: 0,
      inicio: '2026-12-14', fim: '2026-12-29',
    };
    if (url.endsWith('/solicitar-upgrade')) {
      post(JSON.parse(String(init?.body)));
      body = { fatura_id: 5, valor: 36.5, plano_nome: 'Maior', pix: { gateway_ref: '123', copia_cola: 'pix', expira_em: '2099-01-01' } };
    }
    if (url.includes('/status-pagamento/')) { paid = true; body = { pago: true }; }
    return { ok: true, json: async () => body };
  }));
  render(<AdminAssinatura />);
  fireEvent.click(await screen.findByRole('button', { name: /Trocar plano/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Selecionar plano' }));
  expect(post).not.toHaveBeenCalled();
  await screen.findByText(/Diferença proporcional até/);
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar e gerar Pix' }));
  await waitFor(() => expect(post).toHaveBeenCalledWith({
    plano_id: 2, ciclo: 'mensal', momento: 'agora', valor_confirmado_centavos: 3650,
    inicio_confirmado: '2026-12-14', tipo_confirmado: 'proporcional',
  }));
  await screen.findByText('Plano Inicial');
  await screen.findByText('Pagamento Confirmado!', {}, { timeout: 6000 });
  await screen.findByText('Plano Maior');
});
