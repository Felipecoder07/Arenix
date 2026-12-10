const nodemailer = require('nodemailer');

const sendMail = vi.fn();
let sendEmail;

beforeAll(() => {
  vi.stubEnv('EMAIL_USER', 'smtp-fixture@example.test');
  vi.stubEnv('EMAIL_PASS', 'fixture-password');
  vi.mocked(nodemailer.createTransport).mockReturnValue({ sendMail });
  ({ sendEmail } = require('../src/services/emailService'));
});
afterEach(() => sendMail.mockReset());
afterAll(() => vi.unstubAllEnvs());

const send = options => sendEmail('arena@example.test', 'Comunicado de teste', '<p>Aviso</p>', options);

it('informa aceite apenas quando o SMTP confirmou o destinatário', async () => {
  sendMail.mockResolvedValueOnce({ accepted: ['arena@example.test'], rejected: [] });
  sendMail.mockResolvedValueOnce({ accepted: [], rejected: [] });
  await expect(send({ deliveryStatus: true })).resolves.toBe('enviado');
  await expect(send({ deliveryStatus: true })).resolves.toBe('incerto');
});

it('distingue rejeição SMTP explícita de timeout sem confirmação', async () => {
  sendMail.mockRejectedValueOnce(Object.assign(new Error('Rejected'), { responseCode: 550 }));
  sendMail.mockRejectedValueOnce(Object.assign(new Error('Timed out'), { code: 'ETIMEDOUT' }));
  await expect(send({ deliveryStatus: true })).resolves.toBe('falhou');
  await expect(send({ deliveryStatus: true })).resolves.toBe('incerto');
});

it('preserva o retorno booleano para os outros usuários do serviço de e-mail', async () => {
  sendMail.mockResolvedValueOnce({ accepted: ['arena@example.test'] });
  sendMail.mockRejectedValueOnce(new Error('Timed out'));
  await expect(send()).resolves.toBe(true);
  await expect(send()).resolves.toBe(false);
});
