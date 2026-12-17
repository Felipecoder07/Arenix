const logger = require('../utils/safeLogger').forModule('init_db');
const db = require('./database');

const queueSchema = (run, get, all) => {
    // Tabela Arenas (Empresas/Locais)
    run(`
      CREATE TABLE IF NOT EXISTS Arenas (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        nome TEXT NOT NULL,
        endereco TEXT,
        telefone TEXT,
        email TEXT,
        notif_reserva_email INTEGER DEFAULT 1,
        notif_reserva_whatsapp INTEGER DEFAULT 0,
        notif_cancelamento_email INTEGER DEFAULT 1,
        notif_pagamento_email INTEGER DEFAULT 1,
        alerta_pagamento_minutos INTEGER DEFAULT 30,
        horario_abertura TEXT DEFAULT '06:00',
        horario_fechamento TEXT DEFAULT '23:00',
        status INTEGER DEFAULT 1,
        criado_em DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `);

    run("ALTER TABLE Arenas ADD COLUMN horario_abertura TEXT DEFAULT '06:00'");
    run("ALTER TABLE Arenas ADD COLUMN horario_fechamento TEXT DEFAULT '23:00'");
    run("ALTER TABLE Arenas ADD COLUMN chave_pix TEXT");
    run("ALTER TABLE Arenas ADD COLUMN titular_pix TEXT");
    run("ALTER TABLE Arenas ADD COLUMN cidade_pix TEXT DEFAULT 'SAO PAULO'");
    run("ALTER TABLE Arenas ADD COLUMN pix_checkout_mode TEXT DEFAULT 'auto'");
    run("ALTER TABLE Arenas ADD COLUMN foto_capa TEXT");

    // Tabela Usuarios (Admin, Gerente, Recepcionista)
    run(`
      CREATE TABLE IF NOT EXISTS Usuarios (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tenant_id INTEGER,
        cliente_id INTEGER,
        nome TEXT NOT NULL,
        email TEXT UNIQUE NOT NULL,
        senha_hash TEXT NOT NULL,
        perfil TEXT CHECK(perfil IN ('Administrador', 'Gerente', 'Recepcionista', 'Cliente', 'SuperAdmin')) NOT NULL,
        two_factor_secret TEXT,
        ativo INTEGER DEFAULT 1,
        criado_em DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (tenant_id) REFERENCES Arenas(id),
        FOREIGN KEY (cliente_id) REFERENCES Clientes(id)
      )
    `);

    // Tabela SessoesAtivas
    run(`
      CREATE TABLE IF NOT EXISTS SessoesAtivas (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        usuario_id INTEGER NOT NULL,
        tenant_id INTEGER,
        token TEXT UNIQUE NOT NULL,
        ip TEXT,
        user_agent TEXT,
        criado_em DATETIME DEFAULT CURRENT_TIMESTAMP,
        ultimo_acesso DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Migração automática e atualização de 2FA
    run("ALTER TABLE Usuarios ADD COLUMN two_factor_secret TEXT");

    // Migrações para recuperação de senha
    run("ALTER TABLE Usuarios ADD COLUMN reset_password_token TEXT");
    run("ALTER TABLE Usuarios ADD COLUMN reset_password_expires DATETIME");

    // Tabela Clientes (sem restrição UNIQUE global no e-mail/cpf para suporte multiarena)
    run(`
      CREATE TABLE IF NOT EXISTS Clientes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tenant_id INTEGER NOT NULL DEFAULT 1,
        nome TEXT NOT NULL,
        telefone TEXT,
        email TEXT,
        cpf TEXT,
        ativo INTEGER DEFAULT 1,
        criado_em DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (tenant_id) REFERENCES Arenas (id)
      )
    `);

    // Migração automática: adiciona colunas em Clientes se não existirem
    run("ALTER TABLE Clientes ADD COLUMN ativo INTEGER DEFAULT 1");
    run("ALTER TABLE Clientes ADD COLUMN avatar_url TEXT");


    // Tabela Quadras
    run(`
      CREATE TABLE IF NOT EXISTS Quadras (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tenant_id INTEGER DEFAULT 1,
        nome TEXT NOT NULL,
        tipo TEXT,
        preco_base INTEGER NOT NULL, -- em centavos
        hora_abertura TIME DEFAULT '07:00',
        hora_fechamento TIME DEFAULT '22:00',
        status TEXT DEFAULT 'Ativa',
        criado_em DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Migração automática: adiciona modalidades em Quadras se não existir
    run("ALTER TABLE Quadras ADD COLUMN modalidades TEXT DEFAULT '[\"Beach Tennis\", \"Vôlei de Praia\", \"Futevôlei\"]'");

    // Tabela Reservas
    run(`
      CREATE TABLE IF NOT EXISTS Reservas (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tenant_id INTEGER DEFAULT 1,
        cliente_id INTEGER NOT NULL,
        quadra_id INTEGER NOT NULL,
        data_reserva DATE NOT NULL,
        hora_inicio TIME NOT NULL,
        hora_fim TIME NOT NULL,
        valor_total INTEGER NOT NULL, -- em centavos
        status TEXT DEFAULT 'Confirmada', 
        status_pagamento TEXT DEFAULT 'Pendente',
        motivo_cancelamento_id INTEGER,
        observacoes_cancelamento TEXT,
        criado_por INTEGER,
        criado_em DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (cliente_id) REFERENCES Clientes (id),
        FOREIGN KEY (quadra_id) REFERENCES Quadras (id),
        FOREIGN KEY (criado_por) REFERENCES Usuarios (id)
      )
    `);

    run("ALTER TABLE Reservas ADD COLUMN codigo_validacao_cancelamento TEXT");
    run("ALTER TABLE Reservas ADD COLUMN grupo_id TEXT");
    run("ALTER TABLE Reservas ADD COLUMN esporte TEXT DEFAULT 'Geral'");
    run("ALTER TABLE Reservas ADD COLUMN pix_checkout_mode TEXT");
    run("ALTER TABLE Reservas ADD COLUMN pix_copia_cola TEXT");

    // Tabela Pagamentos
    run(`
      CREATE TABLE IF NOT EXISTS Pagamentos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        reserva_id INTEGER NOT NULL,
        valor INTEGER NOT NULL, -- em centavos
        metodo TEXT NOT NULL,
        registrado_por INTEGER,
        registrado_em DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (reserva_id) REFERENCES Reservas (id),
        FOREIGN KEY (registrado_por) REFERENCES Usuarios (id)
      )
    `);

    // Tabela TransacoesGateway
    run(`
      CREATE TABLE IF NOT EXISTS TransacoesGateway (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        reserva_id INTEGER NOT NULL,
        gateway_ref TEXT NOT NULL UNIQUE,
        valor INTEGER NOT NULL, -- em centavos
        status TEXT NOT NULL,
        metodo TEXT NOT NULL,
        criado_em DATETIME DEFAULT CURRENT_TIMESTAMP,
        atualizado_em DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (reserva_id) REFERENCES Reservas (id)
      )
    `);

    // Tabela Bloqueios
    run(`
      CREATE TABLE IF NOT EXISTS Bloqueios (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        quadra_id INTEGER NOT NULL,
        data_bloqueio DATE NOT NULL,
        hora_inicio TIME NOT NULL,
        hora_fim TIME NOT NULL,
        motivo TEXT NOT NULL,
        criado_por INTEGER,
        criado_em DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (quadra_id) REFERENCES Quadras (id),
        FOREIGN KEY (criado_por) REFERENCES Usuarios (id)
      )
    `);

    // Tabela Motivos de Cancelamento
    run(`
      CREATE TABLE IF NOT EXISTS MotivosCancelamento (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tenant_id INTEGER,
        motivo TEXT NOT NULL,
        criado_em DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (tenant_id) REFERENCES Arenas (id)
      )
    `);

    // Logs Auditoria (Imutáveis)
    run(`
      CREATE TABLE IF NOT EXISTS LogsAuditoria (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tenant_id INTEGER,
        usuario_id INTEGER,
        evento TEXT NOT NULL,
        detalhes TEXT,
        ip TEXT,
        criado_em DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (tenant_id) REFERENCES Arenas (id)
      )
    `);

    // Tabela de Comunicados/Banners do SaaS
    run(`
      CREATE TABLE IF NOT EXISTS ComunicadosSaaS (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        mensagem TEXT NOT NULL,
        destino TEXT NOT NULL,
        canal TEXT NOT NULL,
        criado_em DATETIME DEFAULT CURRENT_TIMESTAMP,
        expira_em DATETIME NOT NULL,
        ativo INTEGER DEFAULT 1
      )
    `);

    run("ALTER TABLE ComunicadosSaaS ADD COLUMN agendado_em TEXT");
    run("ALTER TABLE ComunicadosSaaS ADD COLUMN estado TEXT NOT NULL DEFAULT 'publicado'");
    run(`CREATE TABLE IF NOT EXISTS ComunicadoEntregas (
      comunicado_id INTEGER NOT NULL REFERENCES ComunicadosSaaS(id),
      email TEXT NOT NULL, estado TEXT NOT NULL DEFAULT 'pendente',
      PRIMARY KEY (comunicado_id, email)
    )`);

    // --- MÓDULO SAAS (BILLING) ---

    // Planos do SaaS
    run(`
      CREATE TABLE IF NOT EXISTS PlanosSaaS (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        nome TEXT NOT NULL,
        max_quadras INTEGER NOT NULL,
        max_usuarios INTEGER NOT NULL,
        valor_mensal INTEGER NOT NULL, -- em centavos
        valor_anual INTEGER DEFAULT 0, -- em centavos
        criado_em DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // População Inicial de Planos Default
    get('SELECT COUNT(*) as count FROM PlanosSaaS', (err, row) => {
      if (row && row.count === 0) {
        run("INSERT INTO PlanosSaaS (nome, max_quadras, max_usuarios, valor_mensal, valor_anual) VALUES ('Basic', 2, 3, 4999, 3999)");
        run("INSERT INTO PlanosSaaS (nome, max_quadras, max_usuarios, valor_mensal, valor_anual) VALUES ('Pro', 5, 10, 7999, 6399)");
        run("INSERT INTO PlanosSaaS (nome, max_quadras, max_usuarios, valor_mensal, valor_anual) VALUES ('Enterprise', 999, 999, 49990, 39990)");
      }
    });

    // Faturas Mensais do SaaS
    run(`
      CREATE TABLE IF NOT EXISTS FaturasSaaS (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tenant_id INTEGER NOT NULL,
        plano_id INTEGER NOT NULL,
        valor INTEGER NOT NULL, -- em centavos
        data_vencimento DATE NOT NULL,
        data_pagamento DATE,
        status TEXT DEFAULT 'Pendente', -- Pendente, Paga, Atrasada
        gateway_ref TEXT UNIQUE,         -- ID da transação no Mercado Pago
        copia_cola TEXT,                 -- Código Pix copia e cola
        qr_expira_em DATETIME,           -- Expiração do QR Code (24h após geração)
        metodo_pagamento TEXT,           -- Ex: 'Pix Online', 'Manual'
        registrado_por INTEGER,
        criado_em DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (tenant_id) REFERENCES Arenas (id),
        FOREIGN KEY (plano_id) REFERENCES PlanosSaaS (id),
        FOREIGN KEY (registrado_por) REFERENCES Usuarios (id)
      )
    `);

    // Configurações Globais do SaaS
    run(`
      CREATE TABLE IF NOT EXISTS ConfiguracoesSaaS (
        chave TEXT PRIMARY KEY,
        valor TEXT NOT NULL,
        atualizado_em DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Configuração Default
    get("SELECT COUNT(*) as count FROM ConfiguracoesSaaS WHERE chave = 'dias_tolerancia_bloqueio'", (err, row) => {
      if (row && row.count === 0) {
        run("INSERT INTO ConfiguracoesSaaS (chave, valor) VALUES ('dias_tolerancia_bloqueio', '5')");
      }
    });
    get("SELECT COUNT(*) as count FROM ConfiguracoesSaaS WHERE chave = 'dias_trial'", (err, row) => {
      if (row && row.count === 0) {
        run("INSERT INTO ConfiguracoesSaaS (chave, valor) VALUES ('dias_trial', '14')");
      }
    });
    get("SELECT COUNT(*) as count FROM ConfiguracoesSaaS WHERE chave = 'manutencao_ativa'", (err, row) => {
      if (row && row.count === 0) {
        run("INSERT INTO ConfiguracoesSaaS (chave, valor) VALUES ('manutencao_ativa', '0')");
      }
    });
    get("SELECT COUNT(*) as count FROM ConfiguracoesSaaS WHERE chave = 'manutencao_mensagem'", (err, row) => {
      if (row && row.count === 0) {
        run("INSERT INTO ConfiguracoesSaaS (chave, valor) VALUES ('manutencao_mensagem', 'Estamos em manutenção programada. Voltamos em instantes.')");
      }
    });

    // Access Token pessoal do Master para RECEBER pagamentos das mensalidades das arenas
    // DIFERENTE do Client ID/Secret (que são para OAuth dos tenants)
    get("SELECT COUNT(*) as count FROM ConfiguracoesSaaS WHERE chave = 'mp_master_access_token'", (err, row) => {
      if (row && row.count === 0) {
        run("INSERT INTO ConfiguracoesSaaS (chave, valor) VALUES ('mp_master_access_token', '')");
      }
    });

    // Sem linha padrão: um valor vazio é uma desativação explícita e impediria
    // a leitura de MERCADO_PAGO_WEBHOOK_SECRET em uma instalação nova.

    // Dias de tolerância antes de limpar cadastros fantasma (nunca pagaram)
    get("SELECT COUNT(*) as count FROM ConfiguracoesSaaS WHERE chave = 'dias_abandono_cadastro'", (err, row) => {
      if (row && row.count === 0) {
        run("INSERT INTO ConfiguracoesSaaS (chave, valor) VALUES ('dias_abandono_cadastro', '7')");
      }
    });

    // Seed de Motivos de Cancelamento Globais (tenant_id = NULL ou 0)
    get("SELECT COUNT(*) as count FROM MotivosCancelamento WHERE tenant_id IS NULL OR tenant_id = 0", (err, row) => {
      if (row && row.count === 0) {
        run("INSERT INTO MotivosCancelamento (tenant_id, motivo) VALUES (NULL, 'Preço muito alto')");
        run("INSERT INTO MotivosCancelamento (tenant_id, motivo) VALUES (NULL, 'Mudei de sistema')");
        run("INSERT INTO MotivosCancelamento (tenant_id, motivo) VALUES (NULL, 'Arena fechou')");
        run("INSERT INTO MotivosCancelamento (tenant_id, motivo) VALUES (NULL, 'Falta de recursos')");
      }
    });

    // Migrações em Arenas (Tratando erro caso colunas já existam)
    run("ALTER TABLE Arenas ADD COLUMN plano_id INTEGER REFERENCES PlanosSaaS(id)");
    run("ALTER TABLE Arenas ADD COLUMN dia_vencimento INTEGER DEFAULT 10", (err) => {
      // Se não deu erro ao adicionar a coluna (foi adicionada agora), seta o plano 1 para todos
      if (!err) {
        run("UPDATE Arenas SET plano_id = 1 WHERE plano_id IS NULL AND EXISTS (SELECT 1 FROM PlanosSaaS WHERE id = 1)");
      }
    });
    run("ALTER TABLE Arenas ADD COLUMN gateway_device_id TEXT");
    run("ALTER TABLE Arenas ADD COLUMN gateway_access_token TEXT");
    run("ALTER TABLE Arenas ADD COLUMN gateway_public_key TEXT");
    
    // Migração da Coluna Slug Único para Links Públicos
    run("ALTER TABLE Arenas ADD COLUMN slug TEXT", () => {
      all("SELECT id, nome FROM Arenas WHERE slug IS NULL OR slug = ''", (err, rows) => {
        if (rows && rows.length > 0) {
          rows.forEach(r => {
            const clean = (r.nome || '')
              .toLowerCase()
              .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
              .replace(/[^a-z0-9]+/g, '-')
              .replace(/^-+|-+$/g, '');
            const slug = clean || `arena-${r.id}`;
            run("UPDATE Arenas SET slug = ? WHERE id = ?", [slug, r.id]);
          });
        }
      });
    });
    run("ALTER TABLE Arenas ADD COLUMN fuso_horario TEXT DEFAULT 'America/Sao_Paulo'");
    // trial_expira_em: data em que o período de trial da arena encerra.
    // NULL = arena nunca teve trial ou trial foi encerrado manualmente.
    // Enquanto trial_expira_em > date('now'), o cron não gera fatura para esta arena.
    run("ALTER TABLE Arenas ADD COLUMN trial_expira_em DATE");

    run("ALTER TABLE Arenas ADD COLUMN ciclo_cobranca TEXT DEFAULT 'mensal'");
    run("ALTER TABLE Arenas ADD COLUMN motivo_bloqueio TEXT");
    run("ALTER TABLE Arenas ADD COLUMN assinatura_encerra_em DATE");
    run("ALTER TABLE Arenas ADD COLUMN assinatura_cancelada_em TEXT");
    run("ALTER TABLE Arenas ADD COLUMN fatura_plano_pendente_id INTEGER");
    run("ALTER TABLE Arenas ADD COLUMN plano_agendado_id INTEGER");
    run("ALTER TABLE Arenas ADD COLUMN plano_agendado_ciclo TEXT");
    run("ALTER TABLE Arenas ADD COLUMN plano_agendado_inicio DATE");
    run("ALTER TABLE Arenas ADD COLUMN plano_agendado_valor INTEGER");
    run("ALTER TABLE Arenas ADD COLUMN plano_agendado_fatura_id INTEGER");
    run("ALTER TABLE Arenas ADD COLUMN plano_agendado_impedimento TEXT");

    // Migrações de FaturasSaaS — adiciona colunas de Pix para bancos existentes (idempotentes)
    // Nota: SQLite não suporta UNIQUE em ALTER TABLE ADD COLUMN; unicidade garantida pela lógica da aplicação.
    run("ALTER TABLE FaturasSaaS ADD COLUMN gateway_ref TEXT");
    run("ALTER TABLE FaturasSaaS ADD COLUMN copia_cola TEXT");
    run("ALTER TABLE FaturasSaaS ADD COLUMN qr_expira_em DATETIME");
    run("ALTER TABLE FaturasSaaS ADD COLUMN metodo_pagamento TEXT");
    run("ALTER TABLE FaturasSaaS ADD COLUMN ciclo TEXT DEFAULT 'mensal'");
    run("ALTER TABLE FaturasSaaS ADD COLUMN descricao TEXT");
    run("ALTER TABLE FaturasSaaS ADD COLUMN periodo_fim DATE");
    run("ALTER TABLE FaturasSaaS ADD COLUMN ajuste_plano TEXT");
    run("ALTER TABLE FaturasSaaS ADD COLUMN ajuste_valido_ate DATE");
    run("ALTER TABLE FaturasSaaS ADD COLUMN cobertura_substituida_em DATE");
    run("ALTER TABLE FaturasSaaS ADD COLUMN gateway_estornado_ref TEXT");
    run("ALTER TABLE FaturasSaaS ADD COLUMN cancelada_por_encerramento INTEGER NOT NULL DEFAULT 0");
    
    // Tabelas para fluxo OAuth Seguro
    run(`
      CREATE TABLE IF NOT EXISTS OAuthStates (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        state TEXT UNIQUE NOT NULL,
        tenant_id INTEGER NOT NULL,
        usuario_id INTEGER,
        expira_em DATETIME NOT NULL,
        usado INTEGER DEFAULT 0,
        criado_em DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (tenant_id) REFERENCES Arenas(id)
      )
    `);

    run(`
      CREATE TABLE IF NOT EXISTS ClientMemberships (
        cliente_id INTEGER NOT NULL,
        tenant_id INTEGER NOT NULL,
        usuario_id INTEGER NOT NULL,
        verified INTEGER DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (cliente_id, tenant_id, usuario_id),
        FOREIGN KEY (cliente_id) REFERENCES Clientes(id) ON DELETE CASCADE,
        FOREIGN KEY (tenant_id) REFERENCES Arenas(id) ON DELETE CASCADE,
        FOREIGN KEY (usuario_id) REFERENCES Usuarios(id) ON DELETE CASCADE
      )
    `);

    run(`
      CREATE TABLE IF NOT EXISTS OAuthCodesUsados (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code TEXT UNIQUE NOT NULL,
        tenant_id INTEGER,
        criado_em DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `);

};

let initialization;

function initDb() {
  if (initialization) return initialization;

  initialization = new Promise((resolve, reject) => {
    let pending = 1;
    let firstError;
    const finish = () => {
      if (--pending > 0) return;
      if (firstError) reject(firstError);
      else resolve();
    };

    // Count nested seed and migration queries as well as the initial DDL.
    const track = method => (sql, ...args) => {
      const callback = typeof args.at(-1) === 'function' ? args.pop() : undefined;
      pending++;
      try {
        db[method](sql, ...args, (error, row) => {
          const duplicateColumn = method === 'run' && /^ALTER TABLE /i.test(sql)
            && error?.code === 'SQLITE_ERROR' && /duplicate column name/i.test(error.message);
          if (error && !duplicateColumn) firstError ||= error;
          try {
            callback?.(error, row);
          } catch (failure) {
            firstError ||= failure;
          } finally {
            finish();
          }
        });
      } catch (error) {
        firstError ||= error;
        finish();
      }
    };

    try {
      db.serialize(() => queueSchema(track('run'), track('get'), track('all')));
    } catch (error) {
      firstError ||= error;
    } finally {
      finish();
    }
  });

  // Older local callers enqueue their own queries immediately after initDb().
  // Keep the original promise available to callers that need to await readiness.
  const ready = initialization;
  ready.then(() => {
    initialization = undefined;
    logger.log('Tabelas base criadas com sucesso!');
  }, error => {
    initialization = undefined;
    logger.error(error);
  });
  return ready;
}

module.exports = initDb;
