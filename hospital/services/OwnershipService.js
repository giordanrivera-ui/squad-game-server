/**
 * OwnershipService – claim, release, service toggles, custom costs/durations,
 * epinephrine quality selection.
 * All validation rules and messages match the original exactly.
 *
 * Updated: Flushes hospital income buffer on release.
 * Updated: All ownership mutations are now atomic via Firestore transactions.
 * Fixed: Timer cancellation now only happens after a successful claim/release transaction.
 * Fixed: On release, only the released hospital's income buffer is flushed, and only after the transaction succeeds.
 */

const { getAvailableBalance } = require('../../utils');
const {
  ALLOWED_HOSPITAL_SERVICE_FIELDS,
  DEFAULT_PRIVATE_HEAL_COST,
  DEFAULT_PRIVATE_HEAL_DURATION_MS,
  DEFAULT_STAMINA_COST,
  DEFAULT_CONSTITUTION_COST,
  MAINTENANCE_CHECK_INTERVAL_MS
} = require('../../hospital_constants');
const { hospitalRepository } = require('./HospitalRepository');
const { timerService } = require('./TimerService');
const { flushHospitalIncomeBufferForHospital } = require('./HospitalIncomeBuffer');
const { maintenanceService } = require('./MaintenanceService');

class OwnershipService {
  async claimHospital(socket, data) {
    const email = socket.data.email;
    const displayName = socket.data.displayName;

    if (!email || !displayName || typeof data?.location !== 'string' || typeof data.index !== 'number') {
      socket.emit('hospital-claim-result', { success: false, message: 'Invalid request.' });
      return;
    }

    const docId = `${data.location}-hospital-${data.index}`;
    const hospital = hospitalRepository.get(docId);

    if (!hospital) {
      socket.emit('hospital-claim-result', { success: false, message: 'Hospital does not exist.' });
      return;
    }

    // Fast-fail (still useful, but not authoritative)
    if (hospital.isPublic) {
      socket.emit('hospital-claim-result', { success: false, message: 'Public hospitals cannot be claimed.' });
      return;
    }
    if (hospital.ownerEmail) {
      socket.emit('hospital-claim-result', { success: false, message: 'This hospital is already owned.' });
      return;
    }

    try {
      const applied = await hospitalRepository.updateWithTransaction(docId, async (transaction, currentData) => {
        // Authoritative checks inside the transaction
        if (currentData.isPublic === true) {
          throw new Error('Public hospitals cannot be claimed.');
        }
        if (currentData.ownerEmail) {
          throw new Error('This hospital is already owned.');
        }

        // Full claim update (mirrors Hospital.applyClaim)
        return {
          ownerEmail: email,
          ownerDisplayName: displayName,
          claimedAt: Date.now(),
          offerInjuryHealing: false,
          offerOrthopedicServices: false,
          offerPerformanceTherapy: false,
          offerDiseaseTherapy: false,
          customHealCost: DEFAULT_PRIVATE_HEAL_COST,
          customHealingDuration: DEFAULT_PRIVATE_HEAL_DURATION_MS,
          customStaminaCost: DEFAULT_STAMINA_COST,
          customConstitutionCost: DEFAULT_CONSTITUTION_COST,
          hasEfficientDoctors: false,
          efficientDoctorsResearchEndTime: 0,
          hasEnhancedStamina: false,
          enhancedStaminaResearchEndTime: 0,
          hasEnhancedConstitution: false,
          enhancedConstitutionResearchEndTime: 0,
          offerEnhancedStamina: false,
          offerEnhancedConstitution: false,
          selectedEpinephrineQuality: null,
          nextResearchEndTime: 0,
          nextMaintenanceTime: null
        };
      });

      if (!applied) {
        socket.emit('hospital-claim-result', { success: false, message: 'Claim failed.' });
        return;
      }

      // Only cancel timers after the claim has successfully committed
      timerService.cancelAllForHospital(docId);
      maintenanceService.cancelMaintenance(docId);

      socket.emit('hospital-claim-result', {
        success: true,
        message: `You now own the private hospital in ${data.location}!`
      });
      console.log(`[HOSPITAL] ${displayName} claimed ${docId} — broadcast sent to all players`);
    } catch (err) {
      socket.emit('hospital-claim-result', {
        success: false,
        message: err.message || 'This hospital is already owned.'
      });
    }
  }

  async releaseHospital(socket, data) {
    const email = socket.data.email;
    const { docId } = data ?? {};
    if (!email || !docId) return;

    const hospital = hospitalRepository.get(docId);
    if (!hospital) return;

    // Fast-fail
    if (!hospital.isOwnedBy(email)) {
      socket.emit('error', { message: 'You do not own this hospital.' });
      return;
    }

    try {
      await this._release(docId, email);
    } catch (err) {
      socket.emit('error', { message: err.message || 'Release failed.' });
    }
  }

