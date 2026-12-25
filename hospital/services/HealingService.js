/**
 * HealingService – public healing, private hospital healing, broken-bone,
 * ad reduction, and claim handlers.
 * Every cost, duration, message and security check is identical to the original.
 *
 * Updated: Owner income history is now buffered / batched.
 * Updated: Public healing, claim, ad reduction, and broken-bone paths are now fully transactional.
 * Updated: client-facing fields (netWorth, expectedCurrentPeriodTax) are prepared via prepareForClient before every update-stats emit.
 */

const admin = require('firebase-admin');
const { logTransaction, getAvailableBalance, hasAdvancedBookkeeping, prepareForClient } = require('../../utils');
const {
  PUBLIC_HEAL_COST, PUBLIC_HEAL_DURATION_MS,
  AD_REDUCED_HEAL_DURATION_MS, BROKEN_BONE_COST,
  BROKEN_BONE_LOCATION, DEFAULT_PRIVATE_HEAL_COST,
  DEFAULT_PRIVATE_HEAL_DURATION_MS, EPINEPHRINE_DURATION_MINUTES,
  EPINEPHRINE_COOLDOWN_SECONDS, DEFAULT_ENHANCED_STAMINA_SECONDS,
  DEFAULT_ENHANCED_STAMINA_MINUTES
} = require('../../hospital_constants');
const { hospitalRepository } = require('./HospitalRepository');
const { bufferHospitalIncome } = require('./HospitalIncomeBuffer');

class HealingService {
  // ==================== PUBLIC HEALING ====================
  async startPublicHealing(db, socket) {
    const email = socket.data.email;
    if (!email) return;

    const docRef = db.collection('players').doc(email);

    // Fast-fail (non-authoritative)
    const pre = await docRef.get();
    if (!pre.exists) return;
    const preData = pre.data();
    const maxHp = preData.maxHealth || 100;

    if (preData.dead === true || (preData.health ?? maxHp) <= 0) {
      socket.emit('heal-result', { success: false, message: 'You are dead and cannot heal.' });
      return;
    }
    if (preData.healingEndTime && preData.healingEndTime > Date.now()) {
      socket.emit('heal-result', { success: false, message: 'You are already healing.' });
      return;
    }
    if (getAvailableBalance(preData) < PUBLIC_HEAL_COST) {
      socket.emit('heal-result', {
        success: false,
        message: 'Not enough money (some funds may be temporarily frozen).'
      });
      return;
    }

    try {
      await db.runTransaction(async (transaction) => {
        const doc = await transaction.get(docRef);
        if (!doc.exists) throw new Error('Player not found');

        const p = doc.data();
        const maxHp = p.maxHealth || 100;

        if (p.dead === true || (p.health ?? maxHp) <= 0) {
          throw new Error('Dead or no health');
        }
        if (p.healingEndTime && p.healingEndTime > Date.now()) {
          throw new Error('Already healing');
        }
        if (getAvailableBalance(p) < PUBLIC_HEAL_COST) {
          throw new Error('Not enough money');
        }

        const newBalance = (p.balance || 0) - PUBLIC_HEAL_COST;
        const healingEndTime = Date.now() + PUBLIC_HEAL_DURATION_MS;

        transaction.update(docRef, {
          balance: newBalance,
          usedAdForHealing: false,
          healingEndTime
        });

        // Transaction log inside the same transaction
        await logTransaction(socket, -PUBLIC_HEAL_COST, 'Started Healing ($50)', p, docRef, transaction);
      });

      // Success – fresh read for accurate client state
      const fresh = await docRef.get();
      const freshData = fresh.data();
      socket.emit('update-stats', prepareForClient(freshData));

      const publicTxPayload = {
        amount: -PUBLIC_HEAL_COST,
        description: 'Started Healing ($50)',
        balanceAfter: freshData.balance
      };
      if (hasAdvancedBookkeeping(freshData)) {
        publicTxPayload.timestamp = Date.now();
      }
      socket.emit('new-transaction', publicTxPayload);

      socket.emit('heal-result', {
        success: true,
        message: 'Healing started... (6 minutes remaining)'
      });
    } catch (err) {
      if (err.message === 'Not enough money') {
        socket.emit('heal-result', {
          success: false,
          message: 'Not enough money (some funds may be temporarily frozen).'
        });
      } else if (err.message === 'Already healing') {
        socket.emit('heal-result', { success: false, message: 'You are already healing.' });
      } else if (err.message === 'Dead or no health') {
        socket.emit('heal-result', { success: false, message: 'You are dead and cannot heal.' });
      } else {
        console.error('startPublicHealing transaction error:', err);
        socket.emit('heal-result', { success: false, message: 'Healing failed. Please try again.' });
      }
    }
  }

