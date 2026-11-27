import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { AmiClient, parseFrame } from '../server/ami.mjs';

test('interpreta cabeceras repetidas y salida multilínea', () => {
  const frame = parseFrame('Asterisk Call Manager/9.0\r\nResponse: Follows\r\nOutput: primera línea\r\nOutput: segunda: línea\r\nActionID: 123');
  assert.deepEqual(frame.Output, ['primera línea', 'segunda: línea']);
  assert.equal(frame.ActionID, '123');
});
test('AMI autentica, recompone fragmentos, correlaciona acciones y rechaza inyección', async t => {
  const sockets = new Set();
  const server = net.createServer(socket => {
    sockets.add(socket); socket.on('close', () => sockets.delete(socket));
    socket.write('Asterisk Call Manager/9.0\r\n'); let buffer = '';
    socket.on('data', data => {
      buffer += data.toString(); let end;
      while ((end = buffer.indexOf('\r\n\r\n')) >= 0) {
        const frame = parseFrame(buffer.slice(0, end)); buffer = buffer.slice(end + 4);
        if (frame.Action === 'Login') socket.write(`Response: Success\r\nActionID: ${frame.ActionID}\r\nMessage: Authentication accepted\r\n\r\n`);
        if (frame.Action === 'Command') {
          socket.write('Response: Fol');
          setTimeout(() => socket.write(`lows\r\nActionID: ${frame.ActionID}\r\nOutput: uno\r\nOutput: dos\r\n\r\n`), 5);
        }
        if (frame.Action === 'CoreShowChannels') socket.write(`Response: Success\r\nActionID: ${frame.ActionID}\r\n\r\nEvent: CoreShowChannel\r\nActionID: ${frame.ActionID}\r\nUniqueid: uy-test\r\n\r\nEvent: CoreShowChannelsComplete\r\nActionID: ${frame.ActionID}\r\n\r\n`);
        if (frame.Action === 'Denied') socket.write(`Response: Error\r\nActionID: ${frame.ActionID}\r\nMessage: Permission denied\r\n\r\n`);
      }
    });
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const ami = new AmiClient({ host: '127.0.0.1', port: server.address().port, username: 'lab', secret: randomBytes(32).toString('hex') });
  t.after(() => { ami.close(); for (const socket of sockets) socket.destroy(); server.close(); });
  const ready = once(ami, 'ready'); ami.connect(); await ready;
  assert.equal(ami.ready, true);
  assert.deepEqual((await ami.action('Command', { Command: 'core show version' })).Output, ['uno', 'dos']);
  const listing = await ami.action('CoreShowChannels', {}, { completeEvent: 'CoreShowChannelsComplete' });
  assert.equal(listing.events[0].Uniqueid, 'uy-test');
  await assert.rejects(ami.action('Denied'), /Permission denied/);
  await assert.rejects(ami.action('Command', { Command: 'x\r\nAction: Originate' }), /inválida/);
  await assert.rejects(ami.action('Unanswered', {}, { timeout: 20 }), /Timeout/);
  assert.equal(ami.pending.size, 0);
});
