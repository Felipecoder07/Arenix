import { useCallback, useEffect, useRef, useState } from 'react';
import type { SaaSInvoice } from '../types/api';
import { formatBRL, formatDate, formatDateTime } from '../data/mock';
import { apiFetch } from '../utils/apiFetch';
import { Button, Modal } from './ui';

type Attempt = {
  estado: string;
  estado_provedor: string | null;
  ultima_consulta_em: number | null;
  proxima_consulta_em: number | null;
  consultas: number;
  diagnostico?: { category?: string; http_status?: number; cause_codes?: string[] } | null;
};

type InvoiceDetail = {
  id: number;
  valor: number;
  status: string;
  data_vencimento: string;
  data_pagamento: string | null;
  metodo_pagamento: string | null;
  operador: string | null;
  arena_nome: string;
  gateway_ref: string | null;
  pode_consultar: boolean;
  tentativa?: Attempt | null;
};

const localStatus = new Map([
  ['creating', 'Em criação'], ['unknown', 'Sem confirmação'], ['pending', 'Pendente'],
  ['paid', 'Pago'], ['failed', 'Falhou'], ['refunded', 'Estornado'],
]);
const providerStatus = new Map([
  ['pending', 'Pendente'], ['in_process', 'Em análise'], ['authorized', 'Autorizado'],
  ['approved', 'Aprovado'], ['rejected', 'Recusado'], ['cancelled', 'Cancelado'],
  ['refunded', 'Estornado'], ['charged_back', 'Contestado'],
]);
const diagnosis = new Map([
  ['PIX_INVALID_REQUEST', 'Dados da cobrança inválidos.'],
  ['PIX_PROVIDER_REJECTED', 'O provedor recusou a cobrança.'],
  ['PIX_RECONCILIATION_PENDING', 'O resultado da cobrança segue em verificação.'],
  ['PIX_LEGACY_REVIEW_REQUIRED', 'A cobrança antiga precisa de conferência no Mercado Pago.'],
  ['PIX_MANUAL_SETTLEMENT_REVIEW', 'Pagamento do provedor requer conferência com a baixa manual registrada.'],
  ['PIX_PROVIDER_UNAVAILABLE', 'O provedor está temporariamente indisponível.'],
  ['PIX_PROVIDER_TIMEOUT', 'O provedor não respondeu a tempo.'],
  ['PIX_PROVIDER_INVALID_RESPONSE', 'A resposta do provedor não pôde ser validada.'],
  ['PIX_INVOICE_REFERENCE_MISMATCH', 'A referência recebida diverge da cobrança associada à fatura.'],
  ['PIX_INTERNAL_ERROR', 'O Arenix não conseguiu concluir a verificação.'],
]);

function formatTimestamp(value: number | null) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? formatDateTime(date.toISOString()) : '—';
}

function Detail({ label, value }: Readonly<{ label: string; value: string | number }>) {
  return <div className="min-w-0"><dt className="text-xs text-muted">{label}</dt><dd className="break-words text-sm font-medium text-charcoal">{value}</dd></div>;
}

