import 'package:socket_io_client/socket_io_client.dart' as IO;
import 'package:flutter/material.dart';
import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'constants.dart';
import 'player_lookup.dart';
import 'dart:async';

/// How far the login at app start is. See [SocketService.loginStatus].
enum LoginStatus { waiting, ready, refused, unreachable, needsTerms }

class SocketService {
  static final SocketService _instance = SocketService._internal();
  factory SocketService() => _instance;
  SocketService._internal();
  Timer? _healingClaimWatcher;

  IO.Socket? socket;
  final ValueNotifier<bool> isConnected = ValueNotifier(false);
  // Becomes ready when the server has sent the player's data (or says the player
  // is dead). The loading screen shows until then. A connection lost later in
  // the game does not change it.
  final ValueNotifier<LoginStatus> loginStatus = ValueNotifier(LoginStatus.waiting);
  // Goes up with every retry, so the loading screen restarts its timers.
  final ValueNotifier<int> loginAttempt = ValueNotifier(0);

  void _loginFailed(LoginStatus reason) {
    if (loginStatus.value == LoginStatus.waiting) loginStatus.value = reason;
  }

  // True while the game itself is open (after loading). The reconnect cover
  // only appears then.
  final ValueNotifier<bool> inGame = ValueNotifier(false);

  /// Connects and logs in again after a lost or failed connection. It keeps the same
  /// socket, so everything already listening to it keeps working.
  void retryLogin() {
    loginStatus.value = LoginStatus.waiting;
    loginAttempt.value++;
    socket?.disconnect();
    socket?.connect();
  }

  // The terms of use the player has to agree to: {version, summary, changed}.
  // Used while loginStatus is needsTerms.
  Map<String, dynamic> termsToAccept = {};
  int? _acceptedTerms; // the version agreed to, sent with the login

  /// The player tapped "I agree". The server saves it when they log in again.
  void acceptTerms() {
    _acceptedTerms = (termsToAccept['version'] as num?)?.toInt();
    retryLogin();
  }

  // True once the server has accepted the developer password on this
  // connection. Reset on every new connection, as the server forgets it too.
  final ValueNotifier<bool> devUnlocked = ValueNotifier(false);
  // True when the server says this living player has no character name (for
  // example after a respawn, or when the requested name was already taken).
  // The game screen then sends the player to choose a new name.
  final ValueNotifier<bool> needsNewName = ValueNotifier(false);

  final ValueNotifier<Map<String, dynamic>> statsNotifier = ValueNotifier({});

  // The permanent mailbox
  final ValueNotifier<List<Map<String, dynamic>>> inboxNotifier = ValueNotifier([]);
  // Names of the players this player blocked. The server keeps the list.
  final ValueNotifier<List<String>> blockedPlayers = ValueNotifier([]);
  void setBlockedPlayers(dynamic names) {
    if (names is List) blockedPlayers.value = List<String>.from(names);
  }

  // Track unread messages
  final ValueNotifier<bool> hasUnreadMessages = ValueNotifier(false);
  // Global live prison list (used by PrisonScreen)
  final ValueNotifier<List<Map<String, dynamic>>> imprisonedPlayersNotifier = ValueNotifier([]);

  // Rescue celebration trigger (for the nice animation)
  final ValueNotifier<Map<String, String>?> rescueNotifier = ValueNotifier(null);
  final ValueNotifier<Map<String, String>?> rankUpNotifier = ValueNotifier(null);
  final ValueNotifier<Map<String, dynamic>?> crimeAlertNotifier = ValueNotifier(null);

  // Someone won big at blackjack (bottom-right overlay)
  final ValueNotifier<Map<String, dynamic>?> bigWinNotifier = ValueNotifier(null);

  // Peter the Beggar sighting notifier (bottom-right overlay)
  final ValueNotifier<Map<String, dynamic>?> peterSightingNotifier = ValueNotifier(null);

  // Notifier for income claimed (for optional snackbar/UI feedback)
  final ValueNotifier<int?> incomeClaimedNotifier = ValueNotifier(null);
  
  final ValueNotifier<bool> deathNotifier = ValueNotifier(false);

  final ValueNotifier<Map<String, dynamic>?> hitClaimedNotifier = ValueNotifier(null);

  final ValueNotifier<Map<String, dynamic>?> hitExpiredNotifier = ValueNotifier(null);

  final ValueNotifier<Map<String, dynamic>?> specialOpPartyNotifier = ValueNotifier(null);

  // Result of an executed special op, sent to every crew member.
  final ValueNotifier<Map<String, dynamic>?> specialOpResultNotifier = ValueNotifier(null);

  // Outcome of accepting a special op invite: {success, message}. Shown as a snackbar.
  final ValueNotifier<Map<String, dynamic>?> specialOpJoinNoticeNotifier = ValueNotifier(null);
  // The Squad Leader died and this player, the assistant, has to take over
  final ValueNotifier<Map<String, dynamic>?> squadCommandNotifier = ValueNotifier(null);
  final ValueNotifier<Map<String, dynamic>?> squadCommandResultNotifier = ValueNotifier(null);

  final ValueNotifier<List<Map<String, dynamic>>> coursesNotifier = ValueNotifier([]);

  final ValueNotifier<String?> courseResultNotifier = ValueNotifier(null);

  final ValueNotifier<List<Map<String, dynamic>>> _bondMarketNotifier = ValueNotifier([]);
  List<Map<String, dynamic>> get bondMarket => _bondMarketNotifier.value;

  // Public getter so other files can listen to it
  ValueNotifier<List<Map<String, dynamic>>> get bondMarketNotifier => _bondMarketNotifier;

  final ValueNotifier<int?> bondMarketCooldownEndNotifier = ValueNotifier(null);

  final ValueNotifier<List<Map<String, dynamic>>> vehicleListNotifier = ValueNotifier([]);
  final ValueNotifier<List<Map<String, dynamic>>> weaponListNotifier = ValueNotifier([]);
  final ValueNotifier<List<Map<String, dynamic>>> armorListNotifier = ValueNotifier([]);

  final ValueNotifier<Map<String, dynamic>> hospitalOwnershipNotifier = ValueNotifier({});

  /// Whether this player owns the hospital. Living players' names are unique.
  bool ownsHospital(Map hospital) {
    final owner = hospital['ownerDisplayName'];
    return owner != null && owner == statsNotifier.value['displayName'];
  }

  String? _currentEmail;
  /// Name this socket should register with. Reconnects must reuse this,
  /// not Firebase Auth's display name, which can still be a dead character.
  String _registerName = 'Anonymous';

  String _nameToRegister() {
    final picked = _registerName.trim();
    return picked.isEmpty ? 'Anonymous' : picked;
  }

  Future<void> _emitRegister() async {
    final user = FirebaseAuth.instance.currentUser;
    if (user == null) {
      print('❌ No authenticated user');
      _loginFailed(LoginStatus.refused);
      socket?.disconnect();
      return;
    }

    final String? idToken;
    try {
      idToken = await user.getIdToken(true);
    } catch (e) {
      print('❌ Failed to get ID token: $e');
      final bool offline = e is FirebaseAuthException && e.code == 'network-request-failed';
      _loginFailed(offline ? LoginStatus.unreachable : LoginStatus.refused);
      return;
    }
    if (idToken == null) {
      print('❌ Failed to get ID token');
      _loginFailed(LoginStatus.refused);
      socket?.disconnect();
      return;
    }

    socket?.emit(SocketEvents.register, {
      'idToken': idToken,
      'displayName': _nameToRegister(),
      'acceptedTerms': _acceptedTerms,
    });
  }