  async claimPublicHealing(db, socket) {
    const email = socket.data.email;
    if (!email) return;

    const docRef = db.collection('players').doc(email);

    try {
      await db.runTransaction(async (transaction) => {
        const doc = await transaction.get(docRef);
        if (!doc.exists) throw new Error('Player not found');

        const p = doc.data();

        if (!p.healingEndTime || p.healingEndTime > Date.now()) {
          throw new Error('Not finished');
        }

        const maxHealth = p.maxHealth || 100;

        transaction.update(docRef, {
          health: maxHealth,
          healingEndTime: 0
        });
      });

      const fresh = await docRef.get();
      const freshData = fresh.data();
      socket.emit('update-stats', prepareForClient(freshData));
      socket.emit('heal-result', {
        success: true,
        message: '✅ You are now fully healed!'
      });
    } catch (err) {
      if (err.message === 'Not finished') {
        socket.emit('heal-result', { success: false, message: 'Healing is not finished yet.' });
      } else {
        console.error('claimPublicHealing transaction error:', err);
        socket.emit('heal-result', { success: false, message: 'Could not claim healing. Please try again.' });
      }
    }
  }

  // ==================== AD REDUCTION (public only) ====================
  async watchAdForFasterHealing(db, socket) {
    const email = socket.data.email;
    if (!email) return;

    const docRef = db.collection('players').doc(email);

    try {
      await db.runTransaction(async (transaction) => {
        const doc = await transaction.get(docRef);
        if (!doc.exists) throw new Error('Player not found');

        const p = doc.data();

        if (!p.healingEndTime || p.healingEndTime <= Date.now()) {
          throw new Error('Not healing');
        }
        if (p.usedAdForHealing === true) {
          throw new Error('Ad already used');
        }

        const newHealingEndTime = Date.now() + AD_REDUCED_HEAL_DURATION_MS;
        const finalEndTime = (newHealingEndTime < p.healingEndTime)
          ? newHealingEndTime
          : p.healingEndTime;

        transaction.update(docRef, {
          healingEndTime: finalEndTime,
          usedAdForHealing: true
        });
      });

      const fresh = await docRef.get();
      const freshData = fresh.data();
      socket.emit('update-stats', prepareForClient(freshData));
      socket.emit('heal-result', {
        success: true,
        message: '✅ Ad watched! Healing time reduced to 3 minutes total.'
      });

      console.log(`[HEALING] ${email} used ad to reduce healing time`);
    } catch (err) {
      if (err.message === 'Not healing') {
        socket.emit('heal-result', { success: false, message: 'You are not currently healing.' });
      } else if (err.message === 'Ad already used') {
        socket.emit('heal-result', { success: false, message: 'You already used an ad to speed up this healing.' });
      } else {
        console.error('watchAdForFasterHealing transaction error:', err);
        socket.emit('heal-result', { success: false, message: 'Could not apply ad reduction. Please try again.' });
      }
    }
  }

