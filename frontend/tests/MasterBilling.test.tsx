import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { MasterFinanceiro } from '../src/screens/MasterFinanceiro';
import { formatDate } from '../src/data/mock';

vi.mock('../src/components/MasterRevenueChart', () => ({ MasterRevenueChart: () => null }));
afterEach(() => vi.unstubAllGlobals());

test('data de calendário mantém o dia e preserva meses curtos', () => {
  expect(formatDate('2026-10-10')).toBe('10/10/2026');
  expect(formatDate('2032-02-29')).toBe('29/02/2032');
  expect(formatDate(undefined)).toBe('—');
});

test('Financeiro usa tolerância e data do servidor para aviso e destaque', async () => {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const body = url.endsWith('/configuracoes') ? { dias_tolerancia_bloqueio: 2, data_faturamento: '2030-01-10' }
      : url.endsWith('/faturas') ? [
        { id: 1, arena_nome: 'No limite', plano_nome: 'Pro', valor: 100, status: 'Atrasada', data_vencimento: '2030-01-08' },
        { id: 2, arena_nome: 'Além do limite', plano_nome: 'Pro', valor: 100, status: 'Atrasada', data_vencimento: '2030-01-07' }
      ] : url.endsWith('/planos') ? [] : {};
    return { ok: true, json: async () => body };
  }));
  render(<MasterFinanceiro />);
  await screen.findByText('mais de 2 dias');
  expect(screen.getByRole('button', { name: /Ver faturas para pagamento/ })).toBeInTheDocument();
  expect(screen.getByText('No limite').closest('tr')).not.toHaveClass('bg-danger-soft/40');
  expect(screen.getByText('Além do limite').closest('tr')).toHaveClass('bg-danger-soft/40');
  expect(screen.getByText('08/01/2030')).toBeInTheDocument();
});

test('falha ao carregar política não apresenta prazo inventado', async () => {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => ({
    ok: !String(input).endsWith('/configuracoes'),
    json: async () => String(input).endsWith('/metrics') ? {} : [],
  })));
  render(<MasterFinanceiro />);
  await waitFor(() => expect(screen.queryByText('Carregando faturas...')).not.toBeInTheDocument());
  expect(screen.getByText(/Prazo de bloqueio indisponível/)).toBeInTheDocument();
});

test('Financeiro mantém a tela utilizável e recupera faturas após erro HTTP 500', async () => {
  let invoiceRequests = 0;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    switch (String(input)) {
      case '/api/saas/faturas':
        invoiceRequests++;
        if (invoiceRequests === 1) return { ok: false, status: 500, json: async () => ({ error: 'Erro interno' }) };
        return { ok: true, json: async () => [
          { id: 17, arena_nome: 'Arena recuperada', plano_nome: 'Pro', valor: 100, status: 'Pendente', data_vencimento: '2030-01-10' },
        ] };
      case '/api/saas/configuracoes':
        return { ok: true, json: async () => ({ dias_tolerancia_bloqueio: 2, data_faturamento: '2030-01-10' }) };
      case '/api/saas/metrics':
        return { ok: true, json: async () => ({ totalReceitaSaaS: 100 }) };
      default:
        return { ok: true, json: async () => [] };
    }
  }));

  render(<MasterFinanceiro />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível atualizar faturas.');
  expect(screen.getByText('mais de 2 dias')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));

  expect(await screen.findByText('Arena recuperada')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(invoiceRequests).toBe(2);
});

test('aplica desconto no rascunho, preserva preço ao cancelar e salva somente preços', async () => {
  let plan = { id: 2, nome: 'Pro', valor_mensal: 79.99, valor_anual: 69.99, max_quadras: 5, max_usuarios: 10 };
  const save = vi.fn((body: string) => { plan = { ...plan, ...JSON.parse(body) }; });
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'PUT') save(String(init.body));
    const body = url.endsWith('/planos') ? [plan]
      : url.endsWith('/configuracoes') ? { dias_tolerancia_bloqueio: 2, data_faturamento: '2030-01-10' }
      : url.endsWith('/metrics') ? { totalReceitaSaaS: 100 } : [];
    return Response.json(body);
  }));
  render(<MasterFinanceiro />);
  const openEditor = async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Editar' }));
    return within(screen.getByRole('dialog'));
  };
  let editor = await openEditor();
  const discount = () => editor.getByRole('textbox', { name: 'Calcular pelo desconto (%)' });
  const annual = () => editor.getByRole('textbox', { name: 'Valor por mês no plano anual (R$)' });
  const apply = () => fireEvent.click(editor.getByRole('button', { name: 'Aplicar desconto' }));
  fireEvent.change(discount(), { target: { value: '100' } });
  apply();
  expect(editor.getByRole('alert')).toBeVisible();
  expect(annual()).toHaveValue('69,99');
  fireEvent.change(discount(), { target: { value: '20' } });
  apply();
  expect(annual()).toHaveValue('63,99');
  expect(editor.getByText(/767,88/)).toBeVisible();
  expect(editor.getByText(/192,00.*20%/)).toBeVisible();
  fireEvent.click(editor.getByRole('button', { name: 'Cancelar' }));
  expect(save).not.toHaveBeenCalled();

  editor = await openEditor();
  expect(annual()).toHaveValue('69,99');
  fireEvent.change(discount(), { target: { value: '12,5' } });
  apply();
  expect(annual()).toHaveValue('69,99');
  fireEvent.change(annual(), { target: { value: '63,99' } });
  fireEvent.change(editor.getByRole('textbox', { name: 'Preço mensal (R$)' }), { target: { value: '89,99' } });
  expect(annual()).toHaveValue('63,99');
  expect(editor.getByText(/312,00.*28,8%/)).toBeVisible();
  fireEvent.click(editor.getByRole('button', { name: 'Salvar' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(JSON.parse(save.mock.calls[0][0])).toEqual({
    nome: 'Pro', valor_mensal: 89.99, valor_anual: 63.99, max_quadras: 5, max_usuarios: 10,
  });
});