  List<String> normalLocations = [];
  Map<String, int> travelCosts = {};
  Map<String, int> hospitalCounts = {};
  List<Map<String, dynamic>> properties = [];

  // Server-provided upgrade tables (no longer hardcoded on client)
  Map<String, Map<String, int>> upgradeCosts = {};
  Map<String, Map<String, int>> upgradeBoosts = {};

  /// Rank table from the server (`init`), lowest rank first. Each entry has
  /// 'title', 'minExp' and 'maxExp' (null for the top rank, which has no
  /// limit). The server's RANK_THRESHOLDS is the only copy of the boundaries.
  List<Map<String, dynamic>> ranks = [];

  /// Position of the rank for this much experience, or -1 before `init`.
  int rankIndexFor(int exp) {
    for (int i = 0; i < ranks.length; i++) {
      final maxExp = ranks[i]['maxExp'];
      if (maxExp == null || exp <= (maxExp as num)) return i;
    }
    return ranks.isEmpty ? -1 : ranks.length - 1;
  }

  /// Rank title for this much experience. Before the rank table arrives,
  /// returns [fallback] (e.g. the 'rank' the server put in the stats).
  String rankTitleFor(int exp, {String fallback = ''}) {
    final i = rankIndexFor(exp);
    return i < 0 ? fallback : ranks[i]['title'].toString();
  }

  /// Cash, exp and damage of each regular op, from the server (`init`). The
  /// server's OP_CASH and OP_DAMAGE are the only copy of the numbers.
  Map<String, dynamic> opCash = {};

  /// What this player gets from a successful [operation] right now: cash from
  /// min to max, and exp (null if the server didn't send it). Depends on rank
  /// and courses. Null before `init`.
  ({int min, int max, int? exp})? opRewardFor(String operation) {
    final entry = opCash[operation];
    if (entry is! Map || entry['rows'] is! List) return null;

    final stats = statsNotifier.value;
    final exp = (stats['experience'] as num?) ?? 0;
    final courses = stats['completedCourses'];
    bool completed(dynamic courseId) =>
        courses is List &&
        courses.any((c) =>
            c is Map &&
            c['id'] == courseId &&
            ((c['completionTime'] as num?) ?? 0) <= currentServerTime);

    // The last row the player qualifies for counts
    ({int min, int max, int? exp})? reward;
    for (final row in (entry['rows'] as List).whereType<Map>()) {
      if (row['course'] != null && !completed(row['course'])) continue;
      if (exp < ((row['minExp'] as num?) ?? 0)) continue;
      reward = (
        min: (row['min'] as num).toInt(),
        max: (row['max'] as num).toInt(),
        exp: (row['exp'] as num?)?.toInt(),
      );
    }

    final bonus = entry['bonus'];
    if (reward != null && bonus is Map && completed(bonus['course'])) {
      final amount = (bonus['amount'] as num).toInt();
      final baseExp = reward.exp;
      reward = (
        min: reward.min + amount,
        max: reward.max + amount,
        exp: baseExp == null ? null : baseExp + ((bonus['exp'] as num?)?.toInt() ?? 0),
      );
    }
    return reward;
  }

  /// Health this player can lose in a successful [operation] with the gear they
  /// have on now. Null if the server didn't send it.
  ({int min, int max})? opDamageFor(String operation) {
    final entry = opCash[operation];
    final damage = entry is Map ? entry['damage'] : null;
    if (damage is! Map) return null;

    int defense = 0;
    for (final slot in const ['headwear', 'armor', 'footwear']) {
      final gear = statsNotifier.value[slot];
      if (gear is Map) defense += ((gear['defense'] as num?) ?? 0).toInt();
    }
    int afterDefense(dynamic raw) {
      final left = (raw as num).toInt() - defense;
      return left > 0 ? left : 0;
    }

    return (min: afterDefense(damage['min']), max: afterDefense(damage['max']));
  }

  /// Numbers for the chance of getting caught, from the server (`init`).
  /// operations_prison_chance.js is the only copy of the numbers.
  Map<String, dynamic> prisonChance = {};

  /// Seconds that Enhanced Stamina takes off regular op cooldowns. Depends on the
  /// epinephrine the hospital used (hospital_constants.js); 3 is the default.
  int get enhancedStaminaSeconds => (statsNotifier.value['enhancedStaminaSeconds'] as num?)?.toInt() ?? 3;

  /// Chances and effects of using epinephrine from the inventory, from the
  /// server (`init`). use_epinephrine.js is the only copy of the numbers.
  Map<String, dynamic> epinephrineUse = {};

  /// The same for BPC-157 (use_bpc157.js).
  Map<String, dynamic> bpc157Use = {};

  /// Chance, cost and cooldown of repairing armor, from the server (`init`).
  /// armor_health.js is the only copy of the numbers.
  Map<String, dynamic> armorRepair = {};

  /// Chance (0-1) that either of them works for players with `reliableItemUse`,
  /// whatever the quality. From the server (`init`).
  double? reliableUseChance;

  /// Full sale price of consumables by name and quality (consumable_prices.js).
  Map<String, dynamic> consumablePrices = {};

  /// Chance (0-1) that this player is caught in an op of this [level] ('low',
  /// 'mid' or 'high') right now, or null if the server didn't send the numbers.
  /// Same rules as getPrisonChance on the server.
  double? prisonChanceFor(String level) {
    final rows = prisonChance['rows'];
    if (rows is! List) return null;

    final stats = statsNotifier.value;
    num stat(String key) => (stats[key] as num?) ?? 0;

    // The last row the player has enough experience for is their rank
    Map? row;
    for (final r in rows.whereType<Map>()) {
      if (stat('experience') >= (r['minExp'] as num)) row = r;
    }
    if (row == null) return null;

    final power = stat('overallPower');
    final bool armed = power >= (prisonChance['armedMinPower'] as num);
    final int column = level == 'high' ? 2 : (level == 'mid' ? 1 : 0);
    double chance = ((row[armed ? 'armed' : 'unarmed'] as List)[column] as num).toDouble();

    void reduceIf(bool applies, Map rule) {
      if (!applies) return;
      chance -= rule['reduction'] as num;
      if (chance < 0) chance = 0;
    }

    final highPower = prisonChance['highPower'] as Map;
    final stealth = prisonChance['stealth'] as Map;
    final boots = prisonChance['footwear'] as Map;
    final footwear = stats['footwear'];
    reduceIf(power > (highPower['above'] as num), highPower);
    reduceIf(stat('stealth') >= (stealth['from'] as num), stealth);
    reduceIf(footwear is Map && footwear['name'] == boots['name'], boots);
    return (chance * 10000).round() / 10000;
  }