  // ==================== BROKEN BONE ====================
  async healBrokenBone(db, socket) {
    const email = socket.data.email;
    if (!email) return;

    const docRef = db.collection('players').doc(email);

    // Fast-fail
    const pre = await docRef.get();
    if (!pre.exists) return;
    const preData = pre.data();
    const maxHp = preData.maxHealth || 100;

    if (preData.dead === true || (preData.health ?? maxHp) <= 0) {
      socket.emit('heal-broken-bone-result', { success: false, message: 'You are dead and cannot heal.' });
      return;
    }
    if (preData.location !== BROKEN_BONE_LOCATION) {
      socket.emit('heal-broken-bone-result', {
        success: false,
        message: 'Orthopedic Surgeon is only available in Lónghǎi.'
      });
      return;
    }
    if (!preData.hasBrokenBone) {
      socket.emit('heal-broken-bone-result', { success: false, message: 'You do not have a broken bone to heal.' });
      return;
    }
    if (getAvailableBalance(preData) < BROKEN_BONE_COST) {
      socket.emit('heal-broken-bone-result', {
        success: false,
        message: 'Not enough money ($110 required). Some funds may be temporarily frozen.'
      });
      return;
    }

    try {
      await db.runTransaction(async (transaction) => {
        const doc = await transaction.get(docRef);
        if (!doc.exists) throw new Error('Player not found');

        const p = doc.data();
        const maxHp = p.maxHealth || 100;

        if (p.dead === true || (p.health ?? maxHp) <= 0) {
          throw new Error('Dead or no health');
        }
        if (p.location !== BROKEN_BONE_LOCATION) {
          throw new Error('Wrong location');
        }
        if (!p.hasBrokenBone) {
          throw new Error('No broken bone');
        }
        if (getAvailableBalance(p) < BROKEN_BONE_COST) {
          throw new Error('Not enough money');
        }

        const newBalance = (p.balance || 0) - BROKEN_BONE_COST;

        transaction.update(docRef, {
          balance: newBalance,
          hasBrokenBone: false,
          bonePenaltyEndTimeLow: 0,
          bonePenaltyEndTimeMid: 0,
          bonePenaltyEndTimeHigh: 0
        });

        await logTransaction(socket, -BROKEN_BONE_COST, 'Broken Bone Healing ($110)', p, docRef, transaction);
      });

      const fresh = await docRef.get();
      const freshData = fresh.data();
      socket.emit('update-stats', prepareForClient(freshData));

      const boneTxPayload = {
        amount: -BROKEN_BONE_COST,
        description: 'Broken Bone Healing ($110)',
        balanceAfter: freshData.balance
      };
      if (hasAdvancedBookkeeping(freshData)) {
        boneTxPayload.timestamp = Date.now();
      }
      socket.emit('new-transaction', boneTxPayload);

      socket.emit('heal-broken-bone-result', {
        success: true,
        message: '🦴 Bone healed! You feel much better.'
      });
    } catch (err) {
      if (err.message === 'Not enough money') {
        socket.emit('heal-broken-bone-result', {
          success: false,
          message: 'Not enough money ($110 required). Some funds may be temporarily frozen.'
        });
      } else if (err.message === 'No broken bone') {
        socket.emit('heal-broken-bone-result', { success: false, message: 'You do not have a broken bone to heal.' });
      } else if (err.message === 'Wrong location') {
        socket.emit('heal-broken-bone-result', {
          success: false,
          message: 'Orthopedic Surgeon is only available in Lónghǎi.'
        });
      } else if (err.message === 'Dead or no health') {
        socket.emit('heal-broken-bone-result', { success: false, message: 'You are dead and cannot heal.' });
      } else {
        console.error('healBrokenBone transaction error:', err);
        socket.emit('heal-broken-bone-result', { success: false, message: 'Could not heal broken bone. Please try again.' });
      }
    }
  }

