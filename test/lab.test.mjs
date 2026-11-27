import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Lab } from '../server/lab.mjs';
import { Store } from '../server/store.mjs';

const endpoints = [{ id: 'uy-public', host: '192.0.2.10', port: 5060 }];
const input = { callerId: '24001234', destination: '099123456', format: 'national', endpoint: 'uy-public', duration: 3, timeout: 10 };
class FakeAmi extends EventEmitter {
  ready = true; actions = [];
  async action(name, fields, options) { this.actions.push({ name, fields, options }); return name === 'CoreShowChannels' ? { events: this.channels || [] } : { Response: 'Success' }; }
}
function fixture(t, mode = 'live') {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'uy-lab-test-'));
  const store = new Store(dir), ami = new FakeAmi();
  const lab = new Lab({ store, ami: mode === 'live' ? ami : null, mode, endpoints });
  t.after(() => { lab.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });
  return { lab, ami, store };
}
test('Originate usa PJSIP y aceptar la acción no equivale a atender', async t => {
  const { lab, ami } = fixture(t); const call = await lab.create(input);
  assert.equal(call.status, 'dialing'); assert.equal(call.answeredAt, undefined);
  assert.equal(ami.actions[0].fields.Channel, 'PJSIP/099123456@uy-public');
  assert.equal(ami.actions[0].fields.ChannelId, call.id);
  assert.equal(ami.actions[0].fields.Variable, 'TEST_DURATION=3');
  await assert.rejects(lab.create(input), /activa/);
  ami.emit('event', { Event: 'Newchannel', Uniqueid: call.id, Channel: 'PJSIP/uy-public-00000001', ChannelStateDesc: 'Down' });
  ami.emit('event', { Event: 'Newstate', Uniqueid: call.id, ChannelStateDesc: 'Ringing' }); assert.equal(call.status, 'ringing');
  ami.emit('event', { Event: 'Newstate', Uniqueid: call.id, ChannelStateDesc: 'Up' }); assert.equal(call.status, 'answered');
  await lab.hangup(call.id); assert.equal(ami.actions.at(-1).fields.Channel, 'PJSIP/uy-public-00000001');
  ami.emit('event', { Event: 'Hangup', Uniqueid: call.id, Cause: '16', 'Cause-txt': 'Normal Clearing' });
  assert.equal(call.status, 'completed'); assert.ok(call.endedAt); assert.equal(lab.state().active, null);
  ami.emit('event', { Event: 'OriginateResponse', ActionID: call.id, Response: 'Success' }); assert.equal(call.status, 'completed');
});
test('pérdida de AMI conserva estado incierto y reconciliación verifica el canal', async t => {
  const { lab, ami } = fixture(t); const call = await lab.create(input);
  ami.ready = false; ami.emit('disconnected'); assert.equal(call.status, 'unknown');
  await assert.rejects(lab.hangup(call.id), /desconectado/);
  ami.ready = true; ami.channels = [{ Event: 'CoreShowChannel', Uniqueid: call.id, Channel: 'PJSIP/uy-public-00000001', ChannelStateDesc: 'Up' }];
  await lab.reconcile(); assert.equal(call.status, 'answered');
  ami.channels = []; await lab.reconcile(); assert.equal(call.status, 'interrupted');
});
test('timeout de Originate no es un fallo definitivo', async t => {
  const { lab, ami } = fixture(t); ami.action = async () => { throw new Error('Timeout AMI (Originate); resultado no confirmado.'); };
  const call = await lab.create(input); assert.equal(call.status, 'unknown'); assert.ok(lab.state().active);
});
test('ocupado conserva causa y razón si Hangup llega primero', async t => {
  const { lab, ami } = fixture(t); const call = await lab.create(input);
  ami.emit('event', { Event: 'Hangup', Uniqueid: call.id, Cause: '17', 'Cause-txt': 'User busy' });
  ami.emit('event', { Event: 'OriginateResponse', ActionID: call.id, Response: 'Failure', Reason: '5' });
  assert.equal(call.status, 'busy'); assert.equal(call.cause, '17'); assert.equal(call.originateReason, '5');
});
test('sin respuesta conserva Reason 3 con causa 0 en ambos órdenes', async t => {
  const { lab, ami } = fixture(t);
  for (const reverse of [false, true]) {
    const call = await lab.create(input);
    const events = [{ Event: 'OriginateResponse', ActionID: call.id, Response: 'Failure', Reason: '3', Channel: call.channelRequest }, { Event: 'Hangup', Uniqueid: call.id, Channel: 'PJSIP/uy-public-00000001', Cause: '0', 'Cause-txt': 'Unknown' }];
    if (reverse) events.reverse(); for (const event of events) ami.emit('event', event);
    assert.equal(call.status, 'no-answer'); assert.equal(call.cause, '0'); assert.equal(call.originateReason, '3'); assert.equal(call.channel, 'PJSIP/uy-public-00000001');
  }
});
test('simulación se identifica y detiene sin tráfico AMI', async t => {
  const { lab, store } = fixture(t, 'demo'); const call = await lab.create(input);
  assert.equal(call.mode, 'demo'); assert.equal(lab.state().connected, false);
  await lab.hangup(call.id); assert.equal(call.status, 'cancelled');
  assert.ok(store.logs().every(log => log.source === 'demo')); assert.equal(store.calls()[0].id, call.id);
  assert.match((await lab.qualify('uy-public')).message, /no se envió/);
});
test('reinicio recupera historial sin asumir que la llamada terminó', async t => {
  const { lab, store, ami } = fixture(t); const call = await lab.create(input); lab.close();
  const restored = new Lab({ store, ami, mode: 'live', endpoints }); t.after(() => restored.close());
  assert.equal(restored.calls[0].id, call.id); assert.equal(restored.calls[0].status, 'unknown');
});
test('un listado pendiente no finaliza llamadas posteriores a su solicitud', async t => {
  const { lab, ami } = fixture(t); const original = ami.action.bind(ami); let finishListing;
  ami.action = (name, fields, options) => name === 'CoreShowChannels' ? new Promise(resolve => { finishListing = resolve; }) : original(name, fields, options);
  const reconcile = lab.reconcile(); const call = await lab.create(input);
  finishListing({ events: [] }); await reconcile;
  assert.equal(call.status, 'dialing'); assert.equal(call.endedAt, undefined);
});