  /// Rent interval in milliseconds. The server sends the real value in `init`.
  /// 2 minutes is only the fallback before that message arrives.
  int claimIntervalMs = 2 * 60 * 1000;

  /// When the property tax reminder can arrive, from the server (`init`):
  /// { default, choices: [{ id, label, offsetMs }] }, offsetMs counted from the bill.
  /// propertyTaxReminder.js is the only copy of the list.
  Map<String, dynamic> taxReminders = {};

  int serverTimeOffset = 0;
  int get currentServerTime => DateTime.now().millisecondsSinceEpoch + serverTimeOffset;

  void connect(String email, String displayName) {
    if (email != _currentEmail) _acceptedTerms = null;
    _currentEmail = email;
    _registerName = displayName.trim().isEmpty ? 'Anonymous' : displayName.trim();

    if (socket != null && socket!.connected) {
      _emitRegister();
      return;
    }

    socket?.disconnect();

    socket = IO.io(
      GameConstants.serverUrl,
      IO.OptionBuilder()
        .setTransports(['websocket'])
        .setReconnectionAttempts(5)
        .setReconnectionDelay(1000)
        .setReconnectionDelayMax(5000)
        .setTimeout(20000)
        .build(),
    );

    socket?.onConnect((_) async {
      isConnected.value = true;
      devUnlocked.value = false;
      print('✅ Connected to server!');
      await _emitRegister();
    });

    // The server did not accept the login
    socket?.on('auth-error', (data) {
      print('❌ Login refused: ${data is Map ? data['message'] : data}');
      _loginFailed(LoginStatus.refused);
    });

    // The player has to agree to the terms of use before the server lets them in
    socket?.on('terms-required', (data) {
      if (data is! Map) return;
      termsToAccept = Map<String, dynamic>.from(data);
      loginStatus.value = LoginStatus.needsTerms;
    });

    // All reconnection attempts failed
    socket?.onReconnectFailed((_) => _loginFailed(LoginStatus.unreachable));

    // ==================== TIME SYNC ====================
    socket?.on('time', (data) {
      if (data is Map<String, dynamic>) {
        if (data['serverTime'] is num) {
          final serverTime = (data['serverTime'] as num).toInt();
          final localNow = DateTime.now().millisecondsSinceEpoch;
          serverTimeOffset = serverTime - localNow;
        }
      }
    });
    // ==================== TRAVEL AD GATE ====================
    socket?.on('travel-ad-required', (data) {
      // AirportScreen listens for this to show the ad
      // (or you can expose a ValueNotifier if preferred)
    });

    socket?.on('travel-result', (data) {
      // AirportScreen or a global handler can show the result
    });


socket?.on(SocketEvents.init, (data) {
  if (data is Map) {
    normalLocations = List<String>.from(data['locations'] ?? []);
    travelCosts = Map<String, int>.from(data['travelCosts'] ?? {});
    hospitalCounts = Map<String, int>.from(data['hospitalCounts'] ?? {});
    hospitalOwnershipNotifier.value = Map<String, dynamic>.from(data['hospitalOwnership'] ?? {});
    properties = List<Map<String, dynamic>>.from(data['properties'] ?? []);
    if (data['ranks'] is List) {
      ranks = (data['ranks'] as List)
          .whereType<Map>()
          .map((r) => {
                'title': r['title']?.toString() ?? '',
                'minExp': (r['minExp'] as num?)?.toInt() ?? 0,
                'maxExp': (r['maxExp'] as num?)?.toInt(),
              })
          .toList();
    }
    if (data['opCash'] is Map) {
      opCash = Map<String, dynamic>.from(data['opCash'] as Map);
    }
    if (data['prisonChance'] is Map) {
      prisonChance = Map<String, dynamic>.from(data['prisonChance'] as Map);
    }
    if (data['epinephrineUse'] is Map) {
      epinephrineUse = Map<String, dynamic>.from(data['epinephrineUse'] as Map);
    }
    if (data['armorRepair'] is Map) {
      armorRepair = Map<String, dynamic>.from(data['armorRepair'] as Map);
    }
    if (data['consumablePrices'] is Map) {
      consumablePrices = Map<String, dynamic>.from(data['consumablePrices'] as Map);
    }
    reliableUseChance = (data['reliableUseChance'] as num?)?.toDouble();
    if (data['bpc157Use'] is Map) {
      bpc157Use = Map<String, dynamic>.from(data['bpc157Use'] as Map);
    }
    if (data['claimIntervalMs'] is num && (data['claimIntervalMs'] as num) > 0) {
      claimIntervalMs = (data['claimIntervalMs'] as num).toInt();
    }
    if (data['taxReminders'] is Map) {
      taxReminders = Map<String, dynamic>.from(data['taxReminders'] as Map);
    }

    // Server-provided upgrade tables
    if (data['upgradeCosts'] is Map) {
      upgradeCosts = Map<String, Map<String, int>>.from(
        (data['upgradeCosts'] as Map).map((k, v) => MapEntry(
          k.toString(),
          Map<String, int>.from((v as Map).map((ik, iv) => MapEntry(ik.toString(), (iv as num).toInt()))),
        )),
      );
    }
    if (data['upgradeBoosts'] is Map) {
      upgradeBoosts = Map<String, Map<String, int>>.from(
        (data['upgradeBoosts'] as Map).map((k, v) => MapEntry(
          k.toString(),
          Map<String, int>.from((v as Map).map((ik, iv) => MapEntry(ik.toString(), (iv as num).toInt()))),
        )),
      );
    }

    final playerData = data['player'] as Map<String, dynamic>? ?? {};
    statsNotifier.value = Map<String, dynamic>.from(playerData);
    final serverName = playerData['displayName'];
    final bool hasServerName = serverName is String && serverName.trim().isNotEmpty;
    if (hasServerName) {
      _registerName = serverName.trim();
    }
    needsNewName.value = playerData.isNotEmpty && playerData['dead'] != true && !hasServerName;

    // Server-authoritative next payouts
    if (playerData['nextPropertyPayouts'] is Map) {
      statsNotifier.value['nextPropertyPayouts'] = Map<String, int>.from(
        (playerData['nextPropertyPayouts'] as Map).map(
          (k, v) => MapEntry(k.toString(), (v as num?)?.toInt() ?? 0),
        ),
      );
    }

    deathNotifier.value = (playerData['dead'] == true);
    squadCommandNotifier.value = null; // the server sends it again after init if needed
    final bool isDeadNow = (playerData['dead'] == true) || (playerData['health'] ?? 100) <= 0;
    if (isDeadNow) {
      deathNotifier.value = true;
      statsNotifier.value['currentPeriodPropertyIncome'] = null;
    }
    statsNotifier.value['bullets'] = statsNotifier.value['bullets'] ?? 0;
    statsNotifier.value['lastMidLevelOp'] = statsNotifier.value['lastMidLevelOp'] ?? 0;
    statsNotifier.value['overallPower'] = statsNotifier.value['overallPower'] ?? 0;
    statsNotifier.value['weapon'] = statsNotifier.value['weapon'] ?? null;

    loadMessages();
    loadTransactions();
    if ((statsNotifier.value['health'] ?? 100) <= 0) deathNotifier.value = true;

    // Without a name the player goes to the name screen, not the dashboard
    if (hasServerName || isDeadNow) loginStatus.value = LoginStatus.ready;

    print('Got locations from server: $normalLocations');

    Future.delayed(const Duration(milliseconds: 800), () {
      requestTaxiState();
    });
  }
});

// ==================== UPDATE-STATS (protected) ====================
socket?.on(SocketEvents.updateStats, (data) {
  if (data is Map<String, dynamic>) {
    final cleaned = <String, dynamic>{...data};

    const numericFields = [
      'balance', 'health', 'bullets', 'experience', 'overallPower',
      'kills', 'intelligence', 'skill', 'marksmanship', 'stealth', 'defense',
      'lastLowLevelOp', 'lastMidLevelOp', 'lastHighLevelOp',
      'prisonEndTime', 'sellBanEndTime', 'bonePenaltyEndTimeLow',
      'bonePenaltyEndTimeMid', 'bonePenaltyEndTimeHigh'
    ];

    for (var field in numericFields) {
      if (cleaned.containsKey(field) && cleaned[field] is num) {
        cleaned[field] = (cleaned[field] as num).toInt();
      }
    }

    final previous = statsNotifier.value;
    final currentStats = {...previous, ...cleaned};

    // Preserve taxi fields
    if (cleaned['taxiFleet'] == null && previous['taxiFleet'] != null) {
      currentStats['taxiFleet'] = previous['taxiFleet'];
    }
    if (cleaned['hiredDrivers'] == null && previous['hiredDrivers'] != null) {
      currentStats['hiredDrivers'] = previous['hiredDrivers'];
    }
    if (cleaned['scoutedDrivers'] == null && previous['scoutedDrivers'] != null) {
      currentStats['scoutedDrivers'] = previous['scoutedDrivers'];
    }
    if (cleaned['nextJobEventTime'] == null && previous['nextJobEventTime'] != null) {
      currentStats['nextJobEventTime'] = previous['nextJobEventTime'];
    }
    if (cleaned['nextEventTime'] == null && previous['nextEventTime'] != null) {
      currentStats['nextEventTime'] = previous['nextEventTime'];
    }

    // Server-authoritative next property payouts
    if (cleaned.containsKey('nextPropertyPayouts') && cleaned['nextPropertyPayouts'] is Map) {
      currentStats['nextPropertyPayouts'] = Map<String, int>.from(
        (cleaned['nextPropertyPayouts'] as Map).map(
          (k, v) => MapEntry(k.toString(), (v as num?)?.toInt() ?? 0),
        ),
      );
    } else if (previous['nextPropertyPayouts'] != null) {
      currentStats['nextPropertyPayouts'] = previous['nextPropertyPayouts'];
    }

    final previousRank = previous['rank'] as String?;
    final newRank = currentStats['rank'] as String? ?? previousRank;

    // Only fire on a genuine change after we already had a rank
    if (previousRank != null && newRank != null && previousRank != newRank) {
      rankUpNotifier.value = {
        'oldRank': previousRank,
        'newRank': newRank,
      };
    }

    statsNotifier.value = currentStats;

    final updatedName = cleaned['displayName'];
    if (updatedName is String && updatedName.trim().isNotEmpty) {
      _registerName = updatedName.trim();
    } else if (cleaned['dead'] == true ||
        (cleaned.containsKey('displayName') && updatedName == null)) {
      // Death or respawn wiped the character name. Don't send it again.
      _registerName = 'Anonymous';
    }

    // Death handling
    final bool isDeadNow = (statsNotifier.value['dead'] == true) || (statsNotifier.value['health'] ?? 100) <= 0;
    if (isDeadNow) {
      deathNotifier.value = true;
      statsNotifier.value = {...statsNotifier.value, 'rank': 'Beggar', 'currentPeriodPropertyIncome': null, 'propertyIncomeTicks': null,};
    }

    statsNotifier.value['bullets'] = statsNotifier.value['bullets'] ?? 0;
    statsNotifier.value['lastMidLevelOp'] = statsNotifier.value['lastMidLevelOp'] ?? 0;
    statsNotifier.value['overallPower'] = statsNotifier.value['overallPower'] ?? 0;
    statsNotifier.value['weapon'] = statsNotifier.value['weapon'] ?? null;
    statsNotifier.value['kills'] = statsNotifier.value['kills'] ?? 0;

    if ((statsNotifier.value['health'] ?? 100) <= 0) {
      deathNotifier.value = true;
    }
  }
});

  socket?.on('property-payouts-updated', (data) {
    if (data is Map && data['nextPropertyPayouts'] is Map) {
      final current = Map<String, dynamic>.from(statsNotifier.value);
      current['nextPropertyPayouts'] = Map<String, int>.from(
        (data['nextPropertyPayouts'] as Map).map(
          (k, v) => MapEntry(k.toString(), (v as num?)?.toInt() ?? 0),
        ),
      );
      statsNotifier.value = current;
    }
  });

    // ==================== TAXI-UPDATE (new data model) ====================
    socket?.on('taxi-update', (data) {
      if (data is! Map) return;

      final current = Map<String, dynamic>.from(statsNotifier.value);

      // Backend sends "fleet", UI still expects "taxiFleet"
      if (data['fleet'] != null) {
        current['taxiFleet'] = List<dynamic>.from(data['fleet'] as List);
      }
      if (data['hiredDrivers'] != null) {
        current['hiredDrivers'] = List<dynamic>.from(data['hiredDrivers'] as List);
      }
      if (data['scoutedDrivers'] != null) {
        current['scoutedDrivers'] = List<dynamic>.from(data['scoutedDrivers'] as List);
      }

      // Support both the new name and the old name
      if (data.containsKey('nextEventTime')) {
        current['nextJobEventTime'] = data['nextEventTime'];
      } else if (data.containsKey('nextJobEventTime')) {
        current['nextJobEventTime'] = data['nextJobEventTime'];
      }

      // Prefer the new "balance" field, fall back to old "effectiveBalance"
      if (data['balance'] != null) {
        current['balance'] = (data['balance'] as num).toInt();
      } else if (data['effectiveBalance'] != null) {
        current['balance'] = (data['effectiveBalance'] as num).toInt();
      }

      statsNotifier.value = current;
    });

    socket?.on(SocketEvents.blockedPlayers, setBlockedPlayers);

    // Private message received
    socket?.on(SocketEvents.privateMessage, receivePrivateMessage);

    // Announcement from mods
    socket?.on(SocketEvents.announcement, (data) {
      if (data is Map && data['text'] is String && data['text'].isNotEmpty && data['id'] is String) {
        if (inboxNotifier.value.any((m) => m['id'] == data['id'])) return;

        final newItem = <String, dynamic>{
          'type': 'announcement',
          'text': data['text'],
          'id': data['id'],
          'timestamp': DateTime.now().toIso8601String(),
          'isRead': false,
        };

        inboxNotifier.value = [newItem, ...inboxNotifier.value];
        _updateUnreadStatus();
      }
    });

    // Bond market listener
    socket?.on('bond-market-update', (data) {
      if (data is Map) {
        if (data['bonds'] is List) {
          _bondMarketNotifier.value = List<Map<String, dynamic>>.from(data['bonds']);
        }
        if (data['cooldownEndTime'] is num) {
          bondMarketCooldownEndNotifier.value = (data['cooldownEndTime'] as num).toInt();
        }
      }
    });

    socket?.on('hospital-ownership-update', (data) {
      if (data is Map<String, dynamic>) {
        hospitalOwnershipNotifier.value = Map<String, dynamic>.from(data);
        print('✅ Hospital ownership updated live (${data.length} hospitals)');
      }
    });

    socket?.on('research-result', (data) {
      if (data is Map<String, dynamic>) {
        print('[RESEARCH RESULT] ${data['success']} - ${data['message']}');
      }
    });

    socket?.on('courses-list', (data) {
      if (data is List) {
        coursesNotifier.value = List<Map<String, dynamic>>.from(data);
      }
    });

    socket?.on('vehicles-list', (data) { if (data is List) { vehicleListNotifier.value = List<Map<String, dynamic>>.from(data); }});
    socket?.on('weapons-list', (data) { if (data is List) { weaponListNotifier.value = List<Map<String, dynamic>>.from(data); }});
    socket?.on('armor-list', (data) { if (data is List) { armorListNotifier.value = List<Map<String, dynamic>>.from(data); }});

    // Prison list updates
    socket?.on('prison-list-update', (payload) {
      if (payload is Map<String, dynamic>) {
        final list = payload['list'] as List<dynamic>? ?? [];
        final serverTime = payload['serverTime'] as int? ?? DateTime.now().millisecondsSinceEpoch;

        final localNow = DateTime.now().millisecondsSinceEpoch;
        serverTimeOffset = serverTime - localNow;

        imprisonedPlayersNotifier.value = List<Map<String, dynamic>>.from(
          list.map((e) => Map<String, dynamic>.from(e as Map))
        );
      }
    });

    socket?.on('crime-alert', (data) {
      if (data is Map<String, dynamic>) {
        crimeAlertNotifier.value = {
          'message': data['message'] ?? '',
          'perpetrator': data['perpetrator'] ?? '',
        };
      }
    });

    socket?.on('blackjack-big-win', (data) {
      if (data is Map && data['message'] is String) {
        bigWinNotifier.value = {'message': data['message']};
      }
    });

    socket?.on('peter-sighting', (data) {
      if (data is Map<String, dynamic>) {
        peterSightingNotifier.value = {
          'message': data['message'] ?? 'You see Peter the Beggar walking by...',
          'hunger': data['hunger'] ?? 100,
        };
      }
    });

    socket?.on('player-rescued', (data) {
      if (data is Map<String, dynamic>) {
        rescueNotifier.value = {
          'rescuer': data['rescuer']?.toString() ?? 'Someone',
          'message': data['message']?.toString() ?? 'You have been rescued!'
        };
      }
    });

    socket?.on('special-op-party-update', (data) {
      if (data is Map) {
        final partyData = data['party'];

        if (partyData != null) {
          final freshParty = Map<String, dynamic>.from(partyData);
          specialOpPartyNotifier.value = freshParty;

          final currentStats = Map<String, dynamic>.from(statsNotifier.value);
          currentStats['activeSpecialOperationParty'] = freshParty;
          statsNotifier.value = currentStats;
        } else {
          specialOpPartyNotifier.value = null;
          final currentStats = Map<String, dynamic>.from(statsNotifier.value);
          currentStats['activeSpecialOperationParty'] = null;
          statsNotifier.value = currentStats;
        }
      }
    });

    socket?.on('special-op-result', (data) {
      if (data is Map) {
        specialOpPartyNotifier.value = null;
        final currentStats = Map<String, dynamic>.from(statsNotifier.value);
        currentStats['activeSpecialOperation'] = null;
        currentStats['activeSpecialOperationParty'] = null;
        statsNotifier.value = currentStats;

        specialOpResultNotifier.value = Map<String, dynamic>.from(data);
      }
    });

    socket?.on('course-result', (data) {
      if (data is Map) {
        courseResultNotifier.value = data['message'] ?? 'Course action complete.';
      }
    });

    socket?.on('squad-result', (data) {
      if (data is Map && data['action'] == 'accept') {
        _finishPendingSquadAccept(data['success'] == true);
      }
      if (data is Map && data['action'] == 'assume') {
        squadCommandResultNotifier.value = Map<String, dynamic>.from(data);
      }
    });

    socket?.on('squad-command-needed', (data) {
      if (data is Map) squadCommandNotifier.value = Map<String, dynamic>.from(data);
    });

    socket?.on('special-op-join-result', (data) {
      if (data is Map && data['success'] == true && data['party'] != null) {
        final partyData = Map<String, dynamic>.from(data['party']);

        specialOpPartyNotifier.value = partyData;

        final currentStats = Map<String, dynamic>.from(statsNotifier.value);
        currentStats['activeSpecialOperationParty'] = partyData;
        currentStats['activeSpecialOperation'] = partyData['operation'] ?? '';
        statsNotifier.value = currentStats;

        print('✅ Special op join confirmed — party UI updated live');
        _finishPendingAccept(true);
        specialOpJoinNoticeNotifier.value = {'success': true, 'message': '✅ Joined the Special Operation!'};
      } else if (data is Map && data['success'] == false) {
        _finishPendingAccept(false);
        specialOpJoinNoticeNotifier.value = {
          'success': false,
          'message': data['message']?.toString() ?? 'Could not join the special operation.',
        };
      }
    });

    socket?.on('income-claimed', (data) {
      if (data is Map && data['amount'] is int) {
        incomeClaimedNotifier.value = data['amount'];
      }
    });

    socket?.on('player-died', (_) {
      deathNotifier.value = true;
      loginStatus.value = LoginStatus.ready; // a dead player gets no init
    });

    socket?.on('hitlist-update', (data) {});

    socket?.on('hit-claimed', (data) {
      if (data is Map<String, dynamic>) {
        hitClaimedNotifier.value = {
          'target': data['target'] ?? '',
          'reward': data['reward'] ?? 0
          };
        }
      });

      socket?.on('hit-expired', (data) {
        if (data is Map<String, dynamic>) {
          hitExpiredNotifier.value = {
            'target': data['target'] ?? '',
            'reward': data['reward'] ?? 0
          };
        }
      });

      socket?.onDisconnect((reason) {
        isConnected.value = false;
        // Not logged in any more. The library doesn't reconnect by itself when
        // the server closed the connection, so the cover has to retry then.
        if (loginStatus.value == LoginStatus.ready) {
          loginStatus.value =
              reason == 'io server disconnect' ? LoginStatus.unreachable : LoginStatus.waiting;
        }
        devUnlocked.value = false;
        print('❌ Disconnected from server');
      });
    }