export function MasterInvoiceReconciliation({ invoice, onClose, onUpdated }: Readonly<{
  invoice: SaaSInvoice;
  onClose: () => void;
  onUpdated: () => void;
}>) {
  const [detail, setDetail] = useState<InvoiceDetail | null>(null);
  const [pending, setPending] = useState<'GET' | 'POST' | null>('GET');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const request = useRef<AbortController | null>(null);

  const loadDetail = useCallback(async (method: 'GET' | 'POST') => {
    if (request.current) return null;
    const controller = new AbortController();
    request.current = controller;
    const fallback = method === 'POST'
      ? 'Não foi possível confirmar a consulta. Atualize os detalhes e tente novamente.'
      : 'Não foi possível carregar os detalhes da fatura.';
    setPending(method);
    setError('');
    setNotice('');
    try {
      const response = await apiFetch(`/api/saas/faturas/${invoice.id}/conciliacao`, { method, signal: controller.signal });
      const data = await response.json().catch(() => null);
      if (controller.signal.aborted) return null;
      if (!response.ok || data?.id !== invoice.id) {
        setError(typeof data?.error === 'string' ? data.error : fallback);
        return null;
      }
      const nextDetail: InvoiceDetail = data;
      setDetail(nextDetail);
      return nextDetail;
    } catch {
      if (!controller.signal.aborted) setError(fallback);
      return null;
    } finally {
      if (request.current === controller) {
        request.current = null;
        setPending(null);
      }
    }
  }, [invoice.id]);

  useEffect(() => {
    void loadDetail('GET');
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [loadDetail]);

  const consult = async () => {
    if (!detail?.pode_consultar) return;
    const result = await loadDetail('POST');
    if (!result) return;
    const attemptCount = result.tentativa?.consultas ?? 0;
    if (attemptCount > (detail.tentativa?.consultas ?? 0)) {
      setNotice('Uma nova consulta foi registrada. Confira a situação e o diagnóstico abaixo.');
    } else {
      setNotice('A situação da fatura foi atualizada. Nenhuma nova consulta foi registrada.');
    }
    onUpdated();
  };

  const close = () => {
    if (pending !== 'POST') onClose();
  };

  const attempt = detail?.tentativa;
  const diagnostic = attempt?.diagnostico;
  const causeCodes = diagnostic?.cause_codes?.filter(code => /^\d{1,8}$/.test(code)).join(', ');
  const diagnosticLabel = diagnostic?.category ? diagnosis.get(diagnostic.category) ?? 'A verificação precisa de revisão.' : null;

  return (
    <Modal open onClose={close} title={`Detalhes da fatura #${invoice.id}`} description={detail?.arena_nome ?? invoice.arena_nome}
      footer={<>
        {detail && <Button variant="ghost" onClick={() => void loadDetail('GET')} disabled={pending !== null}>Atualizar detalhes</Button>}
        {detail?.pode_consultar && <Button variant="primary" onClick={() => void consult()} disabled={pending !== null}>
          {pending === 'POST' ? 'Consultando…' : 'Consultar Mercado Pago'}
        </Button>}
      </>}
    >
      <div className="space-y-4" aria-busy={pending !== null}>
        {pending === 'GET' && !detail && <p role="status" className="text-sm text-muted">Carregando detalhes da fatura…</p>}
        {error && <div className="space-y-2">
          <p role="alert" className="text-sm text-danger">{error}</p>
          {!detail && <Button size="sm" onClick={() => void loadDetail('GET')} disabled={pending !== null}>Tentar novamente</Button>}
        </div>}
        {notice && <p role="status" className="text-sm text-charcoal">{notice}</p>}
        {detail && <>
          <dl className="grid grid-cols-2 gap-3">
            <Detail label="Valor" value={formatBRL(detail.valor)} />
            <Detail label="Vencimento" value={formatDate(detail.data_vencimento)} />
            <Detail label="Situação da fatura" value={detail.status} />
            <Detail label="Data da baixa" value={formatDate(detail.data_pagamento ?? undefined)} />
            <Detail label="Origem da baixa" value={detail.data_pagamento || detail.status === 'Paga' ? detail.metodo_pagamento || 'Não registrada' : '—'} />
            {detail.metodo_pagamento === 'Manual' && <Detail label="Operador da baixa manual" value={detail.operador || 'Não identificado'} />}
            <Detail label="Referência Mercado Pago" value={detail.gateway_ref ?? '—'} />
          </dl>

          <section className="space-y-3 border-t border-border-passive pt-4" aria-label="Tentativa de cobrança Pix">
            <h4 className="text-sm font-semibold text-charcoal">Tentativa de cobrança Pix</h4>
            {attempt ? <>
              <dl className="grid grid-cols-2 gap-3">
                <Detail label="Estado da tentativa" value={localStatus.get(attempt.estado) ?? 'Não identificado'} />
                <Detail label="Estado no provedor" value={providerStatus.get(attempt.estado_provedor ?? '') ?? '—'} />
                <Detail label="Última consulta" value={formatTimestamp(attempt.ultima_consulta_em)} />
                <Detail label="Próxima consulta" value={formatTimestamp(attempt.proxima_consulta_em)} />
                <Detail label="Consultas realizadas" value={attempt.consultas} />
              </dl>
              {diagnosticLabel && <p className="text-sm text-muted">{diagnosticLabel}</p>}
              {(diagnostic?.http_status || causeCodes) && <dl className="grid grid-cols-2 gap-3">
                {diagnostic?.http_status && <Detail label="Status HTTP do provedor" value={diagnostic.http_status} />}
                {causeCodes && <Detail label="Códigos do provedor" value={causeCodes} />}
              </dl>}
              {attempt.proxima_consulta_em && attempt.proxima_consulta_em > Date.now() && <p className="text-sm text-muted">Uma nova consulta pode ser feita a partir do horário indicado.</p>}
            </> : <p className="text-sm text-muted">Nenhuma tentativa de Pix vinculada a esta fatura.</p>}
          </section>
        </>}
      </div>
    </Modal>
  );
}
