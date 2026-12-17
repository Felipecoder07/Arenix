import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ClosureBlockers } from '../src/components/admin/ClosureBlockers';

describe('motivos do encerramento da arena', () => {
  it('informa o que fazer para cada pendência e atualiza a lista quando ela é resolvida', () => {
    const cutoff = { tipo: 'data_corte', data: '2030-01-20' };
    const { rerender } = render(<ClosureBlockers items={[cutoff, { tipo: 'devolucao_manual', reserva_id: 7, saldo_centavos: 2500 },
      { tipo: 'pagamento', reserva_id: 8 }, { tipo: 'integracao_indisponivel' }]} />);
    expect(screen.getByText(/20\/01\/2030/)).toBeInTheDocument();
    expect(screen.getByText(/Reserva #7.*Registre a referência/)).toBeInTheDocument();
    expect(screen.getByText(/Reserva #8.*Aguarde a confirmação/)).toBeInTheDocument();
    expect(screen.getByText(/Peça ao suporte/)).toBeInTheDocument();
    rerender(<ClosureBlockers items={[cutoff]} />);
    expect(screen.queryByText(/Reserva #7/)).not.toBeInTheDocument();
    expect(screen.getByText(/20\/01\/2030/)).toBeInTheDocument();
  });

  it('mostra quando basta esperar a atualização do sistema e desaparece depois da conclusão', () => {
    const { rerender } = render(<ClosureBlockers items={[{ tipo: 'processamento' }]} />);
    expect(screen.getByText(/Pendências resolvidas/)).toBeInTheDocument();
    rerender(<ClosureBlockers items={[]} />);
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
  });
});