  // Load old messages from your cloud box
  Future<void> loadMessages() async {
    if (_currentEmail == null) return;
    Set<dynamic> readAnnouncementIds = {};
    Set<dynamic> deletedAnnouncementIds = {};
    try {
      final data = await const PlayerLookup().inbox();
      readAnnouncementIds = List.from(data['readAnnouncementIds'] ?? []).toSet();
      deletedAnnouncementIds = List.from(data['deletedAnnouncementIds'] ?? []).toSet();
      final loaded = [
        for (final m in data['messages'] as List? ?? []) Map<String, dynamic>.from(m as Map),
      ];
      loaded.sort((a, b) => (b['timestamp'] ?? '').compareTo(a['timestamp'] ?? ''));
      inboxNotifier.value = loaded;

      // NEW: Load big announcements from special box
      final annSnap = await FirebaseFirestore.instance
          .collection('announcements')
          .orderBy('timestamp', descending: true)
          .get();

      for (var annDoc in annSnap.docs) {
        var item = annDoc.data();
        final id = item['id'] ?? annDoc.id; // Use doc id if no id
        if (deletedAnnouncementIds.contains(id)) continue;
        item['id'] = id;
        item['type'] = 'announcement';
        item['isRead'] = readAnnouncementIds.contains(id); // New ones are unread

        if (!inboxNotifier.value.any((m) => m['id'] == id)) {
          inboxNotifier.value.add(item);
        }
      }

      // Announcements already in the inbox: the server remembers which were read
      for (final m in inboxNotifier.value) {
        if (m['type'] == 'announcement' && readAnnouncementIds.contains(m['id'])) m['isRead'] = true;
      }

      // Sort all messages by time
      inboxNotifier.value.sort((a, b) => (b['timestamp'] ?? '').compareTo(a['timestamp'] ?? ''));
      _updateUnreadStatus();
      // Messages that came in while the app was away, for the chat still on screen
      if (openChatPartner != null) markAsRead(partner: openChatPartner);
    } catch (e) {
      print('Error loading messages: $e');
      inboxNotifier.value = [];
      _updateUnreadStatus();
    }
  }

