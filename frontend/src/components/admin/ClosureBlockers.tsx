import { subscriptionDate } from '../../utils/subscriptionDate';

export type ClosureBlocker = { tipo: string; data?: string; reserva_id?: number; saldo_centavos?: number };
const guidance: Record<string, string> = {
  pagamento: 'Pagamento em conciliação. Aguarde a confirmação do provedor.',
  estorno_online: 'Devolução online pendente. Aguarde a confirmação do provedor.',
  estorno_parcial: 'Devolução parcial de uma cobrança compartilhada. Acompanhe a revisão no provedor.',
  devolucao_manual: 'Devolução manual pendente. Registre a referência do comprovante depois da devolução.',
  revisao_registro: 'Há um registro a revisar. Solicite a conferência ao suporte.',
  integracao_indisponivel: 'A conexão de pagamentos da arena está indisponível. Peça ao suporte para verificar a conciliação.',
  processamento: 'Pendências resolvidas. Aguarde a atualização do encerramento pelo sistema.',
};
const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

export function ClosureBlockers({ items }: Readonly<{ items: ClosureBlocker[] }>) {
  if (!items.length) return null;
  return <div>
    <h4 className="font-semibold">O que falta para concluir o encerramento</h4>
    <ul className="mt-2 list-disc space-y-1 pl-5">
      {items.map(item => <li key={`${item.tipo}-${item.reserva_id ?? item.data ?? ''}`}>
        {item.reserva_id !== undefined && `Reserva #${item.reserva_id} · `}
        {item.tipo === 'data_corte' && item.data
          ? `Aguarde a data de corte em ${subscriptionDate(item.data)?.formatada}.`
          : guidance[item.tipo] || 'Consulte a situação com o suporte.'}
        {!!item.saldo_centavos && ` ${money.format(item.saldo_centavos / 100)}`}
      </li>)}
    </ul>
  </div>;
}
