const { createServer } = require('node:net');
const { createInterface } = require('node:readline');

async function startSmtpInbox() {
  const messages = [];
  let rejectNext = false;
  const server = createServer(socket => {
    socket.write('220 localhost Arenix fixture\r\n');
    let data = null;
    let recipient;
    createInterface({ input: socket }).on('line', line => {
      if (data !== null) {
        if (line === '.') {
          messages.push({ recipient, body: data.join('\n') });
          data = null;
          socket.write('250 Message accepted\r\n');
        } else data.push(line);
      } else if (/^EHLO /i.test(line)) socket.write('250-localhost\r\n250 AUTH PLAIN\r\n');
      else if (/^AUTH PLAIN /i.test(line)) socket.write('235 Authenticated\r\n');
      else if (/^MAIL FROM:/i.test(line)) socket.write('250 Sender accepted\r\n');
      else if (/^RCPT TO:/i.test(line)) {
        recipient = line.match(/<([^>]+)>/)?.[1];
        socket.write('250 Recipient accepted\r\n');
      } else if (line === 'DATA') {
        if (rejectNext) {
          rejectNext = false;
          socket.write('451 Temporary local failure\r\n');
        } else {
          data = [];
          socket.write('354 End with a dot\r\n');
        }
      } else if (line === 'QUIT') socket.end('221 Closing\r\n');
      else socket.write('500 Unsupported command\r\n');
    });
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  return {
    port: server.address().port,
    messages,
    rejectNextDelivery: () => { rejectNext = true; },
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
  };
}

module.exports = { startSmtpInbox };