  /**
   * Gives up every hospital of a player who died or deleted their account. The
   * running server must know too, or nobody can claim them until it restarts.
   */
  async releaseAllOf(email) {
    for (const [docId, hospital] of hospitalRepository.cache) {
      if (!hospital.isOwnedBy(email)) continue;
      try {
        await this._release(docId, email);
      } catch (err) {
        console.error(`[HOSPITAL] Could not release ${docId}:`, err);
      }
    }
  }

  async _release(docId, email) {
    await hospitalRepository.updateWithTransaction(docId, async (transaction, currentData) => {
      if (currentData.ownerEmail !== email) {
        throw new Error('You do not own this hospital.');
      }

      // Mirrors Hospital.applyRelease
      return {
        ownerEmail: null,
        ownerDisplayName: null,
        claimedAt: null,
        customHealCost: DEFAULT_PRIVATE_HEAL_COST,
        customHealingDuration: DEFAULT_PRIVATE_HEAL_DURATION_MS,
        customStaminaCost: DEFAULT_STAMINA_COST,
        customConstitutionCost: DEFAULT_CONSTITUTION_COST,
        hasEfficientDoctors: false,
        efficientDoctorsResearchEndTime: 0,
        hasEnhancedStamina: false,
        enhancedStaminaResearchEndTime: 0,
        hasEnhancedConstitution: false,
        enhancedConstitutionResearchEndTime: 0,
        offerEnhancedStamina: false,
        offerEnhancedConstitution: false,
        selectedEpinephrineQuality: null,
        nextResearchEndTime: 0,
        nextMaintenanceTime: null
        // Intentionally leave other service toggles as-is (matches original)
      };
    });

    // Only reached if the transaction succeeded
    timerService.cancelAllForHospital(docId);
    maintenanceService.cancelMaintenance(docId);

    const db = hospitalRepository.db;
    if (db) {
      await flushHospitalIncomeBufferForHospital(db, email, docId, null);
    }

    console.log(`[HOSPITAL] ${email} released hospital ${docId}`);
  }

  async updateHospitalService(socket, data, { db }) {
    const email = socket.data.email;
    const { docId, field, value } = data ?? {};

    if (!email || !docId || !field || typeof value !== 'boolean') {
      socket.emit('error', { message: 'Invalid hospital service update.' });
      return;
    }

    if (!ALLOWED_HOSPITAL_SERVICE_FIELDS.includes(field)) {
      socket.emit('error', { message: 'Invalid service field.' });
      return;
    }

    const hospital = hospitalRepository.get(docId);
    if (!hospital) return;

    if (!hospital.isOwnedBy(email)) {
      socket.emit('error', { message: 'You do not own this hospital.' });
      return;
    }

    try {
      await hospitalRepository.updateWithTransaction(docId, async (transaction, currentData) => {
        if (currentData.ownerEmail !== email) {
          throw new Error('You do not own this hospital.');
        }

        // Special case: enabling Injury Healing requires ≥ $100 available
        if (field === 'offerInjuryHealing' && value === true) {
          const playerRef = db.collection('players').doc(email);
          const playerSnap = await transaction.get(playerRef);
          const playerData = playerSnap.exists ? playerSnap.data() : {};
          const availableBalance = getAvailableBalance(playerData);
          if (availableBalance < 100) {
            throw new Error('You need at least $100 available balance to enable Injury Healing (maintenance fee).');
          }

          return {
            [field]: value,
            nextMaintenanceTime: Date.now() + MAINTENANCE_CHECK_INTERVAL_MS
          };
        }

        if (field === 'offerInjuryHealing' && value === false) {
          return {
            [field]: value,
            nextMaintenanceTime: null
          };
        }

        return { [field]: value };
      });

      console.log(`[HOSPITAL] ${email} updated ${field} on ${docId} → ${value}`);

      // Precise maintenance timer
      if (field === 'offerInjuryHealing') {
        if (value === true) {
          const h = hospitalRepository.get(docId);
          if (h?.nextMaintenanceTime) {
            maintenanceService.scheduleMaintenance(docId, h.nextMaintenanceTime);
          }
        } else {
          maintenanceService.cancelMaintenance(docId);
          console.log(`[HOSPITAL] Injury Healing turned OFF for ${docId} — maintenance fee stopped`);
        }
      }
    } catch (err) {
      socket.emit('error', { message: err.message || 'Update failed.' });
    }
  }

