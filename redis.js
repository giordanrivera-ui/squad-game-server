'use strict';

const { createClient } = require('redis');

const redisClient = createClient({
  url: process.env.REDIS_URL
});

redisClient.on('error', (err) => {
  console.error('[REDIS] Error:', err);
});

redisClient.on('connect', () => {
  console.log('[REDIS] Connecting...');
});

redisClient.on('ready', () => {
  console.log('[REDIS] Connected and ready!');
});

async function connectRedis() {
  if (!redisClient.isOpen) {
    await redisClient.connect();
  }
}

module.exports = { redisClient, connectRedis };