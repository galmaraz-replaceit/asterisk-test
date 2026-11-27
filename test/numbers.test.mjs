import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDestination, validateCall } from '../server/numbers.mjs';

test('normaliza móviles y fijos sin perder el prefijo solicitado', () => {
  for (const input of ['099 123 456', '99123456', '+598 99 123 456', '0059899123456', '59899123456']) {
    assert.equal(normalizeDestination(input, 'national').dialed, '099123456');
    assert.equal(normalizeDestination(input, 'e164').dialed, '+59899123456');
    assert.equal(normalizeDestination(input, 'international').dialed, '59899123456');
    assert.equal(normalizeDestination(input, 'nsn').dialed, '99123456');
  }
  assert.equal(normalizeDestination('2400-1234', 'national').dialed, '24001234');
  assert.equal(normalizeDestination('+598 4222 1234', 'national').dialed, '42221234');
  assert.equal(normalizeDestination('059899123456', 'raw').dialed, '059899123456');
});
test('rechaza inyección SIP, destinos ambiguos y formatos inválidos', () => {
  for (const input of ['099123456\r\nAction: Command', '123@invalid', '../099123456', '911', '+54999123456', '0123456789', null, {}, '099123456&foo']) assert.throws(() => normalizeDestination(input));
  assert.throws(() => normalizeDestination('099123456', 'noexiste'));
  assert.throws(() => normalizeDestination('911', 'raw'));
});
test('valida origen, endpoint y tiempos en el servidor', () => {
  const endpoints = [{ id: 'uy-public', host: '192.0.2.10', port: 5060 }];
  const input = { callerId: '24001234', destination: '099123456', endpoint: 'uy-public', format: 'e164', duration: 10, timeout: 30 };
  assert.equal(validateCall(input, endpoints).channelRequest, 'PJSIP/+59899123456@uy-public');
  for (const patch of [{ callerId: '123\nAction: Hangup' }, { endpoint: 'x' }, { duration: 0 }, { duration: 31 }, { timeout: 100 }, { timeout: 10.5 }]) assert.throws(() => validateCall({ ...input, ...patch }, endpoints));
});
