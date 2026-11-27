export function cleanNumber(value) {
  if (typeof value !== 'string' || value.length > 40 || !/^\+?[\d ()-]+$/.test(value.trim())) {
    throw new Error('Ingresá un número con dígitos y, opcionalmente, +, espacios, paréntesis o guiones.');
  }
  return value.trim().replace(/[ ()-]/g, '');
}

export function normalizeDestination(value, format = 'national') {
  const clean = cleanNumber(value);
  if (format === 'raw') {
    if (!/^\+?\d{6,15}$/.test(clean)) throw new Error('El marcado literal debe tener entre 6 y 15 dígitos.');
    return { input: value, national: null, e164: null, dialed: clean, format };
  }
  if (!['national', 'e164', 'international', 'nsn'].includes(format)) throw new Error('Formato de marcado inválido.');
  let nsn = clean;
  if (nsn.startsWith('+598')) nsn = nsn.slice(4);
  else if (nsn.startsWith('00598')) nsn = nsn.slice(5);
  else if (nsn.startsWith('598')) nsn = nsn.slice(3);
  else if (nsn.startsWith('09')) nsn = nsn.slice(1);
  if (!/^[249]\d{7}$/.test(nsn)) throw new Error('Usá un fijo de 8 dígitos que comience con 2 o 4, o un móvil 09XXXXXXX / +5989XXXXXXX.');
  const national = nsn.startsWith('9') ? `0${nsn}` : nsn;
  const e164 = `+598${nsn}`;
  const dialed = { national, e164, international: `598${nsn}`, nsn }[format];
  return { input: value, national, e164, dialed, format };
}

export function validateCall(body, endpoints) {
  const destination = normalizeDestination(body.destination, body.format);
  const callerId = cleanNumber(body.callerId);
  if (!/^\+?\d{6,15}$/.test(callerId)) throw new Error('El número de origen debe tener entre 6 y 15 dígitos.');
  const endpoint = endpoints.find(e => e.id === body.endpoint);
  if (!endpoint) throw new Error('Seleccioná un gateway válido.');
  const duration = Number(body.duration ?? 10);
  const timeout = Number(body.timeout ?? 30);
  if (!Number.isInteger(duration) || duration < 3 || duration > 30) throw new Error('La duración debe ser de 3 a 30 segundos.');
  if (!Number.isInteger(timeout) || timeout < 10 || timeout > 60) throw new Error('La espera debe ser de 10 a 60 segundos.');
  return { callerId, destination, endpoint: endpoint.id, gateway: `${endpoint.host}:${endpoint.port}`, duration, timeout, channelRequest: `PJSIP/${destination.dialed}@${endpoint.id}` };
}
