# Plano de correção dos valores em Clientes e no Pix

## Problema comprovado

Uma reserva de três horas a R$ 100,00 por hora totaliza **R$ 300,00**. O SQLite registra **30.000 centavos**. A API de Clientes enviava esse número sem conversão no ticket médio, no saldo e no histórico. A interface formatava `30000` como reais e mostrava **R$ 30.000,00**. Esse erro de exibição, por si só, não demonstra que alguém recebeu ou pagou um Pix de R$ 30.000,00. [API de Clientes](../../backend/src/controllers/clientesController.js) · [Tela de Clientes](../../frontend/src/screens/admin/AdminClientes.tsx)

Na criação inicial do Pix, o checkout entrega o total em centavos ao serviço de cobrança, e o serviço converte para reais no `transaction_amount` do Mercado Pago. A investigação encontrou dois problemas distintos. Ao reabrir o Pix de um pedido com vários horários, a API exibia o valor do primeiro horário, embora o QR cobrisse o grupo. No painel Reservas, a consulta podia interpretar um pagamento parcial anterior como confirmação do Pix atual. O modal também oferecia confirmação manual de uma cobrança com confirmação pelo provedor. [Checkout e recuperação](../../backend/src/controllers/publicController.js) · [Gateway](../../backend/src/services/gatewayService.js) · [Agenda](../../frontend/src/screens/admin/AdminReservas.tsx)

## Estado deixado no workspace

| Arquivo | Estado |
| --- | --- |
| `backend/src/controllers/clientesController.js` | Alteração local converte ticket, saldo e histórico para reais na API. O saldo desconta pagamentos líquidos por reserva e considera pendências e parciais. Os valores persistidos continuam em centavos. |
| `backend/tests/functional_e2e.test.js` | Regressão de navegador criada. O teste direcionado passou e conferiu R$ 300,00 nos três pontos da tela, valor `300` na API da reserva e `30000` no SQLite. |
| `frontend/src/screens/admin/AdminReservas.tsx` | Alteração local consulta o status pela referência da cobrança, formata o valor em reais, e limita a confirmação manual ao Pix por chave. Ainda requer regressão focada e validação integrada. |
| `backend/src/utils/pixPayload.js` | Leitura do valor do QR estático iniciada, com verificação do formato EMV e do checksum. Ainda precisa ser integrada à reabertura no controller. |
| `backend/tests/guest_checkout.test.js` | Três regressões locais de valores do checkout e da reabertura do Pix. Elas reproduziram a diferença ou o QR antigo na versão anterior do controller. A recuperação ainda devolve o valor do primeiro horário, e esses testes precisam passar antes da publicação. |

