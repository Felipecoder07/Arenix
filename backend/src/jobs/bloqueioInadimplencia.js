const logger = require('../utils/safeLogger').forModule('bloqueioInadimplencia');
const db = require('../config/database');
const { overdueInvoice, billingWindow } = require('../services/saasDelinquencyService');

/**
 * Job de Bloqueio Automático por Inadimplência (RN-13)
 * Verifica faturas com status 'Pendente' ou 'Atrasada' vencidas há mais que dias_tolerancia_bloqueio.
 * Bloqueia as arenas afetadas (status = 0) e gera logs de auditoria.
 */
async function executarBloqueioInadimplencia() {
  try {
    return await db.transaction(async () => {
      const [diasTolerancia, hoje] = await billingWindow();
      // 2. Buscar arenas ativas com faturas vencidas além do prazo de tolerância
      const arenasInadimplentes = await db.allAsync(`
        SELECT DISTINCT a.id, a.nome, f.id as fatura_id, f.data_vencimento
        FROM Arenas a
        JOIN FaturasSaaS f ON f.tenant_id = a.id
        WHERE a.status = 1
          AND a.plano_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM ArenaClosures c WHERE c.tenant_id=a.id)
          AND ${overdueInvoice}
      `, [diasTolerancia, hoje]);

      let bloqueadasCount = 0;

      for (const item of arenasInadimplentes) {
        // Bloquear arena
        const changed = await db.runAsync("UPDATE Arenas SET status = 0, motivo_bloqueio = 'inadimplencia' WHERE id = ? AND status = 1", [item.id]);

        // Atualizar status da fatura para 'Atrasada' se ainda estiver 'Pendente'
        await db.runAsync("UPDATE FaturasSaaS SET status = 'Atrasada' WHERE id = ?", [item.fatura_id]);

        if (changed.changes) {
          await db.runAsync('INSERT INTO LogsAuditoria (tenant_id, evento, detalhes) VALUES (?, ?, ?)',
            [item.id, 'SaaS: Bloqueio Automático por Inadimplência',
              `Fatura #${item.fatura_id}, vencida em ${item.data_vencimento}. Tolerância de ${diasTolerancia} dias.`]);
        }

        bloqueadasCount += changed.changes;
      }

      logger.log(`[Job Cron] Bloqueio por inadimplência concluído. Arenas bloqueadas: ${bloqueadasCount}`);
      return { processadas: arenasInadimplentes.length, bloqueadas: bloqueadasCount, diasTolerancia };
    });
  } catch (error) {
    logger.error('[Job Cron Error] Falha ao executar bloqueio por inadimplência:', error);
    throw error;
  }
}

module.exports = { executarBloqueioInadimplencia };
