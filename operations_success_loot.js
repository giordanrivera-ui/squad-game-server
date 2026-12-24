const { weaponTemplates } = require('./weapons.js');
const { consumablePrice } = require('./consumable_prices');
const { RANK, getRankIndex, checkRankTable, rowForRank } = require('./utils');

// ==================== WEAPON STEAL CHANCE PER RANK ====================
// Chance (0-1) that a successful op also steals a weapon, by rank. Rank XP
// boundaries live in RANK_THRESHOLDS (utils.js); this table only says what
// each rank gets. High overall power adds a little on top (see below).
const STEAL_CHANCE = checkRankTable({
  //                        weaponsStore barracks centralIssue armory
  'Beggar':               { weaponsStore: 0.22, barracks: 0.12, centralIssue: 0.05, armory: 0.04 },
  'Thug':                 { weaponsStore: 0.25, barracks: 0.15, centralIssue: 0.08, armory: 0.06 },
  'Recruit':              { weaponsStore: 0.30, barracks: 0.21, centralIssue: 0.11, armory: 0.09 },
  'Private':              { weaponsStore: 0.35, barracks: 0.26, centralIssue: 0.15, armory: 0.12 },
  'Private First Class':  { weaponsStore: 0.40, barracks: 0.32, centralIssue: 0.18, armory: 0.15 },
  'Corporal':             { weaponsStore: 0.45, barracks: 0.36, centralIssue: 0.20, armory: 0.18 },
  'Sergeant':             { weaponsStore: 0.50, barracks: 0.42, centralIssue: 0.23, armory: 0.21 },
  'Sergeant First Class': { weaponsStore: 0.55, barracks: 0.46, centralIssue: 0.26, armory: 0.23 },
  'Warrant Officer':      { weaponsStore: 0.60, barracks: 0.55, centralIssue: 0.30, armory: 0.26 },
  'First Lieutenant':     { weaponsStore: 0.65, barracks: 0.60, centralIssue: 0.34, armory: 0.30 },
  'Captain':              { weaponsStore: 0.65, barracks: 0.62, centralIssue: 0.38, armory: 0.34 },
  'Major':                { weaponsStore: 0.65, barracks: 0.65, centralIssue: 0.42, armory: 0.38 },
  'Lieutenant Colonel':   { weaponsStore: 0.70, barracks: 0.68, centralIssue: 0.46, armory: 0.42 },
  'Colonel':              { weaponsStore: 0.72, barracks: 0.74, centralIssue: 0.49, armory: 0.45 },
  'General':              { weaponsStore: 0.78, barracks: 0.78, centralIssue: 0.53, armory: 0.48 },
  'General of the Army':  { weaponsStore: 0.82, barracks: 0.82, centralIssue: 0.57, armory: 0.52 },
  'Supreme Commander':    { weaponsStore: 0.89, barracks: 0.86, centralIssue: 0.61, armory: 0.56 },
}, 'STEAL_CHANCE');

// Extra steal chance (0-1) for overall power. Every step reached is added, so
// 610 power gives 4% in total.
const POWER_STEAL_BONUS = [
  { power: 395, bonus: 0.02 },
  { power: 610, bonus: 0.02 },
];

function getPowerStealBonus(overallPower) {
  return POWER_STEAL_BONUS.reduce(
    (total, step) => total + ((overallPower || 0) >= step.power ? step.bonus : 0), 0);
}

// Rolls whether a weapon is stolen. byMarksmanship: true if the same roll would
// have failed with only the weapon's own power.
function rollWeaponSteal(p, rankChance) {
  const chanceAt = (power) => Math.min(1, rankChance + getPowerStealBonus(power));
  const roll = Math.random();
  const stolen = roll < chanceAt(p.overallPower);
  return { stolen, byMarksmanship: stolen && roll >= chanceAt(p.weapon?.power) };
}

// ==================== EPINEPHRINE STEAL CHANCE ====================
// Chance (0-100) to steal epinephrine from a laboratory. 0 in all other locations.
const EPINEPHRINE_HIGH_POWER = 335;

function getEpinephrineChance(location, overallPower) {
  const highPower = (overallPower || 0) >= EPINEPHRINE_HIGH_POWER;
  if (location === "Lónghǎi") return highPower ? 60 : 50; // 50 in actual
  if (location === "Thornbury" || location === "Valleora" || location === "Sakuragawa") return highPower ? 48 : 35;
  return 0;
}

