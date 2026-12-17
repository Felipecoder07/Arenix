# Preparação para produção — Arenix

Procedimento revisado em 05/11/2026 quanto aos caminhos de persistência. Os itens abaixo são critérios a verificar no destino; as marcações históricas não comprovam a situação atual da hospedagem.

## Credencial exposta no guia anterior

- [x] Remover o valor literal de `MERCADO_PAGO_CLIENT_SECRET` deste guia.
- [ ] Revogar/rotacionar no Mercado Pago a credencial que constava neste arquivo, caso ainda esteja válida, e atualizar a configuração privada da aplicação. A remoção atual não elimina cópias ou histórico do Git. Nenhuma revogação foi executada nesta revisão.

## Destino e armazenamento

- [ ] Definir domínio, servidor e responsável operacional.
- [ ] Preparar a base de produção sem importar como receita/contratação as faturas 18 a 24 da arena 1, confirmadas pelo responsável como testes. A classificação foi registrada em auditoria local, mas não filtra os relatórios da aplicação.
- [ ] Persistir banco, uploads e backups. O banco fica por padrão em `backend/data/courtmanager.sqlite`; `APP_DATA_DIR` altera seu diretório e `UPLOADS_DIR` altera o diretório de uploads. Ambos exigem caminhos absolutos. Montar `/var/data` exige configurar essas variáveis para os subdiretórios correspondentes.
- [ ] Publicar as interfaces com `/api` e `/uploads` encaminhados ao backend na própria origem. `VITE_API_URL` não configura a autenticação atual; sites separados precisam de proxy em cada origem.
- [ ] Adaptar e validar `deploy/nginx.conf.template`, `deploy/arenix.service.example` e a [topologia do proxy](proxy-topology.md) no servidor escolhido.

O código utiliza SQLite. Definir `DATABASE_URL` ou executar `init_db.js` não migra a aplicação para PostgreSQL/Supabase. Essa migração exigiria implementação própria.

## Configuração privada do serviço

Usar `backend/.env.example` como referência, sem sobrescrever as credenciais locais.

| Configuração | Exigência |
| --- | --- |
| `NODE_ENV` | `production` |
| `JWT_SECRET` | Valor aleatório próprio, sem exemplos/fixtures |
| `FRONTEND_URL` | Origem HTTPS real do painel |
| `CORS_ALLOWED_ORIGINS` | Origens HTTPS exatas; `CORS_ORIGIN` não é lida |
| `LISTEN_HOST` | IP específico; no modelo Nginx local, `127.0.0.1` |
| `TRUST_PROXY` | IPs/CIDRs reais dos proxies; no modelo local, `127.0.0.1/32` |
| `APP_TIMEZONE` | `America/Sao_Paulo`, salvo decisão operacional diferente |
| `SECRETS_KEYRING_FILE` e `SECRETS_ACTIVE_KEY_ID` | Chaves protegidas fora da aplicação; preservar as que decifram dados existentes |
| `BACKUP_DIR` | Diretório privado, fora da raiz pública |
| `PRIVACY_JOURNAL_DIR` | Caminho absoluto persistente independente da base operacional, dos uploads e dos backups. Vincular a base vigente antes de iniciar. |
| `EMAIL_HOST`, `EMAIL_PORT`, `EMAIL_USER`, `EMAIL_PASS` | Conta transacional autorizada |
| `GOOGLE_CLIENT_ID` e `VITE_GOOGLE_CLIENT_ID` | IDs correspondentes e origens autorizadas |
| `ENABLE_PUBLIC_BOOKING_CARD` | `false` no lançamento Pix |
| `VITE_TERMS_OF_USE_URL` e `VITE_PRIVACY_POLICY_URL` | Endereços HTTPS dos documentos aprovados. Configure os mesmos valores no runtime do backend para o checkout e no build do painel para a landing. |
| `ENABLE_PUBLIC_ARENA_SIGNUP` | Mantenha `false` durante a preparação. O cadastro público de arenas em produção requer `true` e os dois endereços legais válidos. |

As credenciais Mercado Pago do Master são lidas prioritariamente do banco cifrado. Um valor vazio persistido desativa o fallback para ambiente: preencher apenas o `.env` pode não habilitar a integração. Configurar e conferir pelo painel Master, mantendo separados o token SaaS e a conta de cada arena.

## Builds e inicialização

Para o modelo de uma origem:

```powershell
npm.cmd run build --prefix frontend
npm.cmd run build --prefix "tela cliente" -- --base=/athlete/
npm.cmd run check:public
```

Publicar `frontend/dist` na raiz estática e `tela cliente/dist` em `/athlete/`. Publicar apenas os builds; banco, fontes, `.env`, keyring e backups ficam fora da raiz pública.

- [ ] Instalar dependências pelos lockfiles e iniciar uma única instância do backend no modelo atual. O cron é iniciado dentro do processo.
- [ ] Criar backup consistente e ensaiar migrações em cópia antes de atualizar o banco ativo.
- [ ] Vincular o registro de exclusões à base vigente e validar recuperação isolada de um backup anterior à exclusão de uma conta. [Procedimento](RESTAURACAO_PRIVACIDADE.md)
- [ ] Confirmar `FaturasSaaS.gateway_estornado_ref`, adicionada pela inicialização, antes de liberar pagamentos. A proteção não reconstrói estornos anteriores à migração.
- [ ] Validar DNS, certificados, `nginx -t`, as duas interfaces e reinício automático; bloquear acesso público direto à porta Node.
- [ ] Habilitar HSTS depois de comprovar HTTPS no destino.