  async updateHealCost(socket, data) {
    const email = socket.data.email;
    const { docId, newCost } = data ?? {};

    if (!email || !docId || typeof newCost !== 'number' || newCost < 1) {
      socket.emit('error', { message: 'Invalid heal cost.' });
      return;
    }

    const hospital = hospitalRepository.get(docId);
    if (!hospital) return;

    if (!hospital.isOwnedBy(email)) {
      socket.emit('error', { message: 'You do not own this hospital.' });
      return;
    }

    try {
      await hospitalRepository.updateWithTransaction(docId, async (transaction, currentData) => {
        if (currentData.ownerEmail !== email) {
          throw new Error('You do not own this hospital.');
        }
        return { customHealCost: newCost };
      });

      console.log(`[HOSPITAL] ${email} changed heal cost of ${docId} to $${newCost}`);
    } catch (err) {
      socket.emit('error', { message: err.message || 'Update failed.' });
    }
  }

  async updateHealingDuration(socket, data) {
    const email = socket.data.email;
    const { docId, healingDurationMs } = data ?? {};

    if (!email || !docId || typeof healingDurationMs !== 'number') {
      socket.emit('error', { message: 'Invalid healing duration.' });
      return;
    }

    const hospital = hospitalRepository.get(docId);
    if (!hospital) return;

    if (!hospital.isOwnedBy(email)) {
      socket.emit('error', { message: 'You do not own this hospital.' });
      return;
    }

    if (!hospital.isValidHealingDuration(healingDurationMs)) {
      const hasEfficient = hospital.hasEfficientDoctors === true;
      socket.emit('error', {
        message: hasEfficient
          ? 'Healing duration must be between 2:00 and 4:00.'
          : 'Healing duration must be between 3:00 and 4:00.'
      });
      return;
    }

    try {
      await hospitalRepository.updateWithTransaction(docId, async (transaction, currentData) => {
        if (currentData.ownerEmail !== email) {
          throw new Error('You do not own this hospital.');
        }
        return { customHealingDuration: healingDurationMs };
      });

      console.log(`[HOSPITAL] ${email} changed healing duration of ${docId} to ${healingDurationMs} ms`);
    } catch (err) {
      socket.emit('error', { message: err.message || 'Update failed.' });
    }
  }

  async updateStaminaCost(socket, data) {
    const email = socket.data.email;
    const { docId, newCost } = data ?? {};

    if (!email || !docId || typeof newCost !== 'number' || newCost < 1) {
      socket.emit('error', { message: 'Invalid stamina cost.' });
      return;
    }

    const hospital = hospitalRepository.get(docId);
    if (!hospital) return;

    if (!hospital.isOwnedBy(email)) {
      socket.emit('error', { message: 'You do not own this hospital.' });
      return;
    }

    try {
      await hospitalRepository.updateWithTransaction(docId, async (transaction, currentData) => {
        if (currentData.ownerEmail !== email) {
          throw new Error('You do not own this hospital.');
        }
        return { customStaminaCost: newCost };
      });

      console.log(`[HOSPITAL] ${email} changed Stamina cost of ${docId} to $${newCost}`);
    } catch (err) {
      socket.emit('error', { message: err.message || 'Update failed.' });
    }
  }

  async updateConstitutionCost(socket, data) {
    const email = socket.data.email;
    const { docId, newCost } = data ?? {};

    if (!email || !docId || typeof newCost !== 'number' || newCost < 1) {
      socket.emit('error', { message: 'Invalid constitution cost.' });
      return;
    }

    const hospital = hospitalRepository.get(docId);
    if (!hospital) return;

    if (!hospital.isOwnedBy(email)) {
      socket.emit('error', { message: 'You do not own this hospital.' });
      return;
    }

    try {
      await hospitalRepository.updateWithTransaction(docId, async (transaction, currentData) => {
        if (currentData.ownerEmail !== email) {
          throw new Error('You do not own this hospital.');
        }
        return { customConstitutionCost: newCost };
      });

      console.log(`[HOSPITAL] ${email} changed Constitution cost of ${docId} to $${newCost}`);
    } catch (err) {
      socket.emit('error', { message: err.message || 'Update failed.' });
    }
  }

  async setSelectedEpinephrineQuality(socket, data) {
    const email = socket.data.email;
    const { hospitalDocId, quality } = data ?? {};

    if (!email || !hospitalDocId) return;

    const hospital = hospitalRepository.get(hospitalDocId);
    if (!hospital) return;

    if (!hospital.isOwnedBy(email)) {
      socket.emit('error', { message: 'You do not own this hospital.' });
      return;
    }

    try {
      await hospitalRepository.updateWithTransaction(hospitalDocId, async (transaction, currentData) => {
        if (currentData.ownerEmail !== email) {
          throw new Error('You do not own this hospital.');
        }
        return { selectedEpinephrineQuality: quality || null };
      });

      console.log(
        `[HOSPITAL] ${email} set selected Epinephrine quality to ${quality} on ${hospitalDocId}`
      );
    } catch (err) {
      socket.emit('error', { message: err.message || 'Update failed.' });
    }
  }
}

const ownershipService = new OwnershipService();

module.exports = {
  OwnershipService,
  ownershipService
};