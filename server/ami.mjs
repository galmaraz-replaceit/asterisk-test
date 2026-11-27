import net from 'node:net';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';

export function parseFrame(frame) {
  const message = {};
  for (const line of frame.split('\r\n')) {
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const key = line.slice(0, colon), value = line.slice(colon + 1).trimStart();
    if (Object.hasOwn(message, key)) message[key] = [].concat(message[key], value);
    else message[key] = value;
  }
  return message;
}

export class AmiClient extends EventEmitter {
  constructor(options) {
    super(); this.options = options; this.ready = false; this.pending = new Map(); this.stopped = false;
  }
  connect() {
    if (this.stopped) return;
    let buffer = '';
    const socket = this.socket = net.createConnection({ host: this.options.host, port: this.options.port });
    socket.setKeepAlive(true, 15000);
    socket.setTimeout(6000);
    socket.on('timeout', () => socket.destroy(new Error('Timeout de conexión AMI')));
    socket.on('connect', async () => {
      try {
        await this.action('Login', { Username: this.options.username, Secret: this.options.secret, Events: 'on' });
        socket.setTimeout(0); this.ready = true; this.emit('ready');
        this.heartbeat = setInterval(() => this.action('Ping').catch(() => socket.destroy()), 15000);
      } catch (error) { this.emit('notice', error.message); socket.destroy(); }
    });
    socket.on('data', data => {
      buffer += data.toString('utf8');
      if (buffer.length > 2 * 1024 * 1024) return socket.destroy(new Error('Trama AMI demasiado grande'));
      let boundary;
      while ((boundary = buffer.indexOf('\r\n\r\n')) !== -1) {
        const message = parseFrame(buffer.slice(0, boundary)); buffer = buffer.slice(boundary + 4);
        const pending = this.pending.get(message.ActionID);
        if (pending && message.Response) {
          if (message.Response === 'Error') pending.finish(new Error(message.Message || 'Acción AMI rechazada'));
          else if (!pending.completeEvent) pending.finish(null, message);
          else pending.response = message;
        }
        if (pending && message.Event) {
          pending.events?.push(message);
          if (message.Event === pending.completeEvent) pending.finish(null, { ...pending.response, events: pending.events });
        }
        if (message.Event) this.emit('event', message);
      }
    });
    socket.on('error', error => this.emit('notice', `AMI: ${error.message}`));
    socket.on('close', () => {
      clearInterval(this.heartbeat); this.ready = false;
      for (const pending of this.pending.values()) pending.finish(new Error('Se perdió la conexión AMI; el estado debe reconciliarse.'));
      this.emit('disconnected');
      if (!this.stopped) this.reconnect = setTimeout(() => this.connect(), 3000);
    });
  }
  action(action, fields = {}, options = {}) {
    if (!this.socket || this.socket.destroyed || (!this.ready && action !== 'Login')) return Promise.reject(new Error('Asterisk no está conectado.'));
    const id = options.actionId || randomUUID();
    const headers = { Action: action, ActionID: id, ...fields };
    let payload;
    try {
      payload = Object.entries(headers).flatMap(([key, value]) => [].concat(value).map(v => {
        if (/[\r\n]/.test(key + String(v))) throw new Error('Cabecera AMI inválida.');
        return `${key}: ${v}\r\n`;
      })).join('') + '\r\n';
    } catch (error) { return Promise.reject(error); }
    return new Promise((resolve, reject) => {
      const finish = (error, result) => {
        clearTimeout(timer); this.pending.delete(id); error ? reject(error) : resolve(result);
      };
      const timer = setTimeout(() => finish(new Error(`Timeout AMI (${action}); resultado no confirmado.`)), options.timeout || 8000);
      this.pending.set(id, { finish, completeEvent: options.completeEvent, events: options.completeEvent ? [] : undefined });
      this.socket.write(payload, error => { if (error) finish(error); });
    });
  }
  close() {
    this.stopped = true; clearTimeout(this.reconnect); clearInterval(this.heartbeat); this.socket?.destroy();
  }
}
