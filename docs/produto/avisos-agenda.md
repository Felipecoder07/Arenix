# Avisos de reservas e pagamentos no painel da arena

O aviso aparece no canto inferior direito de qualquer tela do painel da arena. Ele informa a quadra, a data e o horário, sem interromper o trabalho do gestor. O pagamento mais recente tem destaque verde e fica visível até o gestor fechar o aviso, abrir a reserva ou receber um novo pagamento. Os outros avisos desaparecem automaticamente e também levam à reserva na Agenda quando selecionados.

| Evento | O que aparece | Quando acontece |
| --- | --- | --- |
| Nova reserva | **Nova reserva**, com quadra, data e horário. | Depois que a reserva é gravada, seja pelo portal ou pelo painel. Uma compra com vários horários gera um aviso para o grupo. |
| Pix recebido | **Pix confirmado**, com valor recebido, quadra, data e horário. | Depois que o sistema confirma e registra o pagamento do provedor ou que a equipe confirma o Pix no caixa. A emissão de um QR pendente não gera aviso de pagamento. |
| Outro pagamento de reserva | **Pagamento registrado**, com valor recebido e dados da reserva. | Depois que o pagamento é lançado no caixa ou confirmado pelo gateway. |

O painel consulta a atividade da própria arena a cada cinco segundos quando está visível. Se a Agenda estiver aberta, ela busca o estado atualizado em segundo plano e preserva a data, os filtros e a posição da tela. A grade e os detalhes mostram o saldo e o estado calculados pelo financeiro. Um pagamento parcial mantém o saldo restante visível.

O painel começa a receber os eventos após sua abertura. Se a conexão cair enquanto a sessão estiver aberta, a próxima consulta continua de onde parou. O aviso de Pix usa a referência única do pagamento, por isso o reenvio de um webhook não gera outro aviso nem outra baixa. A mensalidade da arena tem seu próprio fluxo de cobrança e fica fora desses avisos de reservas.
