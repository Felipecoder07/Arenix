# Testes de reservas, Caixa, assinatura e Admin Master

Executados em 14/12/2026 no Edge visível, com uma base SQLite isolada e dados fictícios. O provedor Pix usou respostas controladas, a primeira mensalidade foi liquidada pelo simulador e as preferências de e-mail foram verificadas com um servidor SMTP em loopback. A redefinição iniciada pelo Master usou o conteúdo de um e-mail simulado para testar sessão e link.

Foram 23 casos novos, com 15 aprovados e 8 reprovados. Cada configuração de e-mail e duração do trial foi contabilizada individualmente. Cinco defeitos anteriores tiveram reprodução separada.

## Matriz executada

| Cenário | Fluxos | Resultado observado |
| --- | --- | --- |
| QA-01 — Dois atletas confirmam o mesmo horário em sessões independentes. | ATL-07 | Testado e aprovado. Uma reserva criada, uma tentativa recusada e um Pix emitido. |
| QA-02 — Cadastrar atleta dentro da reserva e localizar o agendamento na visão semanal. | ARE-05, ARE-11 | Testado e aprovado. Cadastro, vínculo e horário conferidos na grade e na API. |
| QA-03 — Reabrir Pix pelo histórico e tentar reabrir após a expiração. | ATL-08, ATL-09 | Testado e aprovado. O mesmo Pix reapareceu após recarga e o QR e o código deixaram de ser entregues depois do vencimento. |
| QA-04 — Tentar pagar R$ 101 sobre saldo de R$ 100, pagar R$ 100 e estornar R$ 40. | ARE-12, ARE-14 | Testado e aprovado. O primeiro lançamento foi recusado. O valor líquido ficou em R$ 60 e a reserva voltou para Parcial. |
| QA-05 — Tentar trocar Pro por Basic com três quadras ativas. | ASS-03, ASS-05 | Testado e reprovado para a mensagem. A troca foi recusada e nenhuma fatura foi criada. A API devolveu “Erro ao processar solicitação de upgrade.” sem explicar o limite. A regressão de API também cobriu excesso de usuários. |
| QA-06 — Pagar a primeira mensalidade de uma arena com acesso bloqueado. | CAD-05, ASS-04 | Testado e aprovado com Pix simulado. A arena foi liberada e o gestor abriu a Agenda. |
| QA-07 — Imprimir em PDF o comprovante de reserva paga. | ATL-09 | Testado e reprovado para o layout de impressão. O PDF abriu e o recibo estava legível, mas saiu em duas páginas com conteúdo do portal ao fundo. [PDF](../../artifacts/qa-cenarios-2026-12-14/rodada-2/qa-07-comprovante-reserva.pdf) · [Prévia](../../artifacts/qa-cenarios-2026-12-14/rodada-2/qa-07-comprovante-reserva.preview.png) |
| QA-08 — Usar checkout com área de 390 × 844 px. | ATL-07, OPE-09 | Testado e aprovado para largura e botão Pix visível. O botão aceitou foco. O comportamento de Escape está em QA-15. |
| QA-09 — Perder conexão ao reabrir o Pix e retomar depois da reconexão. | ATL-08 | Testado e aprovado. A requisição offline falhou como esperado e a recarga recuperou a mesma referência, com uma única cobrança. |
| QA-10 — Criar um gerente no painel da arena, editar o perfil para recepcionista e remover o usuário. | ARE-17 | Testado e aprovado com convite simulado. A ação disponível nesse painel é Exclusão. A suspensão reversível foi conferida no Master em QA-17. |
| QA-11 — Imprimir em PDF o recibo de mensalidade liquidada. | ASS-04 | Testado e reprovado para o layout de impressão. O recibo abriu em uma página com conteúdo interno do painel ao fundo. [PDF](../../artifacts/qa-cenarios-2026-12-14/rodada-2/qa-11-recibo-assinatura.pdf) · [Prévia](../../artifacts/qa-cenarios-2026-12-14/rodada-2/qa-11-recibo-assinatura.preview.png) |
| QA-12 — Criar reserva com a confirmação por e-mail desligada e ligada. | ARE-10, OPE-07 | Testado e aprovado com a preferência desligada. Testado e reprovado com a preferência ligada. A reserva foi criada sem entrega de confirmação à caixa local. |
| QA-13 — Registrar pagamento com o envio de comprovante desligado e ligado. | ARE-10, ARE-12, OPE-07 | Testado e aprovado com a preferência desligada. Testado e reprovado com a preferência ligada. O pagamento foi registrado sem entrega do recibo à caixa local. |
| QA-14 — Master envia redefinição para usuário ativo. | MAS-06 | Testado e aprovado com e-mail simulado. A sessão anterior foi revogada, a senha antiga deixou de funcionar e o mesmo link foi recusado na segunda tentativa. |
| QA-15 — Usar Escape a partir de um campo do checkout. | ATL-07, OPE-09 | Testado e reprovado. O checkout permaneceu aberto, impedindo a verificação de retorno de foco ao botão Avançar. |
| QA-16 — Cancelar reserva com e-mail desligado e ligado. | ARE-08, ARE-10, OPE-07 | Testado e aprovado nas duas variantes. Nenhuma mensagem com a preferência desligada. Uma mensagem de cancelamento recebida pelo atleta sintético com a preferência ligada. |
| QA-17 — Master desativa e reativa um usuário com sessão aberta. | MAS-06 | Testado e aprovado. A sessão antiga continuou revogada após a reativação e um novo login funcionou. |
| QA-18 — Conferir a oferta com trial de zero e de 21 dias. | CAD-03 | Testado e reprovado nas duas durações. O checkout exibiu “14 dias gratuitos” nos dois casos. |
| QA-19 — Confirmar o transporte com uma mensagem de controle. | OPE-07 | Testado e aprovado. O serviço de e-mail entregou a mensagem ao SMTP local antes dos testes de envio por evento. |

