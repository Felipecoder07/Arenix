const request = require('supertest');
const fixture = require('./helpers/securityFixture.cjs');
const { db, auth } = fixture;
const app = require('../src/app');

describe('Testes de Integração Financeira — Regras de Caixa, Descontos e Estornos', () => {

  beforeAll(fixture.initialize);
  beforeEach(async () => {
    await fixture.seed();
    await db.runAsync("DELETE FROM BookingCancellations");
    await db.runAsync("DELETE FROM PaymentAllocations");
    await db.runAsync("DELETE FROM Pagamentos");
    await db.runAsync("DELETE FROM Reservas");
    
    // Cadastra Reservas (100.00 e 120.00 em centavos = 10000 e 12000)
    await db.runAsync(`
      INSERT INTO Reservas (id, tenant_id, cliente_id, quadra_id, data_reserva, hora_inicio, hora_fim, valor_total, status, status_pagamento) 
      VALUES (100, 1, 1, 1, '2026-12-15', '10:00', '11:00', 10000, 'Confirmada', 'Pendente')
    `);
    await db.runAsync(`
      INSERT INTO Reservas (id, tenant_id, cliente_id, quadra_id, data_reserva, hora_inicio, hora_fim, valor_total, status, status_pagamento) 
      VALUES (200, 2, 3, 2, '2026-12-15', '10:00', '11:00', 12000, 'Confirmada', 'Pendente')
    `);
  });
  afterAll(fixture.close);

  it('Deve rejeitar o registro de pagamento com método de pagamento inválido', async () => {
    const session = await fixture.login(app, 1);
    const res = await auth(request(app).post('/api/pagamentos'), session)
      .send({
        reserva_id: 100,
        valor: 50.0,
        metodo: 'MetodoInvalido'
      });

    expect(res.statusCode).toBe(400);
    expect(res.body.error).toContain('Metodo manual invalido');
  });

  it('Deve registrar um pagamento parcial com sucesso se o método for válido', async () => {
    const session = await fixture.login(app, 1);
    const res = await auth(request(app).post('/api/pagamentos'), session)
      .send({
        reserva_id: 100,
        valor: 60.0,
        metodo: 'Pix'
      });

    expect(res.statusCode).toBe(201);
    expect(res.body).toHaveProperty('message', 'Pagamento registrado.');
    expect(res.body).toHaveProperty('saldo_devedor', 4000); // centavos
    expect(res.body).toHaveProperty('status_pagamento', 'Parcial');
  });

  it('RT-05 quita a reserva com pagamento e desconto e expõe os dois valores', async () => {
    const session = await fixture.login(app, 1);
    const data = { reserva_id: 100, valor: 90, desconto: 10, metodo: 'Dinheiro' };
    const response = await auth(request(app).post('/api/pagamentos'), session).send(data);
    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({ saldo_devedor: 0, status_pagamento: 'Pago', desconto_centavos: 1000 });
    expect(await db.allAsync('SELECT valor, desconto_centavos FROM Pagamentos WHERE reserva_id=100'))
      .toEqual([{ valor: 9000, desconto_centavos: 1000 }]);
    const cash = await auth(request(app).get('/api/pagamentos/reservas'), session).query({ status: 'Pago', data: '2026-12-15' });
    expect(cash.status).toBe(200);
    expect(cash.body).toEqual([expect.objectContaining({ id: 100, valor_total: 9000, desconto_centavos: 1000, total_pago: 9000, saldo_devedor: 0 })]);
    const report = await auth(request(app).get('/api/relatorios/faturamento'), session).query({ data_inicio: '2026-12-15', data_fim: '2026-12-15' });
    expect(report.status).toBe(200);
    expect(report.body.reservas).toEqual([expect.objectContaining({ id: 100, valor_total: 90, desconto: 10, total_pago: 90, status_pagamento: 'Pago' })]);
  });

  it('RT-05 repete uma baixa parcial concorrente sem duplicar pagamento ou desconto', async () => {
    const session = await fixture.login(app, 1);
    const submit = data => auth(request(app).post('/api/pagamentos'), session)
      .set('Idempotency-Key', 'fixture-desconto-concorrente').send({ reserva_id: 100, valor: 40, desconto: 10, metodo: 'Dinheiro', ...data });
    const [first, retry] = await Promise.all([submit({}), submit({})]);
    expect(first.status).toBe(201);
    expect(retry.status).toBe(201);
    expect(retry.body.pagamento_id).toBe(first.body.pagamento_id);
    expect(retry.body.saldo_devedor).toBe(5000);
    expect((await submit({ valor: 30 })).status).toBe(409);
    expect(await db.getAsync('SELECT valor_total FROM Reservas WHERE id=100')).toEqual({ valor_total: 9000 });
    expect(await db.allAsync('SELECT valor, desconto_centavos FROM Pagamentos WHERE reserva_id=100'))
      .toEqual([{ valor: 4000, desconto_centavos: 1000 }]);
  });

  it.each([
    { caso: 'sem desconto', total: 10000, anterior: 0, valor: 25.5, desconto: 0, saldo: 7450, actor: 1 },
    { caso: 'quitação com centavos', total: 12999, anterior: 0, valor: 99.49, desconto: 30.50, saldo: 0, actor: 1 },
    { caso: 'saldo de um centavo', total: 3, anterior: 0, valor: 0.01, desconto: 0.01, saldo: 1, actor: 1 },
    { caso: 'reserva com baixa anterior', total: 10000, anterior: 3575, valor: 54, desconto: 10.25, saldo: 0, actor: 1 },
    { caso: 'desconto no limite de 30% do gerente', total: 10000, anterior: 0, valor: 70, desconto: 30, saldo: 0, actor: 6 },
    { caso: 'desconto do gerente em reserva com total fracionado', total: 10001, anterior: 0, valor: 70.01, desconto: 30, saldo: 0, actor: 6 },
  ])('RT-05 calcula o saldo sem arredondar centavos para $caso', async ({ total, anterior, valor, desconto, saldo, actor }) => {
    await db.runAsync('UPDATE Reservas SET valor_total=? WHERE id=100', [total]);
    if (anterior) {
      await db.runAsync("INSERT INTO Pagamentos(reserva_id,valor,metodo) VALUES (100,?,'Dinheiro')", [anterior]);
      await db.runAsync("UPDATE Reservas SET status_pagamento='Parcial' WHERE id=100");
    }
    const session = await fixture.login(app, actor);
    const result = await auth(request(app).post('/api/pagamentos'), session)
      .send({ reserva_id: 100, valor, desconto, metodo: 'Dinheiro' });
    const discountCents = Math.round(desconto * 100);
    const status = saldo ? 'Parcial' : 'Pago';
    expect(result.status).toBe(201);
    expect(result.body).toMatchObject({ saldo_devedor: saldo, status_pagamento: status, desconto_centavos: discountCents });
    expect(await db.getAsync('SELECT valor_total, status_pagamento FROM Reservas WHERE id=100'))
      .toEqual({ valor_total: total - discountCents, status_pagamento: status });
    expect(await db.getAsync('SELECT SUM(valor) AS pago, SUM(desconto_centavos) AS desconto FROM Pagamentos WHERE reserva_id=100'))
      .toEqual({ pago: anterior + Math.round(valor * 100), desconto: discountCents });
  });

  it.each([
    { caso: 'desconto negativo', actor: 1, valor: 40, desconto: -10, status: 400 },
    { caso: 'desconto com terceira casa decimal', actor: 1, valor: 40, desconto: 10.005, status: 400 },
    { caso: 'pagamento com terceira casa decimal', actor: 1, valor: 40.005, desconto: 10, status: 400 },
    { caso: 'pagamento zerado', actor: 1, valor: 0, desconto: 10, status: 400 },
    { caso: 'pagamento acima do saldo líquido', actor: 1, valor: 95, desconto: 10, status: 400 },
    { caso: 'desconto acima do saldo', actor: 1, valor: 10, desconto: 110, status: 400 },
    { caso: 'limite do gerente excedido', actor: 6, valor: 60, desconto: 35, status: 403 },
    { caso: 'limite do gerente excedido em um centavo', actor: 6, valor: 69.99, desconto: 30.01, status: 403 },
    { caso: 'recepção sem permissão de desconto', actor: 7, valor: 90, desconto: 10, status: 403 },
  ])('RT-05 rejeita $caso sem alterar a reserva ou o Caixa', async ({ actor, valor, desconto, status }) => {
    const session = await fixture.login(app, actor);
    const result = await auth(request(app).post('/api/pagamentos'), session).send({ reserva_id: 100, metodo: 'Dinheiro', valor, desconto });
    expect(result.status).toBe(status);
    expect(await db.getAsync('SELECT valor_total FROM Reservas WHERE id=100')).toEqual({ valor_total: 10000 });
    expect(await db.allAsync('SELECT id FROM Pagamentos WHERE reserva_id=100')).toEqual([]);
  });

  it('RT-05 bloqueia desconto enquanto há cobrança online pendente', async () => {
    const session = await fixture.login(app, 1);
    await db.runAsync(`INSERT INTO TransacoesGateway(reserva_id,gateway_ref,valor,status,metodo)
      VALUES (100,'pix-fixture-pendente',10000,'Pendente','Pix Online')`);
    const result = await auth(request(app).post('/api/pagamentos'), session)
      .send({ reserva_id: 100, metodo: 'Dinheiro', valor: 90, desconto: 10 });
    expect(result.status).toBe(409);
    expect(await db.getAsync('SELECT valor_total FROM Reservas WHERE id=100')).toEqual({ valor_total: 10000 });
    expect(await db.allAsync('SELECT id FROM Pagamentos WHERE reserva_id=100')).toEqual([]);
  });

  it('Deve rejeitar desconto negativo ou maior que 100%', async () => {
    const session = await fixture.login(app, 1);
    const resNeg = await auth(request(app).post('/api/pagamentos/desconto'), session)
      .send({
        reserva_id: 100,
        desconto_percentual: -10
      });
    expect(resNeg.statusCode).toBe(400);

    const resOver = await auth(request(app).post('/api/pagamentos/desconto'), session)
      .send({
        reserva_id: 100,
        desconto_percentual: 110
      });
    expect(resOver.statusCode).toBe(400);
  });

  it('Deve rejeitar desconto que reduza o valor total para menos do que já foi pago', async () => {
    const session = await fixture.login(app, 1);
    await auth(request(app).post('/api/pagamentos'), session).send({ reserva_id: 100, valor: 60, metodo: 'Pix' });
    const res = await auth(request(app).post('/api/pagamentos/desconto'), session)
      .send({
        reserva_id: 100,
        desconto_percentual: 50 // reduces from 10000 to 5000, but already paid 6000
      });

    expect(res.statusCode).toBe(400);
    expect(res.body.error).toContain('Desconto abaixo do recebido');
  });

  it('Deve aplicar desconto com sucesso se respeitar o limite pago', async () => {
    const session = await fixture.login(app, 1);
    const res = await auth(request(app).post('/api/pagamentos/desconto'), session)
      .send({
        reserva_id: 100,
        desconto_percentual: 30
      });

    expect(res.statusCode).toBe(200);
    expect(res.body).toHaveProperty('novo_valor_total', 7000);
    expect(res.body).toHaveProperty('saldo_devedor', 7000);
  });

  it('Deve impedir novos pagamentos se a reserva estiver cancelada', async () => {
    await db.runAsync("UPDATE Reservas SET status = 'Cancelada' WHERE id = 200");
    const session = await fixture.login(app, 4); // admin of tenant 2

    const res = await auth(request(app).post('/api/pagamentos'), session)
      .send({
        reserva_id: 200,
        valor: 50.0,
        metodo: 'Dinheiro'
      });

    expect(res.statusCode).toBe(400);
    expect(res.body.error).toContain('Reserva cancelada');
  });

  it('Deve impedir o estorno de valor maior do que o saldo líquido pago', async () => {
    const session = await fixture.login(app, 1);
    await auth(request(app).post('/api/pagamentos'), session).send({ reserva_id: 100, valor: 60, metodo: 'Pix' });

    const res = await auth(request(app).post('/api/pagamentos/estorno'), session)
      .send({
        reserva_id: 100,
        valor: 70.0,
        motivo: 'Estorno de teste excessivo'
      });

    expect(res.statusCode).toBe(400);
    expect(res.body.error).toContain('Valor acima do saldo estornavel');
  });

  it('Deve permitir estorno parcial com sucesso e atualizar saldo/status', async () => {
    const session = await fixture.login(app, 1);
    await auth(request(app).post('/api/pagamentos'), session).send({ reserva_id: 100, valor: 60, metodo: 'Pix' });

    const res = await auth(request(app).post('/api/pagamentos/estorno'), session)
      .send({
        reserva_id: 100,
        valor: 40.0,
        motivo: 'Estorno de teste parcial'
      });

    expect(res.statusCode).toBe(200);
    expect(res.body).toHaveProperty('saldo_devedor', 8000); // 10000 - (6000 - 4000) = 8000
    expect(res.body).toHaveProperty('status_pagamento', 'Parcial');
  });

  it('SaaS Multi-Tenant Isolation (IDOR check): Não deve permitir ler histórico de pagamentos de outra arena', async () => {
    const session = await fixture.login(app, 1);
    const res = await auth(request(app).get('/api/pagamentos/reserva/200'), session);

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual([]);
  });
});
