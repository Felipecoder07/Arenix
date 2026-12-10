import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';
import { Checkout } from '../src/screens/public/Checkout';

const statusUrl = '/api/auth/cadastro-comercial';
const terms = 'https://legal.example.test/termos';
const privacy = 'https://legal.example.test/privacidade';

afterEach(() => vi.unstubAllGlobals());

function mockCheckout(checkAvailability: () => Promise<Response>, loadPlans = async () => Response.json([])) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    switch (String(input)) {
      case statusUrl: return checkAvailability();
      case '/api/auth/planos': return loadPlans();
      default: throw new Error(`Requisição inesperada: ${String(input)}`);
    }
  });
  vi.stubGlobal('fetch', fetchMock);

  render(<MemoryRouter initialEntries={['/cadastro']}><Checkout /></MemoryRouter>);
  return fetchMock;
}

test('mantém o cadastro fechado enquanto consulta a disponibilidade e quando o servidor o fecha', async () => {
  let resolveStatus!: (response: Response) => void;
  const pendingAvailability = new Promise<Response>(resolve => { resolveStatus = resolve; });
  const fetchMock = mockCheckout(() => pendingAvailability);

  expect(screen.getByRole('status')).toHaveTextContent('Verificando a disponibilidade do cadastro…');
  expect(screen.queryByRole('button', { name: 'Criar conta e começar grátis' })).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Entrar' })).toHaveAttribute('href', '/login');
  expect(fetchMock).toHaveBeenCalledWith(statusUrl, expect.objectContaining({ cache: 'no-store' }));

  resolveStatus(Response.json({ habilitado: false, termos_url: terms, privacidade_url: privacy }));
  expect(await screen.findByText('O cadastro de novas arenas está fechado no momento.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Criar conta e começar grátis' })).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Entrar' })).toHaveAttribute('href', '/login');
});

test.each(['HTTP 503', 'resposta com URL inválida'])('recupera a disponibilidade e exibe os links retornados após %s', async failure => {
  const checkAvailability = vi.fn<() => Promise<Response>>()
    .mockResolvedValueOnce(failure === 'HTTP 503'
      ? Response.json({}, { status: 503 })
      : Response.json({ habilitado: true, termos_url: 'http://legal.example.test/termos', privacidade_url: privacy }))
    .mockResolvedValueOnce(Response.json({ habilitado: true, termos_url: terms, privacidade_url: privacy }));
  mockCheckout(checkAvailability);

  expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível verificar a disponibilidade do cadastro.');
  expect(screen.queryByRole('button', { name: 'Criar conta e começar grátis' })).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Entrar' })).toHaveAttribute('href', '/login');
  fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));

  expect(await screen.findByRole('button', { name: 'Criar conta e começar grátis' })).toBeEnabled();
  expect(screen.getByPlaceholderText('Ex: Arena Beach Prime')).toBeEnabled();
  expect(screen.getByRole('link', { name: 'Termos de Uso' })).toHaveAttribute('href', terms);
  expect(screen.getByRole('link', { name: 'Política de Privacidade' })).toHaveAttribute('href', privacy);
  expect(checkAvailability).toHaveBeenCalledTimes(2);
});

test('preserva o plano escolhido manualmente quando o catálogo chega depois', async () => {
  let resolvePlans!: (response: Response) => void;
  const pendingPlans = new Promise<Response>(resolve => { resolvePlans = resolve; });
  mockCheckout(async () => Response.json({ habilitado: true, termos_url: terms, privacidade_url: privacy }), () => pendingPlans);

  const basic = await screen.findByText('Basic', { exact: true });
  fireEvent.click(basic);
  expect(basic.closest('.cursor-pointer')).toHaveClass('bg-[#F1EDE6]');

  resolvePlans(Response.json([
    { id: 1, nome: 'Basic', max_quadras: 8, max_usuarios: 12, valor_mensal: 59.99 },
    { id: 2, nome: 'Pro', max_quadras: 10, max_usuarios: 10, valor_mensal: 79.99 },
  ]));
  await screen.findByText('Até 8 quadras — Até 12 usuários');
  expect(screen.getByText('Basic', { exact: true }).closest('.cursor-pointer')).toHaveClass('bg-[#F1EDE6]');
  expect(screen.getByText('Pro', { exact: true }).closest('.cursor-pointer')).not.toHaveClass('bg-[#F1EDE6]');
});