Execute `npm run check:local -- --service-env` com o ambiente privado do serviço carregado. O comando usa as variáveis do processo, abre o SQLite de `APP_DATA_DIR` em leitura e confere integridade, esquema de segredos, filas e configuração. Em produção, configuração reprovada faz o comando retornar erro. A homologação no destino continua registrada no checklist.

## Provedores e homologação

| Finalidade | Rota implementada |
| --- | --- |
| Callback OAuth da arena | `/api/pagamentos/gateway/oauth/callback` |
| Webhook das reservas | `/api/pagamentos/gateway/webhook` |
| Webhook da assinatura SaaS | `/api/saas/webhook-pagamento` |

Usar o host HTTPS que encaminha essas rotas ao backend. Configurar `MERCADO_PAGO_REDIRECT_URI` com o callback completo e o segredo de webhook correspondente. A rota `/api/saas/webhook/mercadopago` do guia antigo não existe.

- [ ] Validar OAuth da arena, retorno e conta recebedora.
- [ ] Comprovar Pix aprovado, baixa, repetição sem crédito duplicado, recuperação após falha e estorno, tanto nas reservas quanto no SaaS.
- [ ] Validar expiração/cancelamento e a orientação quando uma cobrança precisar de regularização.
- [ ] Enviar convite, recuperação e aviso a destinatário de teste autorizado; conferir entrega e links.
- [ ] Repetir login Google no domínio publicado. O fluxo local do atleta foi comprovado em 23/09; as origens de produção ainda precisam ser autorizadas.

O lançamento definido é somente Pix. Cartão e Point dependem de decisão e homologação próprias. Ver [liberação Pix](../planejamento/PIX_LIBERACAO_2026-09-29.md). A API Payments exige chave de idempotência e permite definir validade do Pix: [documentação oficial](https://www.mercadopago.com.br/developers/pt/docs/checkout-api-payments/integration-configuration/integrate-pix). Testes locais com respostas controladas não comprovam pagamento aprovado pelo provedor.

## Operação e liberação

### Correção Pix — atualização de 12/10/2026

Implementação local registrada no [plano Pix](../planejamento/PLANO_IMPLEMENTACAO_CORRECAO_PIX_2026-10-10.md). Validação automatizada aprovada em 12/10: 660 testes, tipos, builds, lint e ativos públicos; relatório `artifacts/homologacao/2026-10-12T16-52-44-449Z/summary.json`. Snapshot identificado e banco isolado; migração ensaiada em cópia. Os bancos existentes não foram migrados nem conciliados. Homologação externa não aprovada: faltam configuração master/OAuth, investigação conclusiva do erro 2034 e evidências externas de pagamento/webhook/estorno. Configuração adicional adiada pelo responsável.

- [ ] Ensaiar restauração em cópia isolada; verificar integridade e leitura dos segredos com as chaves correspondentes, guardadas separadamente.
- [ ] Conferir cookies, CSRF, logout, permissões e proteção de arquivos privados no domínio final.
- [ ] Monitorar saúde, falhas de cobrança/webhook, filas, espaço em disco, cron e backups.
- [ ] Conciliar dados históricos; pagamentos simulados não comprovam recebimento real.
- [ ] Registrar evidências e responsável por cada critério antes de liberar clientes reais.
- [ ] Abrir e conferir os Termos de Uso e a Política de Privacidade na landing e no checkout antes de habilitar `ENABLE_PUBLIC_ARENA_SIGNUP`. A API informa o estado em `/api/auth/cadastro-comercial`. Com o cadastro fechado, o Master ainda pode convidar arenas para o piloto.

Em 9 de dezembro foi aprovado um ensaio isolado de backup e restauração do SQLite e de um upload fictício, com leitura de segredo cifrado usando uma chave efêmera. O checklist do destino continua aberto para backup externo, restauração dos volumes reais, monitoramento e homologação de provedores. O histórico está no [registro de prontidão](../planejamento/ARENIX_PRONTIDAO_PRODUCAO.md#registro-de-execução).

### Execução e ensaio do backup SQLite

1. Execute `node backend/scripts/backup_db.js` da raiz da aplicação, com `APP_DATA_DIR` e `BACKUP_DIR` carregados do ambiente privado do serviço. O comando abre `courtmanager.sqlite` em leitura e só publica `backup_*.sqlite` após validar a integridade e as tabelas básicas. Trate qualquer saída diferente de zero como falha do agendamento.
2. Para a cópia a ser restaurada, coordene o backup com a cópia dos uploads em um intervalo sem alterações nesses dados. Registre os nomes das cópias e mantenha os arquivos fora da raiz pública, com uma cópia externa. Guarde o keyring correspondente separadamente com o acesso previsto para recuperação.
3. Restaure o SQLite como `courtmanager.sqlite` e os uploads nos diretórios de uma instância isolada. Verifique a integridade, a leitura dos registros cifrados, o login de um operador autorizado e uma imagem da arena. Registre versão, data, duração e resultado antes de marcar o ensaio do destino como concluído.

Detalhes: [operação de segurança](../historico/security-operations-2026-09-21.md) e [homologação](../historico/HOMOLOGACAO.md).