// ==================== EPINEPHRINE QUALITY  ====================
function getEpinephrineQuality(skill, intelligence) {
    const s = skill || 0;
  const i = intelligence || 0;

  let chances;

  if (s >= 9 && i >= 9) {
    chances = [0, 8, 21, 38, 33];        // Quality 1 to 5
  } else if (s >= 6 && i >= 6) {
    chances = [6, 14, 25, 30, 25];
  } else if (s >= 3 && i >= 3) {
    chances = [10, 19, 28, 25, 18];
  } else {
    chances = [16, 24, 26, 22, 12];      // Default
  }

  // Convert percentages to cumulative weights
  const cumulative = [];
  let sum = 0;
  for (let c of chances) {
    sum += c;
    cumulative.push(sum);
  }

  const roll = Math.random() * 100;

  if (roll < cumulative[0]) return 1;
  if (roll < cumulative[1]) return 2;
  if (roll < cumulative[2]) return 3;
  if (roll < cumulative[3]) return 4;
  return 5;
}

// ==================== MAIN LOOT HANDLER ====================
function applySuccessLoot(p, operation, exp, currentMessage) {
    // Rank position, for the gun-type bands below (e.g. Corporal and above).
    const rank = getRankIndex(exp);
    let message = currentMessage;
    let stolenWeapon = null;
    let epinephrine = null;
    // 'weapon' or 'epinephrine' if it was only stolen thanks to the power from marksmanship
    let thanksToMarksmanship = null;
    let bpc157 = null;

    if (operation === "Loot weapons store") {
        const steal = rollWeaponSteal(p, rowForRank(exp, STEAL_CHANCE).weaponsStore);
        if (steal.byMarksmanship) thanksToMarksmanship = 'weapon';

        if (steal.stolen) {
            let knifeThreshold = 30, batThreshold = 55, macheteThreshold = 75, maulThreshold = 95;

            if (rank >= RANK['Corporal']) { knifeThreshold = 20; batThreshold = 45; macheteThreshold = 70; maulThreshold = 93; }
            if (rank >= RANK['First Lieutenant']) { knifeThreshold = 14; batThreshold = 32; macheteThreshold = 57; maulThreshold = 84; }
            if (rank >= RANK['Colonel']) { knifeThreshold = 8; batThreshold = 26; macheteThreshold = 50; maulThreshold = 78; }

            const rand = Math.random() * 100;
            if (rand < knifeThreshold) stolenWeapon = weaponTemplates.find(w => w.name === 'Small Knife');
            else if (rand < batThreshold) stolenWeapon = weaponTemplates.find(w => w.name === 'Baseball Bat');
            else if (rand < macheteThreshold) stolenWeapon = weaponTemplates.find(w => w.name === 'Machete');
            else if (rand < maulThreshold) stolenWeapon = weaponTemplates.find(w => w.name === 'Splitting Maul');
            else stolenWeapon = weaponTemplates.find(w => w.name === 'Ruger Mark IV');

            if (stolenWeapon) {
                stolenWeapon = {
                    ...stolenWeapon,
                    value: stolenWeapon.cost || 0
                };
                message += ` You also stole a ${stolenWeapon.name}!`;
            }
        }
    }

    if (operation === "Attack military barracks") {
        const steal = rollWeaponSteal(p, rowForRank(exp, STEAL_CHANCE).barracks);
        if (steal.byMarksmanship) thanksToMarksmanship = 'weapon';

        if (steal.stolen) {
            const isEichenwald = p.location === "Eichenwald";
            let glockThreshold, remingtonThreshold, waltherThreshold, mossbergThreshold, mp5Threshold, ump5Threshold;

            if (isEichenwald) {
              if (rank < RANK['Corporal']) { 
                glockThreshold = 35; // 35%
                remingtonThreshold = 56; // 21%
                waltherThreshold = 72; // 16%
                mossbergThreshold = 90; // 18%
                mp5Threshold = 96; // 6%
                ump5Threshold = 100; } // 4%
              else if (rank < RANK['First Lieutenant']) { 
                glockThreshold = 23; // 23%
                remingtonThreshold = 43; // 20%
                waltherThreshold = 63; // 20%
                mossbergThreshold = 83; // 20%
                mp5Threshold = 94; // 11%
                ump5Threshold = 100; } // 6%
              else { 
                glockThreshold = 12; // 12%
                remingtonThreshold = 23; // 11%
                waltherThreshold = 46; // 23%
                mossbergThreshold = 68; // 22%
                mp5Threshold = 88; // 20%
                ump5Threshold = 100; } // 12%
            } else {
                glockThreshold = 42; 
                remingtonThreshold = 72; 
                mossbergThreshold = 91; 
                mp5Threshold = 97;
              if (rank >= RANK['Corporal']) { 
                glockThreshold = 33; 
                remingtonThreshold = 63; 
                mossbergThreshold = 85; 
                mp5Threshold = 95; }
              if (rank >= RANK['First Lieutenant']) { 
                glockThreshold = 24; 
                remingtonThreshold = 48; 
                mossbergThreshold = 70; 
                mp5Threshold = 88; }
            }

            const rand = Math.random() * 100;
            if (rand < glockThreshold) stolenWeapon = weaponTemplates.find(w => w.name === 'Glock 45 Gen 5');
            else if (rand < remingtonThreshold) stolenWeapon = weaponTemplates.find(w => w.name === 'Remington R1 Enhanced');
            else if (rand < waltherThreshold && isEichenwald) stolenWeapon = weaponTemplates.find(w => w.name === 'Walther PDP Pro');
            else if (rand < mossbergThreshold) stolenWeapon = weaponTemplates.find(w => w.name === 'Mossberg 590 Shotgun');
            else if (rand < mp5Threshold) stolenWeapon = weaponTemplates.find(w => w.name === 'MP5 SMG');
            else stolenWeapon = weaponTemplates.find(w => w.name === 'H&K UMP5');

            if (stolenWeapon) {
                stolenWeapon = {
                    ...stolenWeapon,
                    value: stolenWeapon.cost || 0
                };
                message += ` You also stole a ${stolenWeapon.name}!`;
            }
        }
    }

  // ==================== EPINEPHRINE (location-restricted + overallPower bonus) ====================
  if (operation === "Storm a laboratory") {
    const roll = Math.random() * 100;

    if (roll < getEpinephrineChance(p.location, p.overallPower)) {
      // The same roll would have failed with only the weapon's own power
      if (roll >= getEpinephrineChance(p.location, p.weapon?.power)) thanksToMarksmanship = 'epinephrine';

      const quality = getEpinephrineQuality(p.skill, p.intelligence || 0);

      epinephrine = {
        name: "Epinephrine solution",
        type: "consumable",
        quality,
        value: consumablePrice("Epinephrine solution", quality)
      };
    }
  }

  // ==================== BPC-157 (location-restricted) ====================
  if (operation === "Storm a laboratory") {
    const location = p.location;
    let bpcChance = 0;

    if (location === "Lónghǎi") {
      bpcChance = 16; // 18 in actual
    } else if (location === "Thornbury") {
      bpcChance = 28;
    } else if (location === "Riverstone") {
      bpcChance = 15;
    } else if (location === "Valleora") {
      bpcChance = 15;
    } else if (location === "Sakuragawa") {
      bpcChance = 20;
    }

    if (bpcChance > 0 && Math.random() * 100 < bpcChance) {
      const quality = getEpinephrineQuality(p.skill, p.intelligence || 0);

      bpc157 = {
        name: "BPC-157",
        type: "consumable",
        quality,
        value: consumablePrice("BPC-157", quality)
      };
    }
  }

  if (operation === "Attack central issue facility") {
    const steal = rollWeaponSteal(p, rowForRank(exp, STEAL_CHANCE).centralIssue);
    if (steal.byMarksmanship) thanksToMarksmanship = 'weapon';

        if (steal.stolen) {
        const isVostokgrad = p.location === "Vostokgrad";
        // Thresholds are cumulative; the SCAR-16 takes whatever is left up to 100.
        // The M16A4 is no longer stolen here (it still drops from "Strike an armory").
        let ump5Threshold, ak74Threshold, brenThreshold, carbineThreshold;

        if (isVostokgrad) {
          if (rank < RANK['Corporal']) {
            ump5Threshold = 38;    // UMP5 38%
            ak74Threshold = 64;    // AK-74 26%
            brenThreshold = 78;    // Bren 2 14%
            carbineThreshold = 94; // M4 16%, SCAR 6%
          }
          else if (rank < RANK['First Lieutenant']) {
            ump5Threshold = 28;    // UMP5 28%
            ak74Threshold = 52;    // AK-74 24%
            brenThreshold = 70;    // Bren 2 18%
            carbineThreshold = 90; // M4 20%, SCAR 10%
          }
          else {
            ump5Threshold = 21;    // UMP5 21%
            ak74Threshold = 41;    // AK-74 20%
            brenThreshold = 63;    // Bren 2 22%
            carbineThreshold = 86; // M4 23%, SCAR 14%
          }
        } else {
          // UMP5 48%, AK-74 33%, M4 14%, SCAR 5%
          ump5Threshold = 48; 
          ak74Threshold = 81; 
          carbineThreshold = 95;
          // UMP5 38%, AK-74 38%, M4 16%, SCAR 8%
          if (rank >= RANK['Corporal']) { 
          ump5Threshold = 38; 
          ak74Threshold = 76; 
          carbineThreshold = 92; }
          // UMP5 30%, AK-74 34%, M4 23%, SCAR 13%
          if (rank >= RANK['First Lieutenant']) { 
          ump5Threshold = 30; 
          ak74Threshold = 64; 
          carbineThreshold = 87; }
        }

        const rand = Math.random() * 100;
        if (rand < ump5Threshold) stolenWeapon = weaponTemplates.find(w => w.name === 'H&K UMP5');
        else if (rand < ak74Threshold) stolenWeapon = weaponTemplates.find(w => w.name === 'SLR104 AK-74');
        else if (rand < brenThreshold && isVostokgrad) stolenWeapon = weaponTemplates.find(w => w.name === 'CZ Bren 2');
        else if (rand < carbineThreshold) stolenWeapon = weaponTemplates.find(w => w.name === 'M4 Carbine');
        else stolenWeapon = weaponTemplates.find(w => w.name === 'SCAR-16 Mk II');

        if (stolenWeapon) {
          stolenWeapon = {
              ...stolenWeapon,
              value: stolenWeapon.cost || 0
          };
          message += ` You also stole a ${stolenWeapon.name}!`;
        }
      }
  }

  if (operation === "Strike an armory") {
    const steal = rollWeaponSteal(p, rowForRank(exp, STEAL_CHANCE).armory);
    if (steal.byMarksmanship) thanksToMarksmanship = 'weapon';

        if (steal.stolen) {
        // Thresholds are cumulative. The XM7 can only be stolen in Riverstone;
        // everywhere else the M16A4 takes whatever is left up to 100.
        const isRiverstone = p.location === "Riverstone";
        let m4Threshold, scarThreshold, m16Threshold;

        if (isRiverstone) {
          if (rank < RANK['Corporal']) {
            m4Threshold = 45;   // M4 45%
            scarThreshold = 75; // SCAR 30%
            m16Threshold = 91;  // M16 16%, XM7 9%
          }
          else if (rank < RANK['First Lieutenant']) { 
            m4Threshold = 38; 
            scarThreshold = 68; 
            m16Threshold = 89; } // M4 38%, SCAR 30%, M16 21%, XM7 11%
          else { 
            m4Threshold = 34; 
            scarThreshold = 65; 
            m16Threshold = 86; }                   // M4 34%, SCAR 31%, M16 21%, XM7 14%
        } else {
          if (rank < RANK['Corporal']) {
            m4Threshold = 51;    // M4 51%
            scarThreshold = 84;  // SCAR 33%, M16 16%
          }
          else if (rank < RANK['First Lieutenant']) { 
            m4Threshold = 46; 
            scarThreshold = 78; } // M4 46%, SCAR 32%, M16 22%
          else { 
            m4Threshold = 42; 
            scarThreshold = 80; }                   // M4 42%, SCAR 38%, M16 20%
            m16Threshold = 100;
        }

        const rand = Math.random() * 100;
        if (rand < m4Threshold) stolenWeapon = weaponTemplates.find(w => w.name === 'M4 Carbine');
        else if (rand < scarThreshold) stolenWeapon = weaponTemplates.find(w => w.name === 'SCAR-16 Mk II');
        else if (rand < m16Threshold) stolenWeapon = weaponTemplates.find(w => w.name === 'M16A4');
        else stolenWeapon = weaponTemplates.find(w => w.name === 'XM7');

        if (stolenWeapon) {
          stolenWeapon = {
              ...stolenWeapon,
              value: stolenWeapon.cost || 0
          };
          message += ` You also stole a ${stolenWeapon.name}!`;
        }
      }
  }

  return {
    message,
    stolenWeapon,
    epinephrine,
    thanksToMarksmanship,
    bpc157
  };
}

module.exports = {
  applySuccessLoot,
  getEpinephrineQuality
};