  // The player whose chat is on screen right now (set by ChatScreen).
  String? openChatPartner;

  // A private message from the server: one from another player, or the copy of
  // one this player just sent (isFromMe).
  void receivePrivateMessage(dynamic data) {
    if (data is! Map<String, dynamic>) return;
    final normalized = Map<String, dynamic>.from(data);
    if (!normalized.containsKey('isFromMe')) normalized['isFromMe'] = false;
    if (!normalized.containsKey('id')) {
      normalized['id'] = DateTime.now().millisecondsSinceEpoch.toString();
    }

    if (inboxNotifier.value.any((m) => m['data']?['id'] == normalized['id'])) return;

    final bool isFromMe = _isOwnMessage(normalized);
    final bool isInOpenChat = openChatPartner != null && normalized['from'] == openChatPartner;
    final newItem = <String, dynamic>{
      'type': 'private',
      'data': normalized,
      'timestamp': DateTime.now().toIso8601String(),
      // Your own messages are never unread, nor is one you are looking at.
      'isRead': isFromMe || isInOpenChat,
    };

    inboxNotifier.value = [newItem, ...inboxNotifier.value];
    if (isInOpenChat) socket?.emit('messages-read', {'partner': openChatPartner});
    _updateUnreadStatus();
  }

  // Sent by this player, or a notice in their own name (a leader also gets
  // their own "has cancelled the operation" message).
  bool _isOwnMessage(dynamic data) =>
      data is Map &&
      (data['isFromMe'] == true || (data['from'] != null && data['from'] == statsNotifier.value['displayName']));

