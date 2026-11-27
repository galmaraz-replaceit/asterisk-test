// Servidor SIP de prueba y verificación HTTP contra Asterisk real.
// Este script se ejecuta exclusivamente con compose.integration.yaml.
import dgram from 'node:dgram';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

const peer = dgram.createSocket('udp4');
let scenario = 'answer', invite = null, received = [], rtpPackets = 0;
const rtp = dgram.createSocket('udp4'); rtp.on('message', () => { rtpPackets++; });
rtp.bind(10000, '0.0.0.0');
function response(message, code, reason, body = '') {
  const header = name => message.split('\r\n').find(l => l.toLowerCase().startsWith(`${name.toLowerCase()}:`))?.slice(name.length + 1).trim();
  let to = header('To'); if (!to.includes('tag=')) to += ';tag=integration-peer';
  return [`SIP/2.0 ${code} ${reason}`, `Via: ${header('Via')}`, `From: ${header('From')}`, `To: ${to}`, `Call-ID: ${header('Call-ID')}`, `CSeq: ${header('CSeq')}`, 'Contact: <sip:integration@172.28.61.20:5080>', ...(body ? ['Content-Type: application/sdp'] : []), `Content-Length: ${Buffer.byteLength(body)}`, '', body].join('\r\n');
}
function sendReply(message, remote, code, reason, body = '') { peer.send(response(message, code, reason, body), remote.port, remote.address); }
peer.on('message', (buffer, remote) => {
  const message = buffer.toString(); const method = message.split(' ')[0]; received.push(message);
  if (method === 'OPTIONS') return sendReply(message, remote, 200, 'OK');
  if (method === 'INVITE') {
    invite = message;
    if (scenario === 'busy') return sendReply(message, remote, 486, 'Busy Here');
    sendReply(message, remote, 180, 'Ringing');
    if (scenario === 'ring') return;
    const sdp = ['v=0', 'o=lab 1 1 IN IP4 172.28.61.20', 's=Local SIP integration', 'c=IN IP4 172.28.61.20', 't=0 0', 'm=audio 10000 RTP/AVP 0 101', 'a=rtpmap:0 PCMU/8000', 'a=rtpmap:101 telephone-event/8000', 'a=fmtp:101 0-16', 'a=sendrecv', ''].join('\r\n');
    return sendReply(message, remote, 200, 'OK', sdp);
  }
  if (method === 'BYE') return sendReply(message, remote, 200, 'OK');
  if (method === 'CANCEL') { sendReply(message, remote, 200, 'OK'); if (invite) sendReply(invite, remote, 487, 'Request Terminated'); }
});
peer.bind(5080, '0.0.0.0'); await once(peer, 'listening');
let stderr = '';
const server = spawn(process.execPath, ['server/index.mjs'], { stdio: ['ignore', 'pipe', 'pipe'], env: process.env });
server.stderr.on('data', data => { stderr += data.toString(); });
const base = 'http://127.0.0.1:3000';
async function api(route, body) {
  const res = await fetch(`${base}/api/${route}`, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json(); if (!res.ok) throw new Error(data.error); return data;
}
async function until(fn, label, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { const value = await fn().catch(() => null); if (value) return value; await new Promise(resolve => setTimeout(resolve, 100)); }
  throw new Error(`Timeout esperando ${label}. ${stderr}`);
}
const input = { callerId: '24001234', destination: '099123456', format: 'e164', endpoint: 'uy-public', duration: 3, timeout: 10 };
try {
  await until(async () => (await api('state')).connected, 'AMI conectado');
  assert.equal((await fetch(base)).status, 200); console.log('OK · panel HTTP y AMI autenticado');
  const version = await api('diagnostics', { kind: 'version' });
  assert.match(version.output, /\bAsterisk 18\.26\.4\b/);
  console.log('OK · versión exacta Asterisk 18.26.4');
  const diagnostics = await api('diagnostics', { kind: 'endpoints' }); assert.match(diagnostics.output, /uy-public/); assert.match(diagnostics.output, /172.28.61.20:5080/); console.log('OK · diagnóstico CLI y perfiles PJSIP');
  await api('trace', { enabled: true }); await api('qualify', { endpoint: 'uy-public' });
  await until(() => Promise.resolve(received.some(m => m.startsWith('OPTIONS '))), 'OPTIONS'); console.log('OK · OPTIONS recibido por peer aislado');
  const call = await api('calls', input);
  await until(async () => (await api('state')).calls.find(c => c.id === call.id)?.status === 'completed', 'tono y corte automático');
  const ended = (await api('state')).calls.find(c => c.id === call.id);
  assert.ok(ended.answeredAt); assert.equal(ended.cause, '16'); assert.match(invite, /^INVITE sip:\+59899123456@172.28.61.20:5080/); assert.match(invite, /From:.*24001234/); assert.ok(rtpPackets > 0, 'Asterisk debe transmitir el tono por RTP');
  console.log(`OK · INVITE / 180 / 200 / ACK / RTP (${rtpPackets} paquetes) / BYE / Hangup 16`);
  scenario = 'busy'; const busy = await api('calls', input);
  await until(async () => (await api('state')).calls.find(c => c.id === busy.id)?.status === 'busy', '486 Busy'); console.log('OK · 486 Busy correlacionado con la llamada');
  scenario = 'ring'; const ringing = await api('calls', input);
  await until(async () => (await api('state')).calls.find(c => c.id === ringing.id)?.status === 'ringing', '180 Ringing');
  await assert.rejects(api('calls', input), /activa/);
  await api('hangup', { id: ringing.id });
  await until(async () => !(await api('state')).active, 'corte desde panel'); console.log('OK · una llamada a la vez y corte durante Ringing');
  const timeoutCall = await api('calls', input);
  await until(async () => (await api('state')).calls.find(c => c.id === timeoutCall.id)?.endedAt, 'timeout de respuesta');
  const timeoutResult = (await api('state')).calls.find(c => c.id === timeoutCall.id);
  assert.equal(timeoutResult.status, 'no-answer'); console.log('OK · timeout de respuesta sin marcar como atendida');
  const logs = await until(async () => { const result = await api('logs'); return result.some(log => log.source === 'asterisk' && log.message.includes('INVITE')) ? result : null; }, 'logs SIP');
  assert.ok(logs.some(log => log.source === 'ami' && log.callId === call.id));
  const exported = await (await fetch(`${base}/api/export`)).json(); assert.ok(exported.calls.length >= 4); console.log('OK · logs de Asterisk, eventos AMI y exportación persistente');
  const forbidden = await fetch(`${base}/api/trace`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://example.com' }, body: '{"enabled":false}' });
  assert.equal(forbidden.status, 403); console.log('OK · solicitudes desde otro origen rechazadas');
  console.log('INTEGRACIÓN COMPLETA: ninguna llamada ni OPTIONS al gateway real.');
} catch (error) { console.error(error); process.exitCode = 1; }
finally { peer.close(); rtp.close(); server.kill('SIGTERM'); await once(server, 'exit'); }
