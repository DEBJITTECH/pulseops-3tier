/**
 * Server-Sent Events (SSE) broker for real-time telemetry updates.
 */
export function createSseBroker({ keepaliveMs = 20000 } = {}) {
  const clients = new Set();
  let eventCounter = 0;

  const formatEvent = (event, data, id) =>
    `id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

  const keepaliveTimer = setInterval(() => {
    for (const res of clients) {
      try {
        res.write(': keepalive\n\n');
      } catch {
        clients.delete(res);
      }
    }
  }, keepaliveMs);
  keepaliveTimer.unref();

  return {
    addClient(req, res, initialSnapshot) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write('retry: 3000\n\n');
      res.write(formatEvent('snapshot', initialSnapshot, ++eventCounter));
      clients.add(res);

      const cleanup = () => {
        clients.delete(res);
      };
      req.on('close', cleanup);
      res.on('error', cleanup);
    },

    broadcast(event, data) {
      const payload = formatEvent(event, data, ++eventCounter);
      for (const res of clients) {
        try {
          res.write(payload);
        } catch {
          clients.delete(res);
        }
      }
    },

    clientCount() {
      return clients.size;
    },

    closeAll() {
      clearInterval(keepaliveTimer);
      for (const res of clients) {
        try {
          res.end();
        } catch {
          // Ignore already closed streams during shutdown
        }
      }
      clients.clear();
    },
  };
}