## Retestes e regressão

- O reteste posterior de QA-05 aprovou o aviso do limite na seleção e na confirmação, o bloqueio sem fatura ou Pix e a retomada após desativar uma quadra. O resultado da primeira rodada foi preservado acima. [Reteste no Edge](../../artifacts/qa-retestes/rt-07-edge-final/resultados.json)
- Cinco reproduções anteriores foram reexecutadas no Edge. A oferta grátis apareceu com trial desligado, a vitrine divergiu do preço Pro e perdeu o plano selecionado, o progresso do trial mostrou valor incompatível com o prazo, a exclusão da conta continuou sem o campo de senha e o desconto da Agenda continuou sem abater o saldo. Os testes de reprodução passaram porque verificam a ocorrência desses cinco defeitos. [Relatório do Edge](../../artifacts/qa-cenarios-2026-12-14/rodada-2/resultados.json)
- Passaram 42 testes de API para reservas, pagamentos, mudanças de plano e cobranças SaaS. Passaram sete testes de operação, incluindo entrega SMTP local pelo serviço isolado e recuperação com a origem configurada. [API](../../artifacts/qa-cenarios-2026-12-14/regressao/api.json) · [Operação](../../artifacts/qa-cenarios-2026-12-14/regressao/operacao.tap)
- A recuperação automática de cartão aprovado após perda de resposta ainda tem o resultado reprovado da homologação anterior. Google e e-mail da origem publicada, webhook real de cartão e terminal Point dependem das integrações e do ambiente de destino. Impressora física e verificações em dispositivos reais ficaram fora desta execução. [Mapa de fluxos](MAPA_FLUXOS.md#rodada-dos-oito-grupos-restantes)

## Evidências e reprodução

As pastas das rodadas preservam o JSON bruto, as capturas finais e os PDFs produzidos. A rodada 2 contém a primeira execução da matriz ampla e as cinco reproduções. A rodada 3 confirmou as falhas de impressão e as variantes de trial e executou a desativação pelo Master. Um processo de teste parou durante o bloco SMTP da rodada 3. A rodada 4 reexecutou esse bloco com controle de entrega e substitui os resultados de e-mail das rodadas anteriores.

[Resumo consolidado em JSON](../../artifacts/qa-cenarios-2026-12-14/resumo.json) · [Rodada 1](../../artifacts/qa-cenarios-2026-12-14/rodada-1/) · [Rodada 2](../../artifacts/qa-cenarios-2026-12-14/rodada-2/) · [Rodada 3](../../artifacts/qa-cenarios-2026-12-14/rodada-3/) · [Rodada 4](../../artifacts/qa-cenarios-2026-12-14/rodada-4/)

A matriz é acionada por opt-in porque contém critérios que falham na versão testada. Na pasta raiz, execute no PowerShell com uma nova pasta de evidências.

```powershell
New-Item -ItemType Directory -Force artifacts/qa-reteste | Out-Null
$env:ARENIX_QA_MATRIX = '1'
$env:ARENIX_E2E_VISIBLE = '1'
$env:ARENIX_QA_ARTIFACTS_DIR = (Resolve-Path 'artifacts/qa-reteste').Path
npm.cmd run test --prefix backend -- tests/functional_e2e.test.js tests/master_final_browser.test.js -t 'QA-' --reporter=verbose --reporter=json "--outputFile.json=$env:ARENIX_QA_ARTIFACTS_DIR/resultados.json"
```
