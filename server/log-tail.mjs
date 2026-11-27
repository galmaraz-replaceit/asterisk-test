import { open, stat } from 'node:fs/promises';

export function followLog(file, onLine, onNotice) {
  let position = null, inode = null, partial = '', running = false, missing = false, stopped = false;
  async function poll() {
    if (running || stopped) return;
    running = true;
    let handle;
    try {
      const info = await stat(file);
      if (missing) { onNotice(`Logs disponibles: ${file}`); missing = false; }
      if (position === null || inode !== info.ino || info.size < position) {
        position = Math.max(0, info.size - 32000); partial = ''; inode = info.ino;
      }
      if (info.size > position) {
        handle = await open(file, 'r');
        const buffer = Buffer.alloc(Math.min(info.size - position, 65536));
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, position); position += bytesRead;
        const lines = (partial + buffer.subarray(0, bytesRead).toString('utf8')).split('\n'); partial = lines.pop();
        for (const line of lines) if (line.trim()) onLine(line.slice(0, 16000));
      }
    } catch (error) {
      if (!missing) { onNotice(`No se puede leer ${file}: ${error.code}. Los eventos AMI siguen disponibles.`); missing = true; }
    } finally { await handle?.close(); running = false; }
  }
  const interval = setInterval(poll, 1000); poll();
  return () => { stopped = true; clearInterval(interval); };
}