As alterações do incidente permanecem locais. A branch `preparacao-producao` ainda aponta para `4b9aafb`, da rodada anterior. O relatório de 863 testes é daquela revisão. [Branch](https://github.com/Felipecoder07/Arenix/tree/preparacao-producao) · [Relatório anterior](../../artifacts/homologacao/2026-12-10T12-17-14-619Z/summary.json)

## Como concluir

1. Revise o diff dos cinco arquivos acima. Preserve o armazenamento e os lançamentos em centavos. Mantenha os três campos de Clientes em reais na resposta da API e conserve a formatação existente da tela. Valide saldo zero para reserva paga legada, saldo remanescente para parcial, efeito de estorno líquido e isolamento entre arenas. Mantenha a definição atual do ticket por registro de reserva.
2. Termine a recuperação em `obterPixReservaPendente` e `resolverPixDados`. No Pix dinâmico, use `PaymentIntents.amount_cents` da cobrança recuperada. No Pix por chave já salvo, leia o campo `54` do EMV validado. Se o fluxo legado precisar gerar o QR localmente, devolva o mesmo saldo usado para compor o QR. A resposta `valor_total` fica em reais e deve refletir exatamente o valor desse código.
3. Confira o saldo do grupo antes de reapresentar um QR. Use a mesma arena e o mesmo grupo autorizados, considere pagamentos líquidos e exclua reservas canceladas ou em cancelamento. Para QR vencido, inválido ou com valor acima do saldo atual, devolva o estado de revisão sem exibir o código nem emitir outra cobrança automaticamente. Preserve a confirmação de pedidos já pagos e a idempotência do webhook.
4. Complete a regressão da agenda. Gere um Pix de R$ 300,00 e confira que o valor exibido e o valor enviado coincidem. Um `status_pagamento: 'Parcial'` anterior não deve fechar o QR da cobrança corrente. Confirme a baixa apenas quando a referência corrente estiver paga. Para Pix por chave, registre R$ 300,00 no caixa somente após conferência do recebimento e impeça envio repetido durante a mesma solicitação.

## Verificação antes de publicar

| Caso | Resultado esperado |
| --- | --- |
| Uma reserva de 3 h a R$ 100/h | SQLite guarda `30000`. Clientes mostra R$ 300,00 no saldo, histórico e ticket médio. |
| Três horários separados de R$ 100 | O checkout e a reabertura mostram R$ 300,00 para o QR do grupo. Se a tela de Clientes contar os horários como três registros, a média por registro é R$ 100,00. |
| Pix pelo Mercado Pago simulado | O POST ao provedor recebe `transaction_amount: 300`. Uma confirmação com valor divergente não gera crédito. Duas entregas do webhook da cobrança correta resultam em um único crédito de `30000` centavos. |
| Pix por chave | O campo `54` contém `300.00`. Se o saldo cair para R$ 250,00, o sistema deixa de reapresentar o QR antigo de R$ 300,00 e indica revisão. |
| Já pago, cancelado ou de outra arena | A recuperação preserva o estado correto e o acesso restrito ao pedido autorizado. |

```powershell
npm.cmd run test --prefix backend -- tests/functional_e2e.test.js -t 'mostra em reais o ticket'
npm.cmd run test --prefix backend -- tests/guest_checkout.test.js tests/gateway.test.js tests/payment_lifecycle.test.js
npm.cmd run typecheck --prefix frontend
npm.cmd run validate
```

Depois da aprovação local e da CI, confira a transação original pelo identificador da cobrança no ambiente autorizado. Compare o valor da reserva, o valor registrado no provedor e os lançamentos antes de concluir se houve apenas exibição errada ou algum impacto financeiro. Preserve os dados e evidências da transação. Se houver cobrança incorreta comprovada, trate a conciliação e eventual devolução como uma operação separada.

## Continuação no workspace

O diretório em que a correção foi feita não continha `.git`. O inventário de hashes do relatório de 10/12 serviu de referência para conferir os arquivos alterados. A branch `simulacao-final` incorpora os 16 arquivos de código e testes a partir de `preparacao-producao` (`4b9aafb`). Cada push nessa branch roda o workflow `Build`, com SQLite em memória e provedores simulados nas suítes de aplicação. O deploy segue desabilitado para essa versão.

| Arquivos | Decisão |
| --- | --- |
| `backend/src/controllers/clientesController.js` | Preservada a conversão para reais no ticket médio por registro, no saldo líquido e nas últimas reservas. O saldo considera pendências e parciais com isolamento por arena. |
| `backend/src/controllers/publicController.js`, `backend/src/utils/pixPayload.js`, `backend/src/services/gatewayService.js` | A recuperação usa o valor da cobrança para Pix dinâmico e lê o campo `54` com validação de integridade para Pix por chave. QR legado gerado localmente usa o saldo que a API devolve em reais. O checkout usa o menor prazo entre pedido e provedor e mantém o modo Mercado Pago quando a configuração exige esse provedor. O polling considera o saldo do grupo antes de indicar quitação. |
| `backend/src/services/paymentLedgerService.js`, `backend/src/services/paymentIntentService.js`, `backend/src/routes/gatewayRoutes.js` | A guarda de saldo em centavos considera pagamentos líquidos por reserva, ignora reservas canceladas ou em cancelamento e valida o escopo do grupo. A consulta e a reapresentação do Pix usam a mesma referência e rejeitam QR vencido, inválido ou acima do saldo. A criação dinâmica confere o saldo após o retorno do provedor antes de entregar o código. A conciliação reaproveita a cobrança existente. |
| `backend/src/controllers/pagamentosController.js`, `frontend/src/screens/admin/AdminReservas.tsx` | A agenda usa o valor em reais da cobrança exibida, consulta o pagamento pela referência corrente e restringe a confirmação manual a Pix por chave. A confirmação fica bloqueada enquanto a solicitação está em andamento. O modal retira o QR e a cópia ao vencer. O backend impede a baixa manual de reserva em cancelamento. |
| `frontend/src/components/PixRecovery.tsx`, `tela cliente/src/components/PixRecovery.tsx` | Uma nova consulta que devolve revisão, cancelamento ou perda de acesso retira da tela o QR recuperado anteriormente. |
| `backend/tests/clientes_arquivar.test.js`, `backend/tests/functional_e2e.test.js`, `backend/tests/guest_checkout.test.js`, `frontend/tests/AdminReservasPix.test.tsx`, `tela cliente/src/components/PixRecovery.test.tsx` | Cobertura de unidades monetárias, registros legados, pagamentos parciais, estornos, escopo, QR vencido ou incompatível com o saldo, referência da cobrança, baixa manual e idempotência. |

### Evidência local

| Verificação | Resultado |
| --- | --- |
| `npm.cmd run test --prefix backend -- tests/clientes_arquivar.test.js` | 7 passaram. |
| `npm.cmd run test --prefix backend -- tests/functional_e2e.test.js -t 'mostra em reais o ticket'` | 1 passou no navegador. Valor `300` na API e `30000` no SQLite. |
| `npm.cmd run test --prefix backend -- tests/guest_checkout.test.js tests/gateway.test.js tests/payment_lifecycle.test.js tests/pix_correction.test.js` | 108 passaram com provedor simulado. A requisição ao provedor levou `transaction_amount: 300`. Uma confirmação divergente foi rejeitada e a entrega repetida do webhook creditou `30000` centavos uma única vez. |
| `npm.cmd run test --prefix backend -- tests/functional_e2e.test.js -t 'exibe o Pix por chave'` | 1 passou no navegador. Campo `54` com `300.00`. Caixa vazio antes da confirmação e lançamento único de `30000` centavos depois. |
| `npm.cmd run test --prefix frontend -- tests/AdminReservasPix.test.tsx` | 3 passaram. Inclui pagamento anterior parcial, referência corrente, expiração no modal e bloqueio de repetição da confirmação manual. |
| `npm.cmd --prefix 'tela cliente' run test -- src/components/PixRecovery.test.tsx` | 5 passaram. |
| `npm.cmd run typecheck --prefix frontend` | Passou. |
| `npm.cmd run validate` | Passou nas 12 etapas. Foram 880 testes, incluindo 652 no backend, 186 no painel, 37 no portal, 4 de operação e 1 smoke test de deploy local. Typecheck, builds, lint e verificação de ativos também passaram. [Relatório completo](../../artifacts/homologacao/2026-12-10T12-48-34-738Z/summary.json) |

### Pendências

- Rodar CI em uma revisão identificável e validar os provedores e o ambiente autorizado. Conciliar a transação original pelo identificador e conferir o montante no provedor e nos lançamentos. Os resultados locais usam dados de teste e Mercado Pago simulado.
- A trava da baixa manual cobre a mesma solicitação em andamento. Depois de perda de resposta, reconferir o recebimento e o caixa antes de uma nova confirmação manual, pois o Pix por chave exige conferência do extrato.