  // Update unread status. The player's own messages never count: older versions
  // of the app saved them as unread.
  void _updateUnreadStatus() {
    hasUnreadMessages.value = inboxNotifier.value.any((msg) {
      if (msg['isRead'] ?? true) return false;
      return !_isOwnMessage(msg['data']);
    });
  }

  // Mark messages as read. The server remembers it for the next session.
  void markAsRead({String? partner, bool announcements = false}) {
    bool changed = false;
    final readAnnouncements = <String>[];
    inboxNotifier.value = inboxNotifier.value.map((item) {
      if (announcements && item['type'] == 'announcement' && !(item['isRead'] ?? true)) {
        item['isRead'] = true;
        changed = true;
        readAnnouncements.add(item['id'].toString());
      } else if (partner != null && item['type'] == 'private') {
        final data = item['data'] as Map<String, dynamic>;
        final bool isFromMe = data['isFromMe'] ?? false;
        final String msgPartner = isFromMe ? (data['to'] ?? '') : (data['from'] ?? '');
        if (msgPartner == partner && !(item['isRead'] ?? true)) {
          item['isRead'] = true;
          changed = true;
        }
      }
      return item;
    }).toList();

    if (changed) {
      socket?.emit('messages-read', {
        if (partner != null) 'partner': partner,
        if (readAnnouncements.isNotEmpty) 'announcementIds': readAnnouncements,
      });
      _updateUnreadStatus();
    }
  }

  // Special op invite: remember the player's answer ('accepted' / 'declined')
  // on the invite message itself, so the card keeps showing it after a restart.
  // A null response clears it (the Accept/Decline buttons come back).
  void setInviteResponse(Map<String, dynamic> item, String? response, {bool save = true}) {
    final data = item['data'] as Map<String, dynamic>;
    final msg = data['msg'];
    if (msg is! Map) return;
    final updated = Map<String, dynamic>.from(msg);
    if (response == null) {
      updated.remove('response');
    } else {
      updated['response'] = response;
    }
    data['msg'] = updated;
    inboxNotifier.value = List<Map<String, dynamic>>.from(inboxNotifier.value);
    if (save && response != null) {
      socket?.emit('invite-response', {'id': data['id'].toString(), 'response': response});
    }
  }

  // The invite message whose Accept is waiting for the server's answer.
  Map<String, dynamic>? _pendingAcceptItem;
  Timer? _pendingAcceptTimer;

  bool isAcceptPending(Map<String, dynamic> item) => identical(_pendingAcceptItem, item);

  // Accept an invite. The card shows "Joining…" until the server answers; it is
  // only marked accepted if the join succeeds, otherwise the buttons come back.
  void acceptSpecialInvite(Map<String, dynamic> item, Map<String, dynamic> invite) {
    if (_pendingAcceptItem != null) return; // one join at a time
    _pendingAcceptItem = item;
    setInviteResponse(item, 'joining', save: false);
    socket?.emit('accept-special-op-invite', {
      'leaderName': invite['leader'],
      'position': invite['position'],
      'operation': invite['operation'],
    });
    // No answer (e.g. connection lost): give the buttons back.
    _pendingAcceptTimer?.cancel();
    _pendingAcceptTimer = Timer(const Duration(seconds: 15), () => _finishPendingAccept(false));
  }

  // ---- Squad invites: same idea, marked accepted only once the server confirms. ----
  Map<String, dynamic>? _pendingSquadAcceptItem;
  Timer? _pendingSquadAcceptTimer;

  bool isSquadAcceptPending(Map<String, dynamic> item) => identical(_pendingSquadAcceptItem, item);

  void acceptSquadInvite(Map<String, dynamic> item, Map<String, dynamic> invite) {
    if (_pendingSquadAcceptItem != null) return;
    _pendingSquadAcceptItem = item;
    setInviteResponse(item, 'joining', save: false);
    socket?.emit('squad-accept-invite', {'squadId': invite['squadId']});
    _pendingSquadAcceptTimer?.cancel();
    _pendingSquadAcceptTimer = Timer(const Duration(seconds: 15), () => _finishPendingSquadAccept(false));
  }

