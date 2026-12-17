# Limites de login e recuperação de senha do atleta

A recuperação pública responde com HTTP 200 para endereços conhecidos e desconhecidos. Ela usava um limitador que descontava respostas de sucesso. O login por senha também concentrava o limite no IP, o que bloqueava outras contas da mesma rede.

## Implementação

- Aplicar à emissão de códigos do atleta um limite de três pedidos por e-mail normalizado e 30 por IP em 15 minutos. Contabilizar os pedidos que recebem HTTP 200. Limitar antes da emissão para evitar envio adicional e preservar o último código quando um pedido for recusado. Manter respostas equivalentes para endereços cadastrados e desconhecidos.
- Na recuperação do portal, permitir abrir o formulário de redefinição com um código já recebido, inclusive depois de recarregar a página ou receber HTTP 429.
- Compartilhar o limite de dez falhas em 15 minutos por e-mail entre painel, Minha Conta, login e cadastro do atleta. O cadastro também autentica por senha quando a conta já existe. Usar um teto separado de 60 operações de senha por IP em cinco minutos e considerar o IP resolvido pelo proxy confiável.
- Usar o armazenamento em memória já adotado pela aplicação e chaves de e-mail derivadas por HMAC. Manter contagens independentes entre login e recuperação. Se a implantação usar vários processos ou exigir continuidade dos contadores entre reinícios, validar armazenamento compartilhado com expiração.
- Validar as rotas montadas com SQLite em memória, relógio controlado e caixa de e-mail de teste. Repetir as regressões de cadastro, sessão, ativação, recuperação do Master e Google simulado.

## Critérios de aceite

| ID | Cenário | Resultado esperado |
| --- | --- | --- |
| AUT-01 | Endereço cadastrado e desconhecido, com variação de caixa e espaços | Abaixo do limite, ambos retornam HTTP 200 e a mesma mensagem. Ao atingir o limite, ambos retornam HTTP 429 e informam a espera. Somente o cadastro de teste recebe e-mail. |
| AUT-02 | Pedidos concorrentes de recuperação | No máximo três pedidos emitem códigos na janela. O último código emitido continua válido após o HTTP 429, funciona uma única vez e conserva seu prazo original. Após a janela, um novo pedido pode ser aceito. |
| AUT-03 | Limite de conta atingido em entradas diferentes | O mesmo e-mail compartilha a restrição entre painel, Minha Conta, login e cadastro do atleta. Outra conta da mesma origem consegue entrar. A conta limitada volta a entrar após a janela. |
| AUT-04 | Volume agregado de uma origem | O teto por IP se aplica a endereços diferentes. Cabeçalhos encaminhados sem proxy confiável não alteram a chave. As respostas limitadas incluem Retry-After. |
| AUT-05 | Regressões de autenticação | Cadastro novo, login válido, sessão, recuperação e convite do Master, redefinição do atleta e login simulado com Google preservam os resultados esperados. |

## Validação local em 16/12/2026

Antes da implementação, três cenários falharam na API. As falhas cobriram a contagem de pedidos aceitos, o compartilhamento do limite por conta e o teto agregado da recuperação. [Rodada anterior à correção](../../artifacts/qa-retestes/limites-autenticacao-20261216-232613/antes.log)

A rodada de regressão passou com 179 testes em 15 suítes. A rodada final de aceite passou com 15 testes, incluindo o caso adicional de logins válidos sucessivos. Passaram também a checagem TypeScript do portal e o teste do catálogo de fluxos. [Regressão](../../artifacts/qa-retestes/limites-autenticacao-20261216-232613/api.json) · [Aceite de API](../../artifacts/qa-retestes/limites-autenticacao-20261216-232613/aceite-api.json)

O Edge visível passou nos seis fluxos selecionados. O portal mostrou o limite e permitiu usar o código já recebido. O painel aceitou o login da segunda conta no mesmo IP. Também passaram as regressões de recuperação normal do atleta, Google simulado após exclusão, recuperação do Master e reenvio de convite. [Relatório do Edge](../../artifacts/qa-retestes/limites-autenticacao-20261216-232613/edge-final.json)
