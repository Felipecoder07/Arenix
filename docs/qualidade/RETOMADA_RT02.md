# Retomada do RT-02 · 14/12/2026

Workspace Windows `C:\Users\Mateus\Downloads\Volei System`, branch `simulacao-final`. A sessão terminou depois do diagnóstico com Astra, da execução do teste de aceite contra a versão atual e da apresentação do plano. **A implementação do RT-02 ainda está pendente.** O prompt ao final permite ao Mateus autorizar essa etapa ao enviá-lo.

## Histórico e limites

- Ler [fila de retestes](FILA_RETESTES.md), [cenários históricos](CENARIOS_QA_2026-12-14.md) e [mapa de fluxos](MAPA_FLUXOS.md). Conferir branch e `git status --short` antes de editar. Há alterações e evidências preexistentes, inclusive nos arquivos que serão editados. Preservar todo esse trabalho.
- A contagem original era 511 cenários, 500 aprovados e 11 reprovados. Os 11 passaram em retestes locais posteriores. RT-07 a RT-15 cobrem nove deles e RT-01 cobre os dois casos de QA-18, trial de zero e 21 dias. Isso não representa uma nova execução dos 511.
- O RT-01 já sincronizou o trial da vitrine e do checkout e introduziu reconfirmação de trial alterado. No cadastro sem trial, a arena nasce bloqueada com uma fatura pendente. O Pix simulado liberou o acesso no teste. Preservar esses controles e os de troca de plano. Os itens anteriores RT-02 a RT-06 estão pendentes. Trabalhar em um de cada vez.
- Comunicar em português. O usuário quer acompanhar o Edge aberto e visível, sem gravação em vídeo. Usar servidor local, banco isolado e pagamento simulado. Guardar capturas e relatórios em pasta nova. O endereço Render antigo servia outro código; não usá-lo para escrita. Não há destino de homologação confirmado. Sem publicação ou implantação.

## O que foi confirmado no RT-02 (CAD-01)

1. Em `frontend/src/screens/public/LandingPage.tsx`, os cartões usam preços fixos e calculam o anual com desconto fixo de 20%. No teste, o catálogo retornou Pro por R$ 123,45/mês e a vitrine mostrou R$ 79,99.
2. O botão do cartão navega para `/cadastro` sem plano nem ciclo. Em `frontend/src/screens/public/Checkout.tsx`, a ausência do plano faz o checkout sugerir Pro. Ao escolher Basic na vitrine, o teste chegou a cadastrar Pro e gerar sua fatura. O checkout mostra o preço mensal e omite o ciclo no envio.
3. O cadastro em `backend/src/controllers/authController.js` e `backend/src/services/arenaRegistrationService.js` precisa transportar e validar a escolha. Hoje o serviço grava arena e fatura inicial como mensais e usa o valor mensal.
4. O checkout permitiu confirmar com o catálogo indisponível. Quando o preço mudou após o preenchimento, o servidor respondeu 201 e criou arena, usuário e fatura sem reconfirmação.
5. O teste antigo com filtro `oferta do plano Pro` fica verde porque verifica o defeito histórico. O [teste de aceite](../../artifacts/qa-retestes/rt-02-aceite/aceite.js) verifica o resultado comercial esperado. Os sete casos reprovaram na [execução de referência](../../artifacts/qa-retestes/rt-02-aceite/edge-20261214-191546/resultados.json). Os 38 testes de cadastro público e calendário passaram. [Observações do primeiro ensaio](../../artifacts/qa-retestes/rt-02-edge-detalhes-20261214-190847/observacoes.json).

## Plano de implementação

1. Usar o catálogo de `GET /api/auth/planos` na vitrine e no checkout. A API entrega valores em reais, o banco usa centavos. Na regra existente, `valor_anual` representa o **equivalente mensal do compromisso anual**. Com R$ 91,23/mês o total anual é R$ 1.094,76. Reusar a regra de `saasPlanChangeService.js` e `cronSaaS.js`. Exibir limites reais, equivalente mensal e total anual. Manter a entrada comercial Empresa sob consulta.
2. Levar ID e ciclo do cartão para `/cadastro?plano=<id>&ciclo=mensal|anual`. Preservar a escolha após recarga e quando o catálogo terminar de carregar. Permitir alteração explícita pelo gestor. Na entrada genérica, oferecer a escolha. Uma seleção explícita inválida deve pedir nova escolha. Evitar substituição silenciosa por Basic ou Pro.
3. Exibir plano, ciclo, valor e momento da primeira cobrança junto à confirmação. Se o catálogo falhar, preservar os dados, bloquear o envio e oferecer nova tentativa.
4. Enviar a oferta exibida e revalidar plano, ciclo, preço e trial no servidor antes das gravações, na mesma transação. O servidor calcula o valor usando o catálogo. Se mudou, devolver conflito com a oferta atual, preservar o formulário e pedir confirmação novamente. Antes da reconfirmação, zero novas arenas, usuários e faturas. Manter os fluxos internos de convite/Master e o cadastro genérico de cliente.
5. Persistir o plano e ciclo escolhidos. Sem trial, criar exatamente uma fatura pendente pelo valor e período corretos, com acesso operacional bloqueado até a baixa. Com trial, persistir o ciclo e gerar a primeira fatura uma única vez no vencimento, inclusive quando a rotina de faturamento repetir.

**Regra comercial a preservar por padrão.** O faturamento atual consulta o preço vigente no fim do trial. O plano apresentado mantém essa regra. Exibir a condição com clareza. Congelar o preço da adesão até a primeira cobrança seria uma alteração comercial separada e depende de decisão explícita.

## Execução e aceite

Na raiz do workspace, em PowerShell, executar o roteiro abaixo. Ele abre o Edge visível, usa a infraestrutura local de testes e salva um relatório em uma nova subpasta. A base de comparação já existe.

```powershell
& '.\artifacts\qa-retestes\rt-02-aceite\executar.ps1'
```

O roteiro cobre Basic e Pro nos ciclos mensal e anual sem trial, Pro anual com trial e recarga, catálogo indisponível e mudança de preço com formulário aberto. Compara vitrine, URL, checkout, requisição, arena e fatura. Também verifica bloqueio antes do pagamento e liberação após Pix simulado no controle Pro mensal, além da repetição do faturamento no fim do trial.

Complementar com troca manual no checkout, entrada direta com parâmetros inválidos e regressão do trial do RT-01. Atualizar as asserções invertidas do teste histórico para o comportamento correto, preservando seus relatórios anteriores. Rodar testes de API, componentes e typecheck. Registrar **aprovado** em `FILA_RETESTES.md` somente após conferir os resultados e os links para evidências novas. Manter os itens seguintes para análise individual.

## Prompt para continuar

> Continue no workspace `C:\Users\Mateus\Downloads\Volei System`, branch `simulacao-final`, em português. Leia primeiro `docs/qualidade/RETOMADA_RT02.md` e os três documentos de histórico indicados nele. Autorizo implementar somente o RT-02 conforme o plano salvo, preservando a regra atual de preço vigente no fim do trial. Use o Astra. Confira o estado dos arquivos e preserve as alterações e evidências existentes. Parta dos sete testes já reproduzidos, corrija o fluxo da vitrine à primeira fatura e rode o aceite no Edge visível para eu acompanhar, sem gravar vídeo. Execute também os controles de API, componentes, trial e typecheck. Corrija as falhas dentro do escopo e registre a aprovação na fila somente se os critérios passarem. Trabalhe localmente, sem usar o Render antigo, publicar ou implantar. Ao final, informe os resultados e os links das evidências. Pare após o RT-02.