  // ==================== PRIVATE HOSPITAL HEALING ====================
  async startPrivateHealing(db, socket, data, { onlineSockets }) {
    const patientEmail = socket.data.email;
    const hospitalDocId = data?.hospitalDocId;
    const ownerEmail = hospitalRepository.get(hospitalDocId)?.ownerEmail;

    if (!patientEmail || !hospitalDocId || !ownerEmail) return;

    // Owners use their own hospital for free. No money may move: the patient and
    // the owner are the same record, so saving both balances would create money.
    const isOwnHospital = patientEmail === ownerEmail;

    const patientRef = db.collection('players').doc(patientEmail);
    const ownerRef = db.collection('players').doc(ownerEmail);
    const hospitalRef = db.collection('hospitals').doc(hospitalDocId);

    // Pre-checks
    const patientDocCheck = await patientRef.get();
    if (patientDocCheck.exists) {
      const patientData = patientDocCheck.data();
      const maxHp = patientData.maxHealth || 100;

      if (patientData.dead === true || (patientData.health ?? maxHp) <= 0) {
        socket.emit('heal-result', {
          success: false,
          message: 'You are dead and cannot heal.'
        });
        return;
      }

      if (patientData.healingEndTime && patientData.healingEndTime > Date.now()) {
        socket.emit('heal-result', {
          success: false,
          message: 'You are already healing.'
        });
        return;
      }
    }

    const hospitalDocCheck = await hospitalRef.get();
    if (!hospitalDocCheck.exists) {
      socket.emit('heal-result', { success: false, message: 'Hospital no longer exists.' });
      return;
    }
    const hospitalCheckData = hospitalDocCheck.data();
    if (!hospitalCheckData.offerInjuryHealing) {
      socket.emit('heal-result', {
        success: false,
        message: 'This hospital is not currently offering injury healing.'
      });
      return;
    }
    if (!hospitalCheckData.ownerEmail || hospitalCheckData.ownerEmail !== ownerEmail) {
      socket.emit('heal-result', {
        success: false,
        message: 'This hospital is no longer owned by the specified owner.'
      });
      return;
    }

    try {
      let actualHealCost = DEFAULT_PRIVATE_HEAL_COST;
      let actualDurationMs = DEFAULT_PRIVATE_HEAL_DURATION_MS;
      let capturedOwnerBalance = null;

      await db.runTransaction(async (transaction) => {
        const patientDoc = await transaction.get(patientRef);
        if (!patientDoc.exists) return;

        const patient = patientDoc.data();
        const maxHp = patient.maxHealth || 100;

        if (patient.healingEndTime && patient.healingEndTime > Date.now()) {
          throw new Error('Already healing');
        }

        if (patient.dead === true || (patient.health ?? maxHp) <= 0) {
          throw new Error('Dead or no health');
        }

        const hospitalDoc = await transaction.get(hospitalRef);
        if (!hospitalDoc.exists) {
          throw new Error('Hospital no longer exists');
        }
        const hospitalData = hospitalDoc.data();

        if (!hospitalData.offerInjuryHealing) {
          throw new Error('Service not offered');
        }

        if (!hospitalData.ownerEmail || hospitalData.ownerEmail !== ownerEmail) {
          throw new Error('Invalid hospital owner');
        }

        const healCost = hospitalData.customHealCost ?? DEFAULT_PRIVATE_HEAL_COST;
        const healingDuration = hospitalData.customHealingDuration ?? DEFAULT_PRIVATE_HEAL_DURATION_MS;

        actualHealCost = healCost;
        actualDurationMs = healingDuration;

        if (isOwnHospital) {
          transaction.update(patientRef, { healingEndTime: Date.now() + healingDuration });
          return;
        }

        const ownerDoc = await transaction.get(ownerRef);
        if (!ownerDoc.exists) return;

        const owner = ownerDoc.data();

        const availableBalance = getAvailableBalance(patient);
        if (availableBalance < healCost) {
          throw new Error('Not enough money');
        }

        const newPatientBalance = (patient.balance || 0) - healCost;
        const newOwnerBalance = (owner.balance || 0) + healCost;
        capturedOwnerBalance = newOwnerBalance;

        // Patient side
        transaction.update(patientRef, {
          balance: newPatientBalance,
          healingEndTime: Date.now() + healingDuration
        });

        // Owner side – balance only (history is buffered)
        transaction.update(ownerRef, {
          balance: newOwnerBalance
        });

        // Patient always gets a detailed receipt
        const patientTxRef = patientRef.collection('transactions').doc();
        transaction.set(patientTxRef, {
          amount: -healCost,
          description: `Healed at Private Hospital ($${healCost})`,
          balanceAfter: newPatientBalance,
          timestamp: admin.firestore.FieldValue.serverTimestamp()
        });

        // NOTE: Owner transaction history is NO LONGER written here.
        // It is buffered and flushed later by HospitalIncomeBuffer.
      });

      // ===== AFTER successful transaction =====

      // Buffer the owner's history entry
      if (!isOwnHospital) {
        bufferHospitalIncome(
          db,
          ownerEmail,
          actualHealCost,
          `Private Hospital Healing Fee ($${actualHealCost})`,
          hospitalDocId,
          onlineSockets,
          capturedOwnerBalance
        );
      }

      // Notify patient
      const durationMinutes = Math.floor(actualDurationMs / 60000);
      const durationSeconds = Math.floor((actualDurationMs % 60000) / 1000);
      const durationText = durationSeconds > 0
        ? `${durationMinutes}:${durationSeconds.toString().padStart(2, '0')}`
        : `${durationMinutes} minutes`;

      const freshPatient = await patientRef.get();
      const patientData = freshPatient.data();

      if (isOwnHospital) {
        socket.emit('update-stats', prepareForClient(patientData));
        socket.emit('heal-result', {
          success: true,
          message: `Healing started for free at your own hospital (${durationText})`
        });
        console.log(`[PRIVATE HEAL] ${patientEmail} healed for free at their own hospital — duration: ${actualDurationMs}ms`);
        return;
      }

      const txPayload = {
        amount: -actualHealCost,
        description: `Healed at Private Hospital ($${actualHealCost})`,
        balanceAfter: patientData.balance
      };
      if (hasAdvancedBookkeeping(patientData)) {
        txPayload.timestamp = Date.now();
      }
      socket.emit('new-transaction', txPayload);
      socket.emit('update-stats', prepareForClient(patientData));
      socket.emit('heal-result', {
        success: true,
        message: `Healing started for $${actualHealCost} (${durationText})`
      });

      // Notify owner of new balance only (history comes later via buffer flush)
      const ownerDoc = await ownerRef.get();
      const owner = ownerDoc.data();
      if (owner && owner.displayName && onlineSockets) {
        const ownerSocket = onlineSockets.get(owner.displayName);
        if (ownerSocket) {
          const ownerData = ownerDoc.data();
          ownerSocket.emit('update-stats', prepareForClient(ownerData));
        }
      }

      console.log(
        `[PRIVATE HEAL] ${patientEmail} paid $${actualHealCost} to ${ownerEmail} — duration: ${actualDurationMs}ms (history buffered)`
      );
    } catch (error) {
      console.error('Private healing error:', error);

      if (error.message === 'Not enough money') {
        const freshHospital = await hospitalRef.get();
        const cost = freshHospital.exists
          ? (freshHospital.data().customHealCost ?? DEFAULT_PRIVATE_HEAL_COST)
          : DEFAULT_PRIVATE_HEAL_COST;

        socket.emit('heal-result', {
          success: false,
          message: `Not enough money ($${cost} required).`
        });
      } else if (error.message === 'Already healing') {
        socket.emit('heal-result', { success: false, message: 'You are already healing.' });
      } else if (error.message === 'Service not offered' || error.message === 'Hospital no longer exists') {
        socket.emit('heal-result', {
          success: false,
          message: 'This hospital is not currently offering injury healing.'
        });
      } else if (error.message === 'Dead or no health') {
        socket.emit('heal-result', {
          success: false,
          message: 'You are dead and cannot heal.'
        });
      } else if (error.message === 'Invalid hospital owner') {
        socket.emit('heal-result', {
          success: false,
          message: 'This hospital is no longer owned by that player.'
        });
      }
    }
  }