  void declineSquadInvite(Map<String, dynamic> item, Map<String, dynamic> invite) {
    setInviteResponse(item, 'declined');
    socket?.emit('squad-decline-invite', {'squadId': invite['squadId']});
    final String from = invite['from']?.toString() ?? '';
    if (from.isNotEmpty) {
      sendPrivateMessage(from, "${statsNotifier.value['displayName'] ?? 'A player'} has declined the squad invitation.");
    }
  }

  void _finishPendingSquadAccept(bool joined) {
    _pendingSquadAcceptTimer?.cancel();
    _pendingSquadAcceptTimer = null;
    final item = _pendingSquadAcceptItem;
    _pendingSquadAcceptItem = null;
    if (item == null) return;
    setInviteResponse(item, joined ? 'accepted' : null);
  }

  void _finishPendingAccept(bool joined) {
    _pendingAcceptTimer?.cancel();
    _pendingAcceptTimer = null;
    final item = _pendingAcceptItem;
    _pendingAcceptItem = null;
    if (item == null) return;
    setInviteResponse(item, joined ? 'accepted' : null);
  }

  // Delete message
  Future<void> deleteMessage(String id) async {
    final isAnnouncement = inboxNotifier.value.any((m) => m['type'] == 'announcement' && m['id'] == id);
    inboxNotifier.value = inboxNotifier.value
        .where((item) {
          if (item['type'] == 'announcement') {
            return item['id'] != id;
          } else {
            return (item['data'] as Map<String, dynamic>)['id'] != id;
          }
        })
        .toList();
    socket?.emit('delete-message', {'id': id, 'announcement': isAnnouncement});
    _updateUnreadStatus();
  }

  // Delete conversation
  Future<void> deleteConversation(String partner) async {
    inboxNotifier.value = inboxNotifier.value
        .where((item) {
          if (item['type'] != 'private') return true;
          final data = item['data'] as Map<String, dynamic>;
          final bool isFromMe = data['isFromMe'] ?? false;
          final String msgPartner = isFromMe ? (data['to'] ?? '') : (data['from'] ?? '');
          return msgPartner != partner;
        })
        .toList();
    socket?.emit('delete-conversation', {'partner': partner});
    _updateUnreadStatus();
  }

  // The address Firebase uses to send notifications to this phone
  void savePushToken(String token) => socket?.emit('push-token', {'token': token});

  void robBank() => socket?.emit(SocketEvents.robBank);
  /// Returns null once the message is sent, otherwise what went wrong.
  Future<String?> _send(String event, Object data) async {
    try {
      await const PlayerLookup().ask(event, data);
      return null;
    } on LookupException catch (e) {
      return e.message;
    }
  }

  /// Public chat. Returns null once it is sent, otherwise what went wrong.
  Future<String?> sendMessage(String msg) => _send(SocketEvents.message, msg);

  void travel(String destination) => socket?.emit(SocketEvents.travel, destination);
  void initiateTravel(String destination) => socket?.emit('initiate-travel', destination);
  void confirmTravel() => socket?.emit('confirm-travel');

  /// Returns null once it is sent, otherwise what went wrong.
  Future<String?> sendPrivateMessage(String to, dynamic content) {  // content can be String or Map
    final id = DateTime.now().millisecondsSinceEpoch.toString();
    final payload = content is String
        ? {'to': to, 'msg': content, 'id': id}
        : {'to': to, 'id': id, ...content};  // spread the invite map
    return _send(SocketEvents.privateMessage, payload);
  }

  void sendAnnouncement(String text) {
    if (text.isNotEmpty) {
      socket?.emit(SocketEvents.announcement, text);
    }
  }

  void heal() => socket?.emit('heal');

  void startGlobalHealingClaimer() {
    _healingClaimWatcher?.cancel();

    _healingClaimWatcher = Timer.periodic(const Duration(seconds: 1), (_) {
      final stats = statsNotifier.value;
      final healingEndTime = stats['healingEndTime'] as int? ?? 0;

      if (healingEndTime > 0 && healingEndTime <= currentServerTime) {
        // Time is up → auto-claim
        socket?.emit('claim-healing');
        print('🔥 Auto-claimed timed healing');
      }
    });
  }

  void stopGlobalHealingClaimer() {
    _healingClaimWatcher?.cancel();
    _healingClaimWatcher = null;
  }

  void startHealing() { socket?.emit('start-healing');}
  void healBrokenBone() => socket?.emit('heal-broken-bone');


  void requestCourses() {
    socket?.emit(SocketEvents.requestCourses);
  }

  void equipArmor(String slot, Map<String, dynamic> item) {
    socket?.emit('equip-armor', {
      'slot': slot,
      'item': item,
    });
  }

  void repairArmor(Map<String, dynamic> item) {
    socket?.emit('repair-armor', {'item': item});
  }

  void unequipArmor(String slot) {
    socket?.emit('unequip-armor', {
      'slot': slot,
    });
  }

  void purchaseCourse(String courseId) {
    socket?.emit('purchase-course', courseId);
  }

  void sellItems(List<Map<String, dynamic>> items, int totalSellValue, int rate) {
    socket?.emit('sell-items', {
      'items': items,
      'totalSellValue': totalSellValue,
      'rate': rate,  // NEW: 60, 80, or 100
    });
  }

  void useEpinephrine(int quality) {
    socket?.emit('use-epinephrine', {'quality': quality});
  }

  void useBpc157(int quality) {
    socket?.emit('use-bpc157', {'quality': quality});
  }

  void executeOperation(String operation) {
    socket?.emit('execute-operation', {
      'operation': operation,
    });
  }

  /// Fight or Run, after a guard catches the player during an operation.
  void sendOperationDecision(String decisionId, String choice) {
    socket?.emit('operation-decision', {
      'decisionId': decisionId,
      'choice': choice,
    });
  }

  void assignToFleet(Map<String, dynamic> vehicle) {
    socket?.emit('assign-to-fleet', vehicle);
  }

  void removeFromFleet(List<Map<String, dynamic>> vehicles) {
    if (vehicles.isEmpty) return;
    
    // Wrap it — this forces Socket.io to transmit a clean array every time
    socket?.emit('remove-from-fleet', { 'vehicles': vehicles });
  }

  void scoutDrivers(int count) {
    if (count > 0 && socket != null) {
      socket!.emit('scout-drivers', count);
    }
  }

  void clearScoutedDrivers() {
    socket?.emit('clear-scouted-drivers');
  }

  // ==================== HIRE DRIVERS ====================
  void hireDrivers(List<dynamic> driversToHire) {
    if (driversToHire.isNotEmpty && socket != null) {
      socket!.emit('hire-drivers', driversToHire);
    }
  }

  // Add near the other hire/remove methods
  void hireDriversWrapped(List<dynamic> driversToHire) {
    if (driversToHire.isNotEmpty && socket != null) {
      // Wrap it exactly like remove-from-fleet
      socket!.emit('hire-drivers', { 'drivers': driversToHire });
    }
  }

