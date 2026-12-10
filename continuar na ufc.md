# Continuar na UFC — Arenix

## Ponto de retomada

A versão final de simulação está no GitHub, na branch `simulacao-final`, no commit `8121b4b4cd7026c513e50928c398527c287bd856`. A validação local passou com **880 testes e 12 etapas**. A CI também passou nesse commit. O trabalho ficou na branch de simulação, sem merge em `main` e sem deploy. [Branch de simulação](https://github.com/Felipecoder07/Arenix/tree/simulacao-final) · [Commit](https://github.com/Felipecoder07/Arenix/commit/8121b4b4cd7026c513e50928c398527c287bd856) · [GitHub Actions](https://github.com/Felipecoder07/Arenix/actions/runs/48552777859) · [Relatório local](artifacts/homologacao/2026-12-10T12-48-34-738Z/summary.json)

**Próxima ação:** preparar um ambiente de homologação restrito e implantar ali esse mesmo commit, com base e credenciais autorizadas para teste. A abertura para clientes e cobranças reais depende das verificações abaixo.

## O problema e a correção

Uma reserva de três horas a R$ 100,00 totaliza **R$ 300,00**. O SQLite guardava corretamente `30000` centavos. A API de Clientes enviava esse número bruto e a tela o formatava como **R$ 30.000,00**. O erro de exibição foi reproduzido. O histórico da transação original ainda precisa ser confrontado com o provedor e o caixa para determinar se houve impacto financeiro.

O Arenix guarda valores monetários em centavos inteiros para que somas, comparações e estornos sejam feitos com precisão. Por exemplo, `10001 - 4055 = 5946` centavos, que são exibidos como R$ 59,46. A conversão para reais ocorre na fronteira que exige essa unidade, como a resposta de Clientes, a exibição no navegador e o campo `transaction_amount` do Mercado Pago.

| Fluxo | O que ficou pronto |
| --- | --- |
| Clientes | Ticket médio por registro, saldo devedor e histórico em reais. A cobertura inclui reserva paga legada, pagamento parcial, estorno líquido e isolamento entre arenas. |
| Checkout e reabertura do Pix | Três horários de R$ 100,00 mostram os R$ 300,00 do QR do grupo. No Pix dinâmico, o valor vem de `PaymentIntents.amount_cents`. No Pix por chave, o sistema valida o EMV e lê o valor no campo `54`. O fallback legado usa o mesmo saldo para gerar o QR e responder à interface. |
| Proteção do código Pix | Antes de entregar ou reapresentar o QR, o sistema confere o saldo líquido do grupo autorizado e exclui reservas canceladas ou em cancelamento. QR vencido, inválido ou acima do saldo entra em revisão. O fluxo de recuperação evita emitir uma cobrança adicional automaticamente. O portal e o painel retiram o QR recuperado quando a consulta indica revisão ou cancelamento. |
| Agenda e caixa | O modal exibe o valor da cobrança. Um pagamento parcial anterior não fecha o QR atual, pois a Agenda consulta a referência corrente. Pix por chave exige conferência antes da baixa. A interface bloqueia cliques repetidos durante a mesma solicitação e remove o QR vencido do modal. |
| Webhook | O teste com Mercado Pago simulado confirmou `transaction_amount: 300`, rejeição de valor divergente e um único crédito de `30000` centavos após a entrega repetida do webhook correto. |

O trabalho foi dividido entre análise, arquitetura, backend, frontend, QA e revisão. As alterações locais já existentes foram preservadas. Os arquivos, decisões e regressões estão detalhados no [plano da correção](docs/planejamento/PLANO_CORRECAO_VALORES_CLIENTES_E_PIX.md#continuação-no-workspace).

## Evidências de teste e da versão

| Verificação | Resultado |
| --- | --- |
| Clientes por API e no navegador | 7 testes de API e 1 teste direcionado de navegador aprovados. O navegador confirmou R$ 300,00 na tela, `300` na API e `30000` no SQLite. |
| Checkout, gateway, ciclo de pagamentos e conciliação Pix | 108 testes direcionados aprovados com o provedor simulado. |
| Pix por chave no navegador | QR de R$ 300,00, caixa vazio antes da conferência e um lançamento de `30000` centavos após a confirmação. |
| Agenda e portal | 3 testes direcionados da Agenda e 5 da recuperação do Pix no portal aprovados. |
| Validação local completa | 652 testes de backend, 186 de painel, 37 de portal, 4 de operação e 1 smoke test de deploy local. Tipos, builds, lint e ativos públicos também passaram. |
| GitHub Actions | O job **Tests, types and builds** passou no commit de simulação. Também passaram a auditoria do backend e a preparação do Chromium. O SonarQube ficou fora dessa execução, conforme a condição do workflow para a branch. |

O workspace original em `C:\Users\felip\Downloads\Arenix-main` estava sem `.git`. A integração foi feita em um clone separado, `artifacts/arenix-simulacao-final`, a partir da branch `preparacao-producao` no commit `4b9aafb`. O commit de simulação reúne 16 arquivos de código e testes, o plano e a configuração para disparar a CI nessa branch. O relatório local usa hashes de arquivos. A execução do GitHub Actions identifica o commit oficial.

## Como retomar em outro computador

1. Clone a branch de simulação em uma pasta nova e confira o commit. Se já houver um checkout, confira o estado e preserve alterações locais antes de trocar de branch.

   ```powershell
   git clone --branch simulacao-final --single-branch https://github.com/Felipecoder07/Arenix.git Arenix-simulacao-final
   cd Arenix-simulacao-final
   git rev-parse HEAD
   git diff --name-only 8121b4b4cd7026c513e50928c398527c287bd856 HEAD
   ```

2. O commit de código validado para esta homologação é `8121b4b4cd7026c513e50928c398527c287bd856`. A publicação deste roteiro adiciona um commit de documentação à branch. O comando `git diff` acima permite conferir se o roteiro é a única diferença. Se houver alterações de código, rode a validação novamente e registre a CI do novo commit antes de homologá-lo.
3. Para repetir os testes locais, siga a preparação do navegador e das dependências descrita na documentação. Rode `npm run validate` na raiz, ou `npm.cmd run validate` no PowerShell. Confira `automatedPassed` e `sourceUnchanged` no `summary.json`. [Homologação](docs/qualidade/HOMOLOGACAO.md) · [Testes de navegador](docs/qualidade/functional-e2e.md)

## O que fazer antes de liberar o sistema

- [x] Incorporar as alterações ao repositório oficial em uma versão identificável e confirmar a CI no mesmo commit.
- [ ] **Preparar a homologação restrita.** Definir hospedagem, domínio HTTPS e responsável. Conferir acesso ao painel, ao link do atleta e às rotas de API e uploads. Carregar a configuração privada no serviço e executar `npm run check:local -- --service-env` no ambiente preparado. [Checklist de implantação](docs/operacao/DEPLOYMENT_CHECKLIST.md)
- [ ] **Validar dados e recuperação.** Conferir persistência do SQLite e dos uploads após reinício. Fazer backup e ensaiar restauração em instância isolada com os volumes do destino e as chaves correspondentes. Verificar alertas de saúde, filas, cron, espaço e backups. Separar dados de simulação de receitas e contratos reais. [Procedimento de backup e restauração](docs/operacao/DEPLOYMENT_CHECKLIST.md#execução-e-ensaio-do-backup-sqlite)
- [ ] **Homologar Pix de reserva e mensalidade no Mercado Pago.** Usar contas e credenciais autorizadas. Conferir OAuth, conta recebedora, webhooks e valor em cada etapa. Exercitar aprovação, entrega repetida, expiração, retomada e estorno. Conferir o crédito no caixa e, para mensalidade, a atualização única da vigência. Confirmar a situação da credencial antiga mencionada no checklist e revogá-la se ainda estiver ativa. [Provedores e homologação](docs/operacao/DEPLOYMENT_CHECKLIST.md#provedores-e-homologação)
- [ ] **Conciliar a transação original.** Localizar a cobrança pelo identificador. Comparar valor da reserva, valor recebido no provedor e lançamentos ou estornos no Arenix. Registrar se a diferença ficou restrita à exibição ou afetou o pagamento. Em Pix por chave, se houver perda de resposta na baixa manual, conferir novamente o extrato e o caixa antes de outra confirmação. [Plano da correção](docs/planejamento/PLANO_CORRECAO_VALORES_CLIENTES_E_PIX.md)
- [ ] **Conferir as jornadas no domínio final.** Testar login e permissões de Master, gestor e atleta, o link da arena, reserva, pagamentos e atualização da Agenda. Verificar a entrega e os links de convite e recuperação por e-mail. Validar login Google se esse recurso estiver habilitado. [Roteiro de homologação](docs/qualidade/HOMOLOGACAO.md#fluxos-e-integrações)
- [ ] **Registrar a aprovação do destino.** Guardar o commit, data, ambiente, responsável e evidências. Após a aprovação, liberar o piloto por convite. Manter o cadastro público fechado até publicar e conferir os Termos de Uso e a Política de Privacidade. [Registro de prontidão](docs/planejamento/ARENIX_PRONTIDAO_PRODUCAO.md)

Até essa homologação, a situação registrada é **simulação validada e produção pendente de aprovação**.
