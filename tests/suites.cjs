const suites = {
  backend: { name: 'backend-tests', directory: 'backend', script: 'test' },
  painel: { name: 'frontend-tests', directory: 'frontend', script: 'test' },
  portal: { name: 'cliente-tests', directory: 'tela cliente', script: 'test' },
  operacao: { name: 'operacao-tests', directory: '.', script: 'test:operacao' }
};

const flows = {
  cadastro: {
    description: 'Cadastro comercial, convites e ativação',
    backend: ['public_arena_signup', 'public_plan_prices', 'arena_atomic', 'activation', 'master_arena_invite', 'master_final_browser'],
    painel: ['PublicArenaSignup', 'MasterArenaAtomic']
  },
  master: {
    description: 'Arenas, financeiro SaaS, acessos, métricas, auditoria e comunicados',
    backend: ['master_final_browser', 'master_arena_invite', 'master_arena_audit', 'master_billing_operations',
      'master_sessions', 'master_metrics', 'master_stage4', 'master_trial', 'email_delivery_status'],
    painel: ['MasterArenaAtomic', 'MasterBilling', 'MasterInvoiceReconciliation', 'MasterStage4', 'MasterDashboard', 'MasterComunicacao']
  },
  gestor: {
    description: 'Quadras, agenda, clientes, relatórios, pagamentos e assinatura',
    backend: ['functional_e2e', 'reservas', 'lote2_quadras_reservas', 'block_routes_security', 'court_hours',
      'clientes_arquivar', 'pagamentos', 'manager_refund', 'dashboard_financial', 'report_limits', 'team_activity',
      'subscription_change', 'tenant_assinatura_adiantamento', 'tenant_assinatura_upgrade'],
    painel: ['AdminDashboard', 'AdminArenaConfiguracoes', 'AdminConfiguracoesQuadras', 'ArenaAccess', 'QuadraPersistence',
      'ArenaGradeInterval', 'BlockForm', 'ReservationCancellation', 'AdminCancelamentos', 'OwnershipTransfer',
      'TeamRecentActivity', 'AdminPixConfirmation', 'ManagerRefund', 'SubscriptionInvoices', 'SubscriptionPlans']
  },
  atleta: {
    description: 'Portal, identidade, reservas, checkout de visitante e recuperação de Pix',
    backend: ['functional_e2e', 'athlete_auth', 'athlete_google_deletion', 'guest_checkout', 'universal_account_multiarena', 'booking_price', 'arena_timezone'],
    painel: ['ArenaPortal', 'ArenaPortalButton'],
    portal: ['CourtSelector', 'DateCarousel', 'SlotGrid', 'StepIndicator', 'PixRecovery', 'apiFetch', 'format']
  },
  pagamentos: {
    description: 'Pix de reserva e mensalidade, conciliação, cancelamento e estorno',
    backend: ['functional_e2e', 'payment_lifecycle', 'payment_summary', 'pix_correction', 'gateway', 'guest_checkout',
      'manager_refund', 'master_billing_operations', 'saas_critical_regression', 'saas_final_review',
      'saas_calendar', 'subscription_change', 'reconciliacao_outbox', 'tenant_assinatura_adiantamento', 'tenant_assinatura_upgrade'],
    painel: ['AdminPixConfirmation', 'GatewaySettings', 'ManagerRefund', 'MasterBilling', 'MasterInvoiceReconciliation',
      'PixRecovery', 'ReservationCancellation', 'SubscriptionInvoices', 'SubscriptionPlans'],
    portal: ['PixRecovery']
  },
  seguranca: {
    description: 'Sessão, CSRF, autorização, isolamento, segredos e arquivos públicos',
    backend: ['auth', 'auth_rate_limits', 'recovery', 'cors', 'proxy_security', 'public_files', 'security_block1', 'security_block2',
      'security_browser', 'security_audit_regression', 'security_concurrency', 'security_database',
      'security_env', 'security_remediation', 'secret_rotation'],
    painel: ['apiFetch', 'ArenaAccess', 'ReauthenticationAction', 'SessionGuard', 'SessionConsumers', 'session']
  },
  navegador: {
    description: 'Jornadas em navegador real para os três perfis',
    backend: ['functional_e2e', 'master_final_browser', 'security_browser']
  },
  operacao: {
    description: 'Inicialização, backup, restauração e configuração no ambiente isolado',
    backend: ['bootstrap_master', 'homologacao_instance', 'runtime_paths', 'security_env', 'security_database'],
    operacao: []
  }
};

module.exports = { flows, suites };