  void fireDrivers(List<dynamic> driversToFire) {
    if (driversToFire.isNotEmpty && socket != null) {
      socket!.emit('fire-drivers', { 'drivers': driversToFire });
    }
  }

    void assignDriverToVehicle(
      Map<String, dynamic> driver,
      Map<String, dynamic> vehicle,
      int contractHours,
    ) {
      socket?.emit('assign-driver-to-vehicle', {
        'driverName': driver['name'],
        'driverId': driver['driverId'],
        'contractHours': contractHours,
        'vehicle': {
          'name': vehicle['name'],
          'power': vehicle['power'],
          'health': vehicle['health'] ?? 100,
          'fleetId': vehicle['fleetId'],
        },
      });
    }

  void unassignDriverFromVehicle(Map<String, dynamic> driver) {
    socket?.emit('unassign-driver-from-vehicle', {
      'driverName': driver['name'],
      'driverId': driver['driverId'],
    });
  }

  void requestTaxiState() {
    socket?.emit('request-taxi-state');
  }

  void attemptRescue(String targetDisplayName) {
    socket?.emit('attempt-rescue', targetDisplayName);
  }

  void requestPrisonList() {
    socket?.emit('request-prison-list');
  }

  void updatePhotoURL(String url) => socket?.emit('update-profile', {'photoURL': url});
  void assumeSquadCommand() {
    squadCommandNotifier.value = null;
    socket?.emit('squad-assume-command');
  }
  void innatePowerSeen() => socket?.emit('innate-power-seen');
  void allocateAttribute(String attribute) {
    if (!['intelligence', 'skill', 'marksmanship'].contains(attribute)) return;
    socket?.emit('allocate-attribute', { 'attribute': attribute });
  }
  void updateVisibility(bool showArmor, bool showWeapon) {
    socket?.emit('update-visibility', {
      'showArmor': showArmor,
      'showWeapon': showWeapon,
    });
  }

  // ==================== LEAVE SPECIAL OPERATION ====================
  void leaveSpecialOperation() {
    socket?.emit('leave-special-op');
  }

  void deliverJustice(String perpetrator) {
    socket?.emit('deliver-justice', { 'perpetrator': perpetrator });
  }

  void decideLootFate(String perpetrator, String choice) {
    // choice must be either 'take' or 'return'
    if (socket != null) {
      socket!.emit('decide-loot-fate', {
        'perpetrator': perpetrator,
        'choice': choice,
      });
    }
  }

  void buyProperty(String name) => socket?.emit('buy-property', name);
  void buyUpgrade(String propertyName, String upgradeName) { socket?.emit('buy-upgrade', { 'propertyName': propertyName, 'upgradeName': upgradeName,});}
  void payPropertyTax() => socket?.emit('pay-property-tax');
  void setPropertyTaxReminder(String choice) => socket?.emit('set-property-tax-reminder', choice);
  void claimIncome() => socket?.emit('claim-income');

  void requestBondMarket() { socket?.emit('request-bond-market');}
  void refreshBondMarket() { socket?.emit('refresh-bond-market');}
  void buyBond(Map<String, dynamic> bond) { socket?.emit('buy-bond', bond);}

  void requestVehicles() { socket?.emit('request-vehicles'); }
  void requestArmor() { socket?.emit('request-armor'); }
  void requestWeapons() { socket?.emit('request-weapons'); }
  void purchaseVehicles(List<Map<String, dynamic>> items, int totalCost) { socket?.emit('purchase-vehicles', { 'items': items, 'totalCost': totalCost,});}
  void purchaseArmor(List<Map<String, dynamic>> items, int totalCost) { socket?.emit('purchase-armor', { 'items': items, 'totalCost': totalCost,});}
  void purchaseWeapons(List<Map<String, dynamic>> items, int totalCost) { socket?.emit('purchase-weapons', { 'items': items, 'totalCost': totalCost,});}

  void respawn() => socket?.emit('respawn');

  void addTestExp([int amount = 70]) => socket?.emit('add-test-exp', amount);
  void giveTestWeapon(String name) => socket?.emit('give-test-weapon', {'name': name});
  void addTestMoney(int amount) => socket?.emit('add-test-money', amount);
  void addTestBullets(int amount) => socket?.emit('add-test-bullets', amount);

  // Sends the developer password to the server, which decides whether this
  // connection may use the developer tools. Returns null when unlocked,
  // otherwise the reason it failed.
  Future<String?> unlockDevTools(String password) async {
    final s = socket;
    if (s == null || !isConnected.value) return 'Not connected to the server.';

    final completer = Completer<String?>();
    void onResult(dynamic data) {
      if (completer.isCompleted) return;
      final success = data is Map && data['success'] == true;
      if (success) devUnlocked.value = true;
      completer.complete(success
          ? null
          : (data is Map ? data['message']?.toString() : null) ?? 'Wrong password.');
    }

    s.on('dev-unlock-result', onResult);
    s.emit('dev-unlock', {'password': password});
    try {
      return await completer.future.timeout(
        const Duration(seconds: 10),
        onTimeout: () => 'The server did not answer. Try again.',
      );
    } finally {
      s.off('dev-unlock-result', onResult);
    }
  }
  
  void disconnect() {
    socket?.disconnect();
    isConnected.value = false;
  }

  void placeHit(String target, int reward, int durationDays) {
    if (target.isNotEmpty && reward >= 1000) {
      socket?.emit('place-hit', {
        'target': target,
        'reward': reward,
        'durationDays': durationDays
      });
    }
  }

    // ==================== FULL TRANSACTION PERSISTENCE (survives restarts + works across devices) ====================
  final ValueNotifier<List<Map<String, dynamic>>> transactionHistoryNotifier = ValueNotifier([]);

  Future<void> loadTransactions() async {
    if (_currentEmail == null) {
      print('DEBUG: loadTransactions skipped — no email');
      return;
    }

    try {
      final snap = await FirebaseFirestore.instance
          .collection('players')
          .doc(_currentEmail)
          .collection('transactions')
          .orderBy('timestamp', descending: true)
          .limit(25)
          .get();

      final loaded = snap.docs.map((doc) {
        final data = doc.data();
        return {
          'description': data['description'] ?? 'Unknown',
          'amount': (data['amount'] as num?)?.toInt() ?? 0,
          'balanceAfter': (data['balanceAfter'] as num?)?.toInt() ?? 0,
          'timestamp': data['timestamp'], // already stored in Firestore
        };
      }).toList();

      transactionHistoryNotifier.value = loaded;

      print('DEBUG: Loaded ${loaded.length} transactions for $_currentEmail');
    } catch (e) {
      print('ERROR loading transactions: $e');
      // Optional: show a snackbar once
      // You can add a notifier for this if you want UI feedback
    }
  }

  Future<void> saveTransaction(Map<String, dynamic> tx) async {
    if (_currentEmail == null) return;

    try {
      await FirebaseFirestore.instance
          .collection('players')
          .doc(_currentEmail)
          .collection('transactions')
          .add({
        'description': tx['description'],
        'amount': tx['amount'],
        'balanceAfter': tx['balanceAfter'],
        'timestamp': FieldValue.serverTimestamp(),
      });
    } catch (e) {
      print('Error saving transaction: $e');
    }
  }
}
