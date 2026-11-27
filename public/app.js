import { normalizeDestination } from '/numbers.mjs';

const $ = id => document.getElementById(id);
const names = { queued: 'Preparando', dialing: 'Marcando', ringing: 'Llamando', answered: 'Atendida', 'hanging-up': 'Finalizando', completed: 'Finalizada', cancelled: 'Cancelada', busy: 'Ocupado', 'no-answer': 'Sin respuesta', failed: 'Falló', interrupted: 'Interrumpida', unknown: 'Por verificar' };
const activeStatuses = new Set(['queued', 'dialing', 'ringing', 'answered', 'hanging-up', 'unknown']);
let state = null, logs = [], source = 'all', paused = false, currentView = 'lab', toastTimer, submitting = false, streamConnected = false;
const dateFormat = new Intl.DateTimeFormat('es-UY', { dateStyle: 'short', timeStyle: 'medium', timeZone: 'America/Montevideo' });
const timeFormat = new Intl.DateTimeFormat('es-UY', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZone: 'America/Montevideo' });
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function badge(status) { return ['completed', 'answered'].includes(status) ? 'good' : ['failed', 'busy'].includes(status) ? 'bad' : activeStatuses.has(status) ? 'warning' : 'neutral'; }
function toast(message) { $('toast').textContent = message; $('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 6500); }
async function api(route, payload) {
  const response = await fetch(`/api/${route}`, payload === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  const result = await response.json(); if (!response.ok) throw new Error(result.error || 'No se pudo completar la operación.'); return result;
}
function payload() { return { callerId: $('caller-id').value, destination: $('destination').value, endpoint: $('endpoint').value, format: $('format').value, timeout: Number($('timeout').value), duration: Number($('duration').value) }; }
function selectedEndpoint() { return state?.endpoints.find(e => e.id === $('endpoint').value); }
function renderPreview() {
  const box = $('dialed-number').parentElement; box.classList.remove('invalid');
  try {
    if (!$('destination').value.trim()) { $('dialed-number').textContent = '—'; $('preview-hint').textContent = 'Ingresá un destino para revisar el marcado.'; }
    else {
      const number = normalizeDestination($('destination').value, $('format').value);
      $('dialed-number').textContent = number.dialed;
      $('preview-hint').textContent = `PJSIP/${number.dialed}@${$('endpoint').value}`;
    }
  } catch (error) { $('dialed-number').textContent = 'Revisá el destino'; $('preview-hint').textContent = error.message; box.classList.add('invalid'); }
  const endpoint = selectedEndpoint();
  if (endpoint) {
    $('gateway-address').innerHTML = `${escape(endpoint.host)}<span>:${escape(endpoint.port)}</span>`;
    $('gateway-caption').textContent = state.contacts[endpoint.id] ? `OPTIONS: ${state.contacts[endpoint.id].status}${state.contacts[endpoint.id].roundtripMs != null ? ` · ${state.contacts[endpoint.id].roundtripMs.toFixed(1)} ms` : ''}` : endpoint.id === 'uy-private' ? 'Requiere acceso a la red privada / VPN' : 'Destino de señalización SIP';
    $('route-name').textContent = endpoint.name; $('route-address').textContent = `${endpoint.host}:${endpoint.port}`;
    $('pjsip-preview').textContent = `[${endpoint.id}]\ntype=endpoint\ntransport=transport-udp\naors=${endpoint.id}\ncontext=reject-inbound\ndisallow=all\nallow=ulaw\nlanguage=es\ndtmf_mode=rfc4733\ndirect_media=no\nrtp_symmetric=yes\nforce_rport=yes\nrewrite_contact=yes\nidentify_by=ip\n\n[${endpoint.id}]\ntype=aor\ncontact=sip:${endpoint.host}:${endpoint.port}\nqualify_frequency=0\n\n[${endpoint.id}-identify]\ntype=identify\nendpoint=${endpoint.id}\nmatch=${endpoint.host}`;
  }
}
function render() {
  if (!state) return;
  const demo = state.mode === 'demo';
  $('mode-banner').classList.toggle('live', !demo);
  $('mode-banner').innerHTML = demo
    ? '<span class="notice-symbol">i</span><div><strong>Modo simulación</strong><span>Explorá el flujo de prueba sin realizar llamadas ni enviar tráfico SIP.</span></div><span class="pill">DEMO</span>'
    : '<span class="notice-symbol">i</span><div><strong>Modo real</strong><span>Al iniciar una prueba, Asterisk realizará una llamada al número indicado.</span></div><span class="pill">REAL</span>';
  $('ami-state').textContent = demo ? 'Simulación' : state.connected ? 'Conectado' : 'Desconectado';
  $('ami-caption').textContent = demo ? 'Sin conexión al gateway ni a Asterisk' : 'Interfaz AMI · puerto 5038';
  $('dial-button').disabled = submitting || !!state.active || (!demo && !state.connected) || !streamConnected;
  $('dial-button').querySelector('span').textContent = submitting ? 'Preparando…' : demo ? 'Simular prueba' : 'Iniciar llamada real';
  $('dial-footnote').textContent = demo ? 'Simulación local. No se realiza ninguna llamada.' : 'El destino escucha un tono. Corte automático al finalizar.';
  $('qualify-button').disabled = !streamConnected || (!demo && !state.connected);
  $('trace-toggle').disabled = demo || !state.connected || !streamConnected; $('trace-toggle').checked = state.trace;
  $('history-count').textContent = state.calls.length;
  const last = state.active || state.calls.find(c => c.mode === state.mode);
  $('last-state').textContent = last ? names[last.status] || last.status : 'Sin pruebas';
  $('last-caption').textContent = last ? `${last.destination.dialed} · ${dateFormat.format(new Date(last.createdAt))}` : 'Tu primera prueba aparecerá aquí';
  $('call-mode').textContent = demo ? 'DEMO' : 'REAL';
  $('session-empty').hidden = !!last; $('session-content').hidden = !last;
  $('session-badge').textContent = last ? (names[last.status] || last.status).toUpperCase() : 'EN ESPERA';
  $('session-badge').className = `pill ${last ? badge(last.status) : 'neutral'}`;
  if (last) {
    $('session-from').textContent = last.callerId; $('session-to').textContent = last.destination.dialed;
    $('session-detail').textContent = last.detail || 'Esperando eventos de Asterisk.';
    $('session-id').textContent = last.id.slice(0, 20); $('session-id').title = last.id;
    $('hangup-button').hidden = !state.active; $('hangup-button').disabled = !streamConnected || (!demo && !state.connected) || last.status === 'hanging-up';
    $('hangup-button').textContent = demo ? 'Finalizar simulación' : 'Finalizar llamada';
    const index = last.endedAt ? 3 : last.answeredAt ? 2 : last.status === 'ringing' ? 1 : 0;
    document.querySelectorAll('.call-steps li').forEach((li, i) => { li.classList.toggle('reached', i <= index && (i < 2 || !!last.answeredAt || (i === 3 && !!last.endedAt))); });
  }
  renderPreview(); if (currentView === 'history') renderHistory();
}
function renderHistory() {
  $('history-empty').hidden = state.calls.length > 0;
  $('history-body').innerHTML = state.calls.map(call => `<tr><td>${escape(dateFormat.format(new Date(call.createdAt)))}</td><td class="mono">${escape(call.callerId)}</td><td class="mono">${escape(call.destination.dialed)}</td><td class="mono">${escape(call.gateway)}</td><td><span class="tag">${call.mode === 'demo' ? 'DEMO' : 'REAL'}</span></td><td><span class="pill ${badge(call.status)}">${escape(names[call.status] || call.status)}</span></td><td><button class="button ghost small" data-call="${escape(call.id)}">Ver detalle</button></td></tr>`).join('');
}
function renderLogs() {
  if (paused) return;
  const search = $('log-search').value.toLocaleLowerCase(), level = $('log-level').value;
  const filtered = logs.filter(log => (source === 'all' || log.source === source) && (level === 'all' || log.level === level) && (!search || `${log.message} ${log.callId || ''} ${log.source}`.toLocaleLowerCase().includes(search)));
  const container = $('logs'), nearBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 60;
  container.innerHTML = filtered.length ? filtered.map(log => `<p class="log-line ${escape(log.level)}"><time title="${escape(dateFormat.format(new Date(log.time)))}">${escape(timeFormat.format(new Date(log.time)))}</time><span class="log-level">${escape(log.level.toUpperCase())}</span><span class="log-source">${escape(log.source.toUpperCase())}</span><span class="log-message">${escape(log.message)}</span></p>`).join('') : '<p class="empty-log">No hay eventos para este filtro.</p>';
  $('log-count').textContent = filtered.length;
  if (nearBottom) container.scrollTop = container.scrollHeight;
}
function setView(view) {
  currentView = view;
  const descriptions = { lab: ['Laboratorio de marcado', 'Probá la troncal, seguí la llamada y revisá cada respuesta.', 'Laboratorio'], history: ['Historial de pruebas', 'Revisá números, resultados y eventos de cada intento.', 'Historial'], config: ['Configuración y diagnóstico', 'Revisá la configuración y consultá el estado de Asterisk.', 'Configuración'] };
  const [title, description, breadcrumb] = descriptions[view];
  $('page-title').textContent = title; $('page-description').textContent = description; $('breadcrumb-current').textContent = breadcrumb;
  document.querySelectorAll('.view').forEach(el => { el.hidden = el.id !== `view-${view}`; });
  document.querySelectorAll('[data-view]').forEach(el => { el.classList.toggle('selected', el.dataset.view === view); if (el.dataset.view === view) el.setAttribute('aria-current', 'page'); else el.removeAttribute('aria-current'); });
  if (view === 'history' && state) renderHistory();
}
function showDialog(title, html) { $('dialog-title').textContent = title; $('dialog-body').innerHTML = html; $('detail-dialog').showModal(); }
document.querySelectorAll('[data-view]').forEach(button => button.addEventListener('click', () => setView(button.dataset.view)));
['destination', 'format', 'endpoint'].forEach(id => $(id).addEventListener('input', renderPreview));
$('call-form').addEventListener('submit', async event => {
  event.preventDefault(); if (!state || submitting || state.active) return;
  $('form-error').hidden = true; submitting = true; render();
  try {
    // Validación del backend antes de encolar la prueba y una sola solicitud de marcado.
    await api('preview', payload()); await api('calls', payload());
  } catch (error) { $('form-error').textContent = error.message; $('form-error').hidden = false; }
  finally { submitting = false; render(); }
});
$('hangup-button').addEventListener('click', async () => { if (!state?.active) return; $('hangup-button').disabled = true; try { await api('hangup', { id: state.active.id }); } catch (error) { toast(error.message); } finally { render(); } });
$('qualify-button').addEventListener('click', async () => { $('qualify-button').disabled = true; try { const result = await api('qualify', { endpoint: $('endpoint').value }); toast(result.message); } catch (error) { toast(error.message); } finally { render(); } });
$('trace-toggle').addEventListener('change', async event => { const enabled = event.target.checked; event.target.disabled = true; try { await api('trace', { enabled }); } catch (error) { toast(error.message); } finally { render(); } });
$('pause-logs').addEventListener('click', () => { paused = !paused; $('pause-logs').textContent = paused ? 'Reanudar' : 'Pausar'; $('log-status').textContent = paused ? 'Vista pausada · se siguen guardando los eventos' : 'Actualización en vivo'; renderLogs(); });
$('clear-logs').addEventListener('click', () => { logs = []; paused = false; $('pause-logs').textContent = 'Pausar'; $('log-status').textContent = 'Vista limpia · el diagnóstico conserva los eventos'; renderLogs(); });
document.querySelectorAll('[data-source]').forEach(button => button.addEventListener('click', () => { source = button.dataset.source; document.querySelectorAll('[data-source]').forEach(el => el.classList.toggle('active', el === button)); renderLogs(); }));
$('log-search').addEventListener('input', renderLogs); $('log-level').addEventListener('change', renderLogs);
$('copy-config').addEventListener('click', async () => { try { await navigator.clipboard.writeText($('pjsip-preview').textContent); toast('Configuración PJSIP copiada.'); } catch { toast('No se pudo copiar automáticamente. Seleccioná el texto de la configuración.'); } });
document.querySelectorAll('[data-diagnostic]').forEach(button => button.addEventListener('click', async () => { button.disabled = true; $('diagnostic-output').textContent = 'Consultando Asterisk…'; try { const result = await api('diagnostics', { kind: button.dataset.diagnostic }); $('diagnostic-output').textContent = `$ ${result.command}\n\n${result.output}`; } catch (error) { $('diagnostic-output').textContent = error.message; } finally { button.disabled = false; } }));
$('history-body').addEventListener('click', event => {
  const button = event.target.closest('[data-call]'); if (!button) return;
  const call = state.calls.find(c => c.id === button.dataset.call); if (!call) return;
  const rows = { Identificador: call.id, Modo: call.mode === 'demo' ? 'Simulación' : 'Real', Origen: call.callerId, 'Destino ingresado': call.destination.input || '—', 'Destino enviado': call.destination.dialed, Gateway: call.gateway, Canal: call.channel || call.channelRequest || '—', Inicio: dateFormat.format(new Date(call.createdAt)), Resultado: names[call.status] || call.status, Detalle: call.detail || '—', 'Causa Asterisk': call.cause || '—', 'Razón Originate': call.originateReason || '—' };
  showDialog('Detalle de la prueba', `<dl>${Object.entries(rows).map(([key, value]) => `<dt>${escape(key)}</dt><dd>${escape(value)}</dd>`).join('')}</dl><h3>Eventos AMI de la llamada</h3><pre>${escape(call.events?.length ? JSON.stringify(call.events, null, 2) : call.mode === 'demo' ? 'Simulación: no hay eventos reales de Asterisk.' : 'No se recibieron eventos AMI correlacionados.')}</pre>`);
});
$('close-dialog').addEventListener('click', () => $('detail-dialog').close());
$('detail-dialog').addEventListener('click', event => { if (event.target === $('detail-dialog')) { const r = event.target.getBoundingClientRect(); if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) event.target.close(); } });
$('guide-button').addEventListener('click', () => showDialog('Conectar el laboratorio', '<h3>1. Iniciar Asterisk y el panel</h3><p>Desde la carpeta del proyecto, generá la configuración e iniciá los contenedores:</p><pre>npm run setup\ndocker compose up --build -d</pre><p>Abrí <strong>http://localhost:3000</strong>. El panel indicará <strong>Modo real</strong> y AMI conectado cuando Asterisk esté listo. Si está corriendo npm run demo, detenelo primero para liberar el puerto.</p><h3>2. Revisar la red y la troncal</h3><p>Seleccioná la troncal configurada para esta instalación. La opción privada requiere ruta a la red de la central. Son alternativas de prueba; confirmá con la central cuál corresponde, que autorice la IP de salida de este Asterisk y qué formato de destino y origen requiere.</p><p>Se asume SIP por UDP, sin registro ni contraseña. Para NAT configurá en <code>.env</code> la dirección pública de este Asterisk, la red local y el reenvío UDP 5060 y RTP 10000–10039. Después recreá los contenedores.</p><h3>3. Ejecutar una prueba</h3><p>Activá <strong>Capturar SIP</strong> para registrar mensajes SIP, probá OPTIONS y revisá contactos. Una respuesta a OPTIONS prueba señalización; el marcado y el audio se verifican con una llamada. Un gateway también puede ignorar OPTIONS y aceptar INVITE.</p><p>Ingresá un Caller ID autorizado y un destino de prueba, revisá el número exacto que se enviará e iniciá la llamada. Si atiende, Asterisk reproduce un tono intermitente y cuelga al cumplirse el tiempo. Usá Finalizar llamada para cortar antes.</p><h3>Logs y resultados</h3><p>Los eventos AMI y los logs generales/SIP aparecen en la consola. El historial distingue simulaciones de llamadas reales. Exportar diagnóstico descarga las últimas 200 pruebas y hasta 500 eventos; puede contener números y mensajes SIP.</p>'));

async function init() {
  try {
    state = await api('state'); logs = await api('logs');
    $('endpoint').innerHTML = state.endpoints.map(e => `<option value="${escape(e.id)}">${escape(e.name)} · ${escape(e.host)}:${escape(e.port)}</option>`).join('');
    render(); renderLogs();
    const events = new EventSource('/api/events');
    events.onopen = async () => {
      streamConnected = true; $('stream-status').textContent = 'Panel en vivo'; $('stream-status').classList.add('online'); $('log-status').textContent = paused ? 'Vista pausada · se siguen guardando los eventos' : 'Actualización en vivo'; render();
      try { const backfill = await api('logs'); const existing = new Map(logs.map(log => [log.id, log])); for (const log of backfill) existing.set(log.id, log); logs = [...existing.values()].sort((a, b) => a.id - b.id).slice(-500); renderLogs(); } catch { /* El stream sigue funcionando. */ }
    };
    events.addEventListener('state', event => { state = JSON.parse(event.data); render(); });
    events.addEventListener('log', event => { const log = JSON.parse(event.data); if (!logs.some(l => l.id === log.id)) logs.push(log); logs = logs.slice(-500); renderLogs(); });
    events.onerror = () => { streamConnected = false; $('stream-status').textContent = 'Reconectando panel…'; $('stream-status').classList.remove('online'); $('log-status').textContent = 'Conexión con el panel interrumpida'; render(); };
  } catch (error) { $('stream-status').textContent = 'Panel sin conexión'; $('mode-banner').querySelector('strong').textContent = 'No se pudo conectar'; $('mode-banner').querySelector('div span').textContent = 'Verificá que el servidor esté activo y recargá la página.'; toast(error.message); }
}
init();
