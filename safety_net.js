// safety_net.js
// ==================== SAFETY NET ====================
// Without this, one error while handling one player's message shuts down the
// whole server and disconnects everyone. With it, the error is written to the
// log, that message is ignored, and the server keeps running.
//
// It is a backup. Actions should still check what they receive.

function logError(where, err) {
  console.error(`[SAFETY] ${where}:`, err);
}

// Call this first for every new connection. From then on, every
// socket.on(...) handler is protected, including ones added later.
function protectSocket(socket) {
  const originalOn = socket.on.bind(socket);
  socket.on = (event, handler) => originalOn(event, async (...args) => {
    try {
      await handler(...args);
    } catch (err) {
      logError(`"${event}" from ${socket.data?.displayName || 'a player who is not logged in'} failed`, err);
    }
  });
}

// Call once when the server starts. Covers work that nobody waits for, such as
// timers and handlers that start something in the background.
function protectBackgroundWork() {
  process.on('unhandledRejection', (err) => logError('Background work failed', err));
}

module.exports = { protectSocket, protectBackgroundWork };
