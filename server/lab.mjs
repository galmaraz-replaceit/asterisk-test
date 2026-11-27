import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { validateCall } from './numbers.mjs';

export const ACTIVE = new Set(['queued', 'dialing', 'ringing', 'answered', 'hanging-up', 'unknown']);
const originateReasons = { '0': 'Sin resultado de origen', '1': 'Sin respuesta', '3': 'Sin respuesta / timeout', '5': 'Destino ocupado', '8': 'Congestión / rechazo del canal' };
function outcome(call) {
  if (call.answeredAt) return 'completed';
  if (call.hangupRequestedAt) return 'cancelled';
  if (call.cause === '17' || call.originateReason === '5') return 'busy';
  if (['18', '19'].includes(call.cause) || ['1', '3'].includes(call.originateReason)) return 'no-answer';
  return call.cause === '16' ? 'cancelled' : 'failed';
}

export class Lab extends EventEmitter {
  constructor({ store, ami, mode, endpoints }) {
    super(); Object.assign(this, { store, ami, mode, endpoints });
    this.calls = store.calls(); this.contacts = {}; this.trace = false; this.timers = new Set();
    for (const call of this.calls.filter(c => ACTIVE.has(c.status))) {
      call.status = call.mode === 'demo' ? 'interrupted' : 'unknown';
      call.detail = 'El servidor se reinició. Se verificará el canal al conectar AMI.'; store.save(call);
    }
    if (ami) {
      ami.on('ready', () => {
        this.log('info', 'system', 'Conexión AMI autenticada.');
        this.reconcile().catch(e => this.log('error', 'system', e.message));
        this.setTrace(this.trace).catch(e => this.log('error', 'system', e.message));
        this.emit('change');
      });
      ami.on('notice', message => this.log('warning', 'system', message));
      ami.on('disconnected', () => {
        for (const call of this.calls.filter(c => c.mode === 'live' && ACTIVE.has(c.status))) this.update(call, { status: 'unknown', detail: 'Sin conexión AMI. La llamada podría seguir activa.' });
        this.emit('change');
      });
      ami.on('event', event => this.onEvent(event));
    }
  }
  log(level, source, message, callId = null) {
    const entry = this.store.log({ time: new Date().toISOString(), level, source, message, callId, mode: this.mode });
    this.emit('log', entry); return entry;
  }
  state() {
    return { mode: this.mode, connected: this.mode === 'demo' ? false : this.ami.ready, trace: this.trace, endpoints: this.endpoints, contacts: this.contacts, calls: this.calls, active: this.calls.find(c => c.mode === this.mode && ACTIVE.has(c.status)) || null };
  }
  update(call, patch) {
    Object.assign(call, patch, { updatedAt: new Date().toISOString() }); this.store.save(call); this.emit('change');
  }
  later(fn, delay) {
    const timer = setTimeout(() => { this.timers.delete(timer); fn(); }, delay); this.timers.add(timer); return timer;
  }
  async create(body) {
    const params = validateCall(body, this.endpoints);
    if (this.state().active) throw new Error('Ya hay una prueba activa o con estado pendiente de verificar.');
    if (this.mode === 'live' && !this.ami.ready) throw new Error('Esperá a que Asterisk esté conectado antes de marcar.');
    const id = `uy-${randomUUID()}`;
    const call = { id, ...params, mode: this.mode, status: 'queued', createdAt: new Date().toISOString(), events: [] };
    this.calls.unshift(call); this.calls = this.calls.slice(0, 200); this.store.save(call); this.emit('change');
    this.log('info', this.mode === 'demo' ? 'demo' : 'app', `${this.mode === 'demo' ? '[SIMULACIÓN] ' : ''}Origen ${call.callerId} · destino ${call.destination.dialed} · ${call.gateway}`, id);
    if (this.mode === 'demo') {
      this.update(call, { status: 'dialing', detail: 'Simulación: preparando INVITE.' });
      this.later(() => {
        if (call.status !== 'dialing') return;
        this.update(call, { status: 'ringing', detail: 'Simulación: 180 Ringing.' });
        this.log('info', 'demo', '[SIMULACIÓN] 180 Ringing; no se envió tráfico SIP.', id);
      }, 900);
      this.later(() => {
        if (call.status !== 'ringing') return;
        this.update(call, { status: 'answered', answeredAt: new Date().toISOString(), detail: 'Simulación: destino atendió.' });
        this.log('info', 'demo', '[SIMULACIÓN] 200 OK; comienza el tiempo de prueba.', id);
        this.later(() => { if (call.status === 'answered') this.finishDemo(call); }, call.duration * 1000);
      }, 2200);
      return call;
    }
    try {
      await this.ami.action('Originate', {
        Channel: call.channelRequest, CallerID: call.callerId, Context: 'lab-answer', Exten: 's', Priority: 1,
        Timeout: call.timeout * 1000, Async: 'true', Codecs: 'ulaw', ChannelId: id, Account: id,
        Variable: `TEST_DURATION=${call.duration}`
      }, { actionId: id });
      if (call.status === 'queued') this.update(call, { status: 'dialing', detail: 'Asterisk aceptó Originate; esperando respuesta del destino.' });
      this.log('info', 'ami', 'Originate aceptado. Esto todavía no confirma que el destino haya atendido.', id);
      this.later(() => {
        if (ACTIVE.has(call.status)) {
          this.update(call, { status: 'unknown', detail: 'No llegó un cierre definitivo. Verificá el canal en diagnósticos.' });
          this.reconcile().catch(e => this.log('error', 'ami', e.message));
        }
      }, (call.timeout + call.duration + 15) * 1000);
    } catch (error) {
      // Un timeout o desconexión puede ocurrir después de aceptar Originate.
      const uncertain = /Timeout|conexión|confirmado/i.test(error.message);
      if (ACTIVE.has(call.status)) this.update(call, { status: uncertain ? 'unknown' : 'failed', detail: error.message, ...(!uncertain ? { endedAt: new Date().toISOString() } : {}) });
      this.log('error', 'ami', error.message, id);
    }
    return call;
  }
  finishDemo(call) {
    this.update(call, { status: call.answeredAt ? 'completed' : 'cancelled', endedAt: new Date().toISOString(), cause: '16', detail: 'Simulación finalizada. No se realizó ninguna llamada.' });
    this.log('info', 'demo', '[SIMULACIÓN] Hangup · 16 Normal Clearing.', call.id);
  }
  async hangup(id) {
    const call = this.calls.find(c => c.id === id && c.mode === this.mode);
    if (!call || !ACTIVE.has(call.status)) throw new Error('No hay una llamada activa con ese identificador.');
    if (this.mode === 'demo') { this.finishDemo(call); return; }
    if (!this.ami.ready) throw new Error('AMI desconectado: no se puede confirmar el corte.');
    // AMI Hangup admite el Uniqueid; evita cortar otro canal por coincidencia de prefijo.
    const previousStatus = call.status;
    this.update(call, { status: 'hanging-up', hangupRequestedAt: new Date().toISOString(), detail: 'Corte solicitado; esperando Hangup.' });
    try { await this.ami.action('Hangup', { Channel: call.channel || call.id, Cause: 16 }); }
    catch (error) {
      if (ACTIVE.has(call.status)) this.update(call, { status: /Timeout|conexión/i.test(error.message) ? 'unknown' : previousStatus, detail: error.message });
      throw error;
    }
  }
  onEvent(event) {
    if (event.Event === 'ContactStatus') {
      const endpoint = this.endpoints.find(e => event.EndpointName === e.id || event.AOR === e.id);
      if (endpoint) {
        this.contacts[endpoint.id] = { status: event.ContactStatus, roundtripMs: event.RoundtripUsec ? Number(event.RoundtripUsec) / 1000 : null, time: new Date().toISOString() };
        this.log('info', 'ami', `${endpoint.id}: ${event.ContactStatus}`); this.emit('change');
      }
    }
    const call = this.calls.find(c => c.mode === 'live' && (c.id === event.Uniqueid || c.id === event.Linkedid || c.id === event.ActionID || (c.channel && c.channel === event.Channel)));
    if (!call) return;
    const interesting = ['Newchannel', 'Newstate', 'OriginateResponse', 'Hangup', 'SoftHangupRequest'];
    if (!interesting.includes(event.Event)) return;
    call.events = [...call.events, { time: new Date().toISOString(), ...event }].slice(-80);
    if (event.Channel && (event.Event !== 'OriginateResponse' || event.Response === 'Success')) call.channel = event.Channel;
    this.log(event.Response === 'Failure' ? 'warning' : 'info', 'ami', `${event.Event} · ${event.ChannelStateDesc || event.Response || event['Cause-txt'] || event.Channel || ''}${event.Cause ? ` · causa ${event.Cause}` : ''}`, call.id);
    if (event.Event === 'Hangup') {
      const status = outcome({ ...call, cause: event.Cause });
      this.update(call, { status, endedAt: new Date().toISOString(), cause: event.Cause, detail: `${event['Cause-txt'] || 'Canal finalizado.'}${call.originateReason ? ` · Originate: ${originateReasons[call.originateReason] || call.originateReason}` : ''}` });
    } else if (event.Event === 'OriginateResponse' && event.Response === 'Failure') {
      this.update(call, { status: outcome({ ...call, originateReason: event.Reason }), endedAt: call.endedAt || new Date().toISOString(), originateReason: event.Reason, detail: `${call.detail || ''} · Originate: ${originateReasons[event.Reason] || event.Reason}` });
    } else if (ACTIVE.has(call.status)) {
      if (event.ChannelStateDesc === 'Up' || (event.Event === 'OriginateResponse' && event.Response === 'Success')) {
        this.update(call, { status: 'answered', answeredAt: call.answeredAt || new Date().toISOString(), detail: 'Destino atendió. Asterisk reproduce el tono de prueba.' });
      } else this.update(call, { status: event.ChannelStateDesc === 'Ringing' ? 'ringing' : call.status === 'queued' ? 'dialing' : call.status, detail: event.ChannelStateDesc || call.detail });
    } else this.update(call, {});
  }
  async reconcile() {
    // El listado puede tardar: no reconciliar llamadas creadas después de pedirlo.
    const candidates = this.calls.filter(c => c.mode === 'live' && ACTIVE.has(c.status));
    const response = await this.ami.action('CoreShowChannels', {}, { completeEvent: 'CoreShowChannelsComplete' });
    const channels = response.events.filter(e => e.Event === 'CoreShowChannel');
    for (const call of candidates.filter(c => ACTIVE.has(c.status))) {
      const channel = channels.find(e => e.Uniqueid === call.id || e.Channel === call.channel);
      if (!channel) this.update(call, { status: 'interrupted', endedAt: new Date().toISOString(), detail: 'El canal ya no existe en Asterisk. Resultado final no recuperado.' });
      else this.update(call, { channel: channel.Channel, status: channel.ChannelStateDesc === 'Up' ? 'answered' : channel.ChannelStateDesc === 'Ringing' ? 'ringing' : 'dialing', ...(channel.ChannelStateDesc === 'Up' && !call.answeredAt ? { answeredAt: new Date().toISOString() } : {}), detail: 'Canal verificado en Asterisk.' });
    }
    // Recuperar pruebas de este laboratorio aunque el proceso se haya detenido antes de persistirlas.
    for (const channel of channels.filter(c => c.Uniqueid?.startsWith('uy-') && !this.calls.some(call => call.id === c.Uniqueid))) {
      const call = { id: channel.Uniqueid, mode: 'live', callerId: channel.CallerIDNum || '', destination: { dialed: channel.Exten || '?' }, endpoint: 'recovered', gateway: 'Canal recuperado', channel: channel.Channel, createdAt: new Date().toISOString(), status: 'unknown', detail: 'Canal del laboratorio recuperado. Podés solicitar su corte.', events: [] };
      this.calls.unshift(call); this.store.save(call);
    }
    this.emit('change'); return channels;
  }
  async qualify(endpoint) {
    if (!this.endpoints.some(e => e.id === endpoint)) throw new Error('Gateway inválido.');
    if (this.mode === 'demo') { this.log('info', 'demo', '[SIMULACIÓN] Diagnóstico disponible solamente con Asterisk conectado.'); return { message: 'Simulación: no se envió OPTIONS.' }; }
    if (!this.trace) await this.setTrace(true);
    await this.ami.action('PJSIPQualify', { Endpoint: endpoint });
    this.log('info', 'ami', `OPTIONS solicitado a ${endpoint}. Revisá las respuestas en los logs SIP. NonQual no confirma conectividad.`);
    return { message: 'OPTIONS solicitado y captura SIP activa. Revisá las respuestas en la consola; la solicitud no confirma conectividad.' };
  }
  async diagnostics(kind) {
    const commands = { endpoints: 'pjsip show endpoints', contacts: 'pjsip show contacts', public: 'pjsip show endpoint uy-public', private: 'pjsip show endpoint uy-private', channels: 'core show channels concise', version: 'core show version' };
    if (!commands[kind]) throw new Error('Diagnóstico inválido.');
    if (this.mode === 'demo') return { command: commands[kind], output: 'MODO SIMULACIÓN\nEste diagnóstico requiere Asterisk. Iniciá el entorno con docker compose up --build -d.' };
    if (kind === 'channels') await this.reconcile();
    const result = await this.ami.action('Command', { Command: commands[kind] });
    return { command: commands[kind], output: [].concat(result.Output || result.Message || 'Sin salida.').join('\n') };
  }
  async setTrace(enabled) {
    if (typeof enabled !== 'boolean') throw new Error('Estado del logger inválido.');
    if (this.mode === 'demo') throw new Error('El logger SIP requiere Asterisk conectado.');
    await this.ami.action('Command', { Command: `pjsip set logger ${enabled ? 'on' : 'off'}` });
    this.trace = enabled; this.log('info', 'app', `Captura SIP ${enabled ? 'activada' : 'desactivada'}.`); this.emit('change');
  }
  close() { for (const timer of this.timers) clearTimeout(timer); }
}
