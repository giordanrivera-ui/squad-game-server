require('dotenv').config();
I 
'use strict';

const { taxiService } = require('./application/TaxiService');
const { scheduler } = require('./infrastructure/Scheduler');

/**
 * Public API – drop-in replacement for the old taxi_tycoon.js
 */

async function startTaxiScheduler(db, deps) {
  return taxiService.start(db, deps);
}

async function processOverdueTaxiForPlayer(db, email, onlineSockets) {
  return taxiService.processOverdueForPlayer(email, onlineSockets);
}

function registerTaxiHandlers(socket, { db }) {
  taxiService.registerHandlers(socket, { db });
}

async function rebuildTaxiScheduler(db) {
  // Now a real lightweight rebuild of pending timestamps only
  return taxiService.rebuildPendingTimestamps();
}

module.exports = {
  startTaxiScheduler,
  processOverdueTaxiForPlayer,
  registerTaxiHandlers,
  rebuildTaxiScheduler,

  // Optional direct access
  taxiService,
  scheduler,
};