  async claimPrivateHealing(db, socket) {
    const email = socket.data.email;
    if (!email) return;

    const docRef = db.collection('players').doc(email);
    const doc = await docRef.get();
    if (!doc.exists) return;

    let p = doc.data();
    if (!p.healingEndTime || p.healingEndTime > Date.now()) return;

    const maxHealth = p.maxHealth || 100;

    await docRef.update({
      health: maxHealth,
      healingEndTime: 0
    });

    const fresh = await docRef.get();
    const freshData = fresh.data();
    socket.emit('update-stats', prepareForClient(freshData));
    socket.emit('heal-result', { success: true, message: '✅ Fully healed at private hospital!' });
  }

  // ==================== ENHANCED STAMINA PURCHASE ====================
  async purchaseEnhancedStamina(db, socket, data, { onlineSockets }) {
    const patientEmail = socket.data.email;
    const hospitalDocId = data?.hospitalDocId;
    const ownerEmail = hospitalRepository.get(hospitalDocId)?.ownerEmail;

    if (!patientEmail || !hospitalDocId || !ownerEmail) return;

    // Owners use their own hospital for free. No money may move: the patient and
    // the owner are the same record, so saving both balances would create money.
    const isOwnHospital = patientEmail === ownerEmail;

    const patientRef = db.collection('players').doc(patientEmail);
    const ownerRef = db.collection('players').doc(ownerEmail);
    const hospitalRef = db.collection('hospitals').doc(hospitalDocId);

    let buffDurationMinutes = DEFAULT_ENHANCED_STAMINA_MINUTES;
    let cooldownSeconds = DEFAULT_ENHANCED_STAMINA_SECONDS;
    let actualCost = 150;
    let capturedOwnerBalance = null;

    try {
      await db.runTransaction(async (transaction) => {
        const patientDoc = await transaction.get(patientRef);
        if (!patientDoc.exists) throw new Error('Player not found');

        const patient = patientDoc.data();

        if (patient.enhancedStaminaEndTime && patient.enhancedStaminaEndTime > Date.now()) {
          throw new Error('Enhanced Stamina is already active');
        }

        const hospitalDoc = await transaction.get(hospitalRef);
        if (!hospitalDoc.exists) throw new Error('Hospital not found');

        const hospitalData = hospitalDoc.data();

        if (hospitalData.ownerEmail !== ownerEmail) {
          throw new Error('Hospital owner not found');
        }

        if (!hospitalData.offerEnhancedStamina) {
          throw new Error('This hospital is not offering Enhanced Stamina');
        }

        const cost = hospitalData.customStaminaCost ?? 150;
        actualCost = cost;

        const availableBalance = getAvailableBalance(patient);
        if (!isOwnHospital && availableBalance < cost) {
          throw new Error('Not enough money');
        }

        const ownerDoc = await transaction.get(ownerRef);
        if (!ownerDoc.exists) throw new Error('Hospital owner not found');

        const owner = ownerDoc.data();

        const newPatientBalance = (patient.balance || 0) - cost;
        const newOwnerBalance = (owner.balance || 0) + cost;
        capturedOwnerBalance = newOwnerBalance;

        const selectedQuality = hospitalData.selectedEpinephrineQuality;

        if (selectedQuality && selectedQuality >= 1 && selectedQuality <= 5) {
          const ownerInventory = owner.inventory || [];
          const index = ownerInventory.findIndex(item =>
            item.name === "Epinephrine solution" && item.quality === selectedQuality
          );

          if (index !== -1) {
            buffDurationMinutes = EPINEPHRINE_DURATION_MINUTES[selectedQuality] || DEFAULT_ENHANCED_STAMINA_MINUTES;
            cooldownSeconds = EPINEPHRINE_COOLDOWN_SECONDS[selectedQuality] || DEFAULT_ENHANCED_STAMINA_SECONDS;
            ownerInventory.splice(index, 1);
            transaction.update(ownerRef, { inventory: ownerInventory });
          }
        }

        const buffEndTime = Date.now() + (buffDurationMinutes * 60 * 1000);

        // Patient
        transaction.update(patientRef, {
          enhancedStaminaEndTime: buffEndTime,
          enhancedStaminaSeconds: cooldownSeconds
        });
        if (isOwnHospital) return;

        transaction.update(patientRef, { balance: newPatientBalance });

        // Owner – balance only
        transaction.update(ownerRef, {
          balance: newOwnerBalance
        });

        // Patient receipt
        const patientTxRef = patientRef.collection('transactions').doc();
        transaction.set(patientTxRef, {
          amount: -cost,
          description: `Purchased Enhanced Stamina (${hospitalData.location})`,
          balanceAfter: newPatientBalance,
          timestamp: admin.firestore.FieldValue.serverTimestamp()
        });

        // Owner history is buffered – NOT written here
      });

      // ===== AFTER successful transaction =====
      if (!isOwnHospital) {
        bufferHospitalIncome(
          db,
          ownerEmail,
          actualCost,
          `Enhanced Stamina Service Fee`,
          hospitalDocId,
          onlineSockets,
          capturedOwnerBalance
        );
      }

      const freshPatient = await patientRef.get();
      const freshOwnerDoc = await ownerRef.get();
      const patientData = freshPatient.data();
      const ownerData = freshOwnerDoc.data();

      socket.emit('update-stats', prepareForClient(patientData));

      if (ownerData && ownerData.displayName && onlineSockets) {
        const ownerSocket = onlineSockets.get(ownerData.displayName);
        if (ownerSocket) {
          ownerSocket.emit('update-stats', prepareForClient(ownerData));
        }
      }

      socket.emit('enhanced-stamina-purchased', {
        success: true,
        message: `Enhanced Stamina activated! -${cooldownSeconds}s cooldown for ${buffDurationMinutes} minutes.`
      });
    } catch (error) {
      console.error('Enhanced Stamina purchase error:', error.message);
      socket.emit('enhanced-stamina-purchased', {
        success: false,
        message: error.message
      });
    }
  }
}

const healingService = new HealingService();

module.exports = {
  HealingService,
  healingService
};
