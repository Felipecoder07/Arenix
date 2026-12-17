# Fuso horário no filtro da Auditoria do gestor

O gestor vê os horários da Auditoria no fuso do navegador. O filtro anterior comparava as datas em UTC. No Edge, um registro feito em 16/12/2026 às 20h59min59s em São Paulo apareceu no dia 16, e outro feito um segundo depois apareceu no dia 17. [Evidência da reprodução](../../artifacts/qa-retestes/auditoria-fuso-reconfirmacao-20261216/resultado.json)

## Implementação

1. Enviar o fuso IANA do navegador para a consulta e o CSV em `GET /api/auditoria`. Preservar a interpretação anterior para integrações que omitem `fuso_horario`.
2. Calcular o intervalo UTC no backend a partir das datas locais. Incluir a primeira meia-noite e excluir a meia-noite do dia seguinte ao fim do filtro. Aceitar limites informados separadamente e devolver HTTP 400 para fuso ou data inválidos no novo modo. Preservar o resultado vazio enquanto o início estiver depois do fim.
3. Aplicar o intervalo à lista paginada, à contagem, aos totais e ao CSV. Preservar busca, tipo de evento, ordenação, limite de exportação, separação por arena e mascaramento de autoria e IP do Master. Os cartões de totais continuam resumindo o período inteiro, conforme o comportamento atual.
4. Preservar o formato e a gravação dos horários, os históricos existentes e o registro da própria exportação. As rotas da Auditoria Master, da atividade recente da equipe e do Caixa têm consultas próprias. O plano mantém a correção na rota da Auditoria do gestor e em seus dois pontos de chamada.

## Critérios de aceite e regressão

| Caso | Resultado esperado |
| --- | --- |
| Virada do dia UTC em São Paulo | Os registros de 20h59min59s e 21h pertencem ao mesmo dia local. A meia-noite local seguinte aparece apenas no dia seguinte. |
| Segundo fuso e horário de verão histórico | Manaus usa seu próprio limite. Um dia em que a meia-noite local foi pulada ainda começa no primeiro instante daquele dia. |
| Lista, totais e CSV | Usam o mesmo intervalo, com busca, categoria, paginação e exportação como antes. O Edge testa lista, detalhes e arquivo CSV. |
| Compatibilidade e acesso | A API aceita requisições legadas, recusa entradas inválidas no novo modo, mantém a permissão de administrador e o isolamento entre arenas. |
| Regressões | Reexecutar Auditoria e permissões do Master, atividade da equipe, Caixa e pagamentos, reservas e autenticação com dados isolados. |

## Validação local

- **API.** Passaram 187 casos nas 13 suítes selecionadas. A rodada principal concluiu 177 casos e o reteste completou os dez de reservas após uma interrupção do executor. Foram verificados São Paulo, Manaus, horário de verão histórico, paginação, filtros, exportação, compatibilidade sem fuso, permissões e isolamento entre arenas. [Regressão de API](../../artifacts/qa-retestes/auditoria-fuso-implementacao-20261216/api-aceite.json) · [Reservas](../../artifacts/qa-retestes/auditoria-fuso-implementacao-20261216/api-reservas.json)
- **Edge.** Os seis cenários passaram. A Auditoria incluiu no dia local o registro das 21h, refletiu o período nos totais e no CSV e isolou o registro da meia-noite no dia seguinte. Também passaram a restrição de acesso, a Auditoria Master, o Dashboard, o desconto na Agenda e a confirmação de Pix em tempo real. [Relatório](../../artifacts/qa-retestes/auditoria-fuso-implementacao-20261216/edge-aceite.json) · [Dia local](../../artifacts/qa-retestes/auditoria-fuso-implementacao-20261216/capturas-aceite/auditoria-dia-local.png) · [Dia seguinte](../../artifacts/qa-retestes/auditoria-fuso-implementacao-20261216/capturas-aceite/auditoria-dia-local-seguinte.png)
- **Painel.** Os 213 testes e a checagem TypeScript passaram. [Relatório](../../artifacts/qa-retestes/auditoria-fuso-implementacao-20261216/painel.json) · [Checagem TypeScript](../../artifacts/qa-retestes/auditoria-fuso-implementacao-20261216/painel-tipos.log)
