import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';
import { LandingPage } from '../src/screens/public/LandingPage';

afterEach(() => vi.unstubAllGlobals());

test('mostra economia real por plano apenas no anual', async () => {
  const plans = [
    { id: 1, nome: 'Basic', max_quadras: 2, max_usuarios: 3, valor_mensal: 50, valor_anual: 45 },
    { id: 2, nome: 'Pro', max_quadras: 5, max_usuarios: 10, valor_mensal: 80, valor_anual: 64 },
    { id: 4, nome: 'Avançado', max_quadras: 8, max_usuarios: 15, valor_mensal: 100, valor_anual: 110 },
    { id: 3, nome: 'Enterprise', max_quadras: 999, max_usuarios: 999, valor_mensal: 200, valor_anual: 100 },
  ];
  vi.stubGlobal('fetch', vi.fn(async input => Response.json(String(input).endsWith('/planos') ? plans
    : { habilitado: true, trial_dias: 0, termos_url: null, privacidade_url: null })));
  render(<MemoryRouter><LandingPage /></MemoryRouter>);
  await screen.findByText('Básico', { exact: true });
  expect(screen.queryByText(/% de economia/)).not.toBeInTheDocument();
  const annual = screen.getByRole('button', { name: 'Anual Até 20%', exact: true });
  expect(annual).toBeVisible();
  fireEvent.click(annual);
  expect(annual).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByText('10% de economia')).toBeVisible();
  expect(screen.getByText('20% de economia')).toBeVisible();
  for (const name of ['Avançado', 'Empresa']) {
    const card = screen.getByText(name, { exact: true }).closest('.pricing-card');
    expect(within(card as HTMLElement).queryByText(/% de economia/)).not.toBeInTheDocument();
  }
  fireEvent.click(screen.getByRole('button', { name: 'Mensal', exact: true }));
  expect(screen.queryByText(/% de economia/)).not.toBeInTheDocument();
  expect(annual).toBeVisible();
});

test.each([
  { annualBasic: 40, annualPro: 64, label: 'Anual -20%' },
  { annualBasic: 50, annualPro: 85, label: 'Anual' },
])('exibe o selo do seletor conforme os preços ($label)', async ({ annualBasic, annualPro, label }) => {
  const plans = [
    { id: 1, nome: 'Basic', max_quadras: 2, max_usuarios: 3, valor_mensal: 50, valor_anual: annualBasic },
    { id: 2, nome: 'Pro', max_quadras: 5, max_usuarios: 10, valor_mensal: 80, valor_anual: annualPro },
  ];
  vi.stubGlobal('fetch', vi.fn(async input => Response.json(String(input).endsWith('/planos') ? plans
    : { habilitado: true, trial_dias: 0, termos_url: null, privacidade_url: null })));
  render(<MemoryRouter><LandingPage /></MemoryRouter>);
  await screen.findByText('Básico', { exact: true });
  expect(screen.getByRole('button', { name: label, exact: true })).toBeVisible();
});
