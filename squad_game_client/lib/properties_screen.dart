import 'package:flutter/material.dart';
import 'socket_service.dart';
import 'dart:async';
import 'package:intl/intl.dart';
import 'status_app_bar.dart';

class PropertiesScreen extends StatefulWidget {
  final Map<String, dynamic> initialStats;  // Assuming this is added from previous fix

  const PropertiesScreen({
    super.key,
    required this.initialStats,
  });

  @override
  State<PropertiesScreen> createState() => _PropertiesScreenState();
}

class _PropertiesScreenState extends State<PropertiesScreen> {
  Map<String, dynamic> _stats = {};
  Map<String, int> _remainingMsByProp = {};  // Per-property remaining ms
  Map<String, bool> _expandedProps = {};  // NEW: Per-property expansion state
  Timer? _countdownTimer;

  /// Rent interval from the server. Falls back to 2 minutes before init arrives.
  int get _incomeIntervalMs => SocketService().claimIntervalMs;

  // NEW: Constant list of upgrades
  static const List<String> upgrades = [
    'Fiber Optic',
    'Smart Appliances',
    'Double Glazing',
    'Energy Recovery Ventilation',
  ];

  // NEW: Map of upgrade costs per property
  static const Map<String, Map<String, int>> upgradeCosts = {
    'Fiber Optic': {
      'Micropod': 540,
      'Cottage': 720,
      'Bungalow': 900,
      'Townhouse': 1080,
      'Suburban home': 1260,
      'Villa': 1530,
      'Mansion': 1800,
      'Mid-Rise Block': 2070,
      'Residential Tower': 2530,
      'Skyscraper': 3200,
    },
    'Smart Appliances': {
      'Micropod': 800,
      'Cottage': 1000,
      'Bungalow': 1200,
      'Townhouse': 1400,
      'Suburban home': 1600,
      'Villa': 1900,
      'Mansion': 2220,
      'Mid-Rise Block': 2550,
      'Residential Tower': 3200,
      'Skyscraper': 4700,
    },
    'Double Glazing': {
      'Micropod': 1100,
      'Cottage': 1320,
      'Bungalow': 1550,
      'Townhouse': 1800,
      'Suburban home': 2020,
      'Villa': 2250,
      'Mansion': 2600,
      'Mid-Rise Block': 2900,
      'Residential Tower': 4000,
      'Skyscraper': 5500,
    },
    'Energy Recovery Ventilation': {
      'Micropod': 1450,
      'Cottage': 1700,
      'Bungalow': 1950,
      'Townhouse': 2200,
      'Suburban home': 2500,
      'Villa': 2750,
      'Mansion': 3250,
      'Mid-Rise Block': 3800,
      'Residential Tower': 4500,
      'Skyscraper': 6500,
    },
  };

  // Map of upgrade income boosts per property
  static const Map<String, Map<String, int>> upgradeBoosts = {
    'Fiber Optic': {
      'Micropod': 30,
      'Cottage': 40,
      'Bungalow': 50,
      'Townhouse': 60,
      'Suburban home': 70,
      'Villa': 85,
      'Mansion': 100,
      'Mid-Rise Block': 115,
      'Residential Tower': 140,
      'Skyscraper': 175,
    },
    'Smart Appliances': {
      'Micropod': 40,
      'Cottage': 50,
      'Bungalow': 60,
      'Townhouse': 70,
      'Suburban home': 80,
      'Villa': 95,
      'Mansion': 110,
      'Mid-Rise Block': 125,
      'Residential Tower': 150,
      'Skyscraper': 210,
    },
    'Double Glazing': {
      'Micropod': 50,
      'Cottage': 60,
      'Bungalow': 70,
      'Townhouse': 80,
      'Suburban home': 90,
      'Villa': 100,
      'Mansion': 115,
      'Mid-Rise Block': 130,
      'Residential Tower': 170,
      'Skyscraper': 230,
    },
    'Energy Recovery Ventilation': {
      'Micropod': 60,
      'Cottage': 70,
      'Bungalow': 80,
      'Townhouse': 90,
      'Suburban home': 90,
      'Villa': 110,
      'Mansion': 130,
      'Mid-Rise Block': 150,
      'Residential Tower': 180,
      'Skyscraper': 260,
    },
  };

  @override
  void initState() {
    super.initState();
    final live = SocketService().statsNotifier.value;
    _stats = live.isNotEmpty
        ? Map<String, dynamic>.from(live)
        : Map<String, dynamic>.from(widget.initialStats);

    SocketService().statsNotifier.addListener(_handleStats);
    SocketService().claimIncome();

    _startCountdowns();
  }

  void _handleStats() {
    if (!mounted) return;
    setState(() {
      _stats = Map<String, dynamic>.from(SocketService().statsNotifier.value);
      _recomputeRemaining();
    });
    if ((_stats['ownedProperties'] as List?)?.isNotEmpty ?? false) {
      _startCountdowns();
    }
  }

  int _finishedEstateTiersAt(int at) {
    final courses = _stats['completedCourses'] as List<dynamic>? ?? [];
    const ids = [
      'property-acumen',
      'advanced-property-acumen',
      'exceptional-property-acumen',
    ];
    var tiers = 0;
    for (final id in ids) {
      final done = courses.any((c) =>
          c is Map &&
          c['id'] == id &&
          ((c['completionTime'] as num?)?.toInt() ?? 0) <= at);
      if (done) tiers++;
    }
    return tiers;
  }

  int _finishedEstateTiers() =>
      _finishedEstateTiersAt(SocketService().currentServerTime);

  int _estateIncomeAt(int raw, int at) =>
      (raw * (1 + 0.01 * _finishedEstateTiersAt(at))).floor();

  int _estateIncome(int raw) =>
      _estateIncomeAt(raw, SocketService().currentServerTime);

  Map<String, dynamic>? _claimFor(String name) {
    final claims = _stats['propertyClaims'] as List<dynamic>? ?? [];
    for (final claim in claims) {
      if (claim is Map && claim['name'] == name) {
        return Map<String, dynamic>.from(claim);
      }
    }
    return null;
  }

  /// Deposit the server will send for checks that are already due.
  /// Same rule as awardDueIntervals: rateRaw is repriced per finished period
  /// with only Estate courses done before that period ended. Old saves with
  /// no rateRaw pay the stored rate.
  ({int award, int intervals}) _pendingPayout(String name) {
    final claim = _claimFor(name);
    if (claim == null) return (award: 0, intervals: 0);
    final lastClaim = (claim['lastClaim'] as num?)?.toInt() ?? 0;
    final interval = _incomeIntervalMs;
    if (interval <= 0) return (award: 0, intervals: 0);

    final elapsed = SocketService().currentServerTime - lastClaim;
    final intervals = elapsed ~/ interval;
    if (intervals <= 0) return (award: 0, intervals: 0);

    final rateRaw = claim['rateRaw'];
    final rate = claim['rate'];
    var award = 0;
    for (var i = 0; i < intervals; i++) {
      final intervalEnd = lastClaim + (i + 1) * interval;
      if (rateRaw is num) {
        award += _estateIncomeAt(rateRaw.toInt(), intervalEnd - 1);
      } else if (rate is num) {
        award += rate.toInt();
      }
    }
    return (award: award, intervals: intervals);
  }

  /// Extra dollars this upgrade adds after the Estate percent and rounding.
  /// Owned rows, in purchase order, add up to the upgrades number on the card.
  /// A row not yet bought shows the gain if it is bought next.
  int _shownUpgradeBoost(
    String name,
    String upgrade,
    List<String> ownedUps,
    int baseIncome,
    int totalBoost,
  ) {
    final rawThis = upgradeBoosts[upgrade]?[name] ?? 0;
    if (!ownedUps.contains(upgrade)) {
      return _estateIncome(baseIncome + totalBoost + rawThis) -
          _estateIncome(baseIncome + totalBoost);
    }

    var rawBefore = 0;
    for (final up in ownedUps) {
      if (up == upgrade) break;
      rawBefore += upgradeBoosts[up]?[name] ?? 0;
    }
    return _estateIncome(baseIncome + rawBefore + rawThis) -
        _estateIncome(baseIncome + rawBefore);
  }

  String _intervalLabel() {
    final ms = _incomeIntervalMs;
    if (ms >= 3600000 && ms % 3600000 == 0) {
      final hours = ms ~/ 3600000;
      return hours == 1 ? '1 hour' : '$hours hours';
    }
    final minutes = (ms / 60000).round();
    return minutes == 1 ? '1 minute' : '$minutes minutes';
  }

  void _recomputeRemaining() {
    final nowMs = SocketService().currentServerTime;
    final claims = _stats['propertyClaims'] as List<dynamic>? ?? [];
    final next = <String, int>{};
    for (final claim in claims) {
      if (claim is! Map) continue;
      final name = claim['name'] as String?;
      final lastClaim = (claim['lastClaim'] as num?)?.toInt() ?? 0;
      if (name == null) continue;
      final remaining = _incomeIntervalMs - (nowMs - lastClaim);
      next[name] = remaining > 0 ? remaining : 0;
    }
    _remainingMsByProp = next;
  }

  // Start the local countdown timer (client-side only, no server hits)
  void _startCountdowns() {
    _recomputeRemaining();
    _countdownTimer ??= Timer.periodic(const Duration(seconds: 1), (timer) {
      if (!mounted) {
        timer.cancel();
        return;
      }
      setState(_recomputeRemaining);
    });
  }

  @override
  void dispose() {
    SocketService().statsNotifier.removeListener(_handleStats);
    _countdownTimer?.cancel();  // Clean up timer
    super.dispose();
  }

  // NEW: Show full image popup
  void _showFullImage(String imagePath) {
    showDialog(
      context: context,
      builder: (ctx) => Dialog(
        child: Image.asset(
          imagePath,
          fit: BoxFit.contain,  // Full image without cropping
        ),
      ),
    );
  }

  // NEW: Toggle expansion for a property
  void _toggleExpand(String name) {
    setState(() {
      _expandedProps[name] = !(_expandedProps[name] ?? false);
    });
  }

  // NEW: Buy upgrade
  void _buyUpgrade(String propertyName, String upgradeName) {
    SocketService().buyUpgrade(propertyName, upgradeName);
  }

  @override
  Widget build(BuildContext context) {
    final socketService = SocketService();
    final owned = List<String>.from(_stats['ownedProperties'] ?? []);

    return Scaffold(
      appBar: StatusAppBar(
        title: 'Properties',
        statsNotifier: socketService.statsNotifier,
        time: 'Live',
        onMenuPressed: () => Navigator.pop(context),
      ),
      body: ListView.builder(
        padding: const EdgeInsets.all(16),
        itemCount: socketService.properties.length,
        itemBuilder: (context, index) {
          final prop = socketService.properties[index];
          final name = prop['name'] as String;
          final cost = prop['cost'] as int;
          final baseIncome = prop['income'] as int;
          final desc = prop['description'] as String;
          final isOwned = owned.contains(name);
          final canAfford = !isOwned && (_stats['balance'] ?? 0) >= cost;

          // Image path: assumes assets/$name.jpg (handles spaces in name like "Suburban home.jpg")
          final imagePath = 'assets/$name.jpg';

          final remaining = _remainingMsByProp[name] ?? 0;
          final progress = isOwned
              ? (1 - (remaining / _incomeIntervalMs)).clamp(0.0, 1.0)
              : 0.0;

          // NEW: Check if expanded
          final isExpanded = _expandedProps[name] ?? false;

          // NEW: Owned upgrades and total boost
          final ownedUps = List<String>.from(_stats['ownedUpgrades']?[name] ?? []);
          int totalBoost = 0;
          for (final up in ownedUps) {
            totalBoost += upgradeBoosts[up]?[name] ?? 0;
          }
          final shownBase = _estateIncome(baseIncome);
          final shownTotal = _estateIncome(baseIncome + totalBoost);
          final shownBoost = shownTotal - shownBase;
          final intervalLabel = _intervalLabel();
          final money = NumberFormat('#,###');
          final liveIncomeText = shownBoost > 0
              ? '\$${money.format(shownBase)} property + \$${money.format(shownBoost)} upgrades / $intervalLabel'
              : '\$${money.format(shownTotal)} / $intervalLabel';
          final pending = isOwned ? _pendingPayout(name) : (award: 0, intervals: 0);
          final showSplit = pending.award > 0 &&
              (pending.intervals > 1 || pending.award != shownTotal * pending.intervals);
          final incomeText = showSplit
              ? 'Paying now: \$${money.format(pending.award)}'
                  '${pending.intervals > 1 ? ' (${pending.intervals} checks)' : ''}\n'
                  'Next payout: $liveIncomeText'
              : liveIncomeText;

          return Card(
            child: Padding(
              padding: const EdgeInsets.all(12),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  // NEW: Make image clickable
                  GestureDetector(
                    onTap: () => _showFullImage(imagePath),  // Show popup on tap
                    child: ClipRRect(
                      borderRadius: BorderRadius.circular(8),  // Optional: rounded corners for nice look
                      child: Image.asset(
                        imagePath,
                        fit: BoxFit.cover,  // Fill the space nicely
                        width: double.infinity,  // Full width of card
                        height: 180,  // Fixed height; adjust as needed
                        errorBuilder: (context, error, stackTrace) {
                          // Fallback if image not found (e.g., for properties without assets yet)
                          return Container(
                            width: double.infinity,
                            height: 150,
                            color: Colors.grey[300],
                            child: const Center(child: Text('No Image')),
                          );
                        },
                      ),
                    ),
                  ),
                  const SizedBox(height: 12),  // Space between image and details
                  Text(name, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.bold)),
                  const SizedBox(height: 4),
                  Text(desc, style: const TextStyle(color: Colors.grey)),
                  const SizedBox(height: 8),
                  if (!isOwned)  // NEW: Only show cost if not owned
                    Text('Cost: \$${NumberFormat('#,###').format(cost)}', style: const TextStyle(color: Colors.blue)),  // EDITED: Add commas
                  Text('Income: $incomeText', style: const TextStyle(color: Colors.green)),  // UPDATED: Show with bonus
                  if (isOwned) ...[  // Progress bar for owned properties
                    const SizedBox(height: 12),
                    LinearProgressIndicator(
                      value: progress,  // Fills as time approaches next payout
                      backgroundColor: Colors.grey[300],
                      valueColor: const AlwaysStoppedAnimation<Color>(Colors.green),
                    ),
                    const SizedBox(height: 4),
                    Text(
                      remaining == 0
                          ? 'Payout pending'
                          : 'Next payout in ${remaining ~/ 60000} min ${((remaining % 60000) ~/ 1000)} sec',
                      style: const TextStyle(fontSize: 12, color: Colors.grey),
                    ),
                    // NEW: Expand/Collapse arrow for upgrades
                    const SizedBox(height: 12),
                    GestureDetector(
                      onTap: () => _toggleExpand(name),
                      child: Row(
                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                        children: [
                          const Text('Available upgrades', style: TextStyle(fontWeight: FontWeight.bold)),
                          Icon(isExpanded ? Icons.expand_less : Icons.expand_more),
                        ],
                      ),
                    ),
                    if (isExpanded) ...[
                      const SizedBox(height: 8),
                      ...upgrades.map((upgrade) {
                        final cost = upgradeCosts[upgrade]?[name] ?? 0;
                        final formattedCost = NumberFormat('#,###').format(cost);
                        final isPurchased = ownedUps.contains(upgrade);
                        final canAffordUpgrade = (_stats['balance'] ?? 0) >= cost;
                        final shownUpgrade = _shownUpgradeBoost(
                          name,
                          upgrade,
                          ownedUps,
                          baseIncome,
                          totalBoost,
                        );
                        final formattedBoost = NumberFormat('#,###').format(shownUpgrade);

                        return ListTile(
                          contentPadding: EdgeInsets.zero,
                          leading: isPurchased ? const Icon(Icons.check, color: Colors.green) : null,
                          title: Text('$upgrade (\$$formattedCost)'),
                          subtitle: Text('+\$$formattedBoost / $intervalLabel'),
                          onTap: isPurchased || !canAffordUpgrade ? null : () => _buyUpgrade(name, upgrade),
                          enabled: !isPurchased && canAffordUpgrade,
                          tileColor: isPurchased ? Colors.grey[200] : null,
                        );
                      }),
                    ],
                  ],
                  if (!isOwned)
                    ElevatedButton(
                      onPressed: canAfford ? () {
                        SocketService().buyProperty(name);
                      } : null,
                      child: const Text('Buy'),
                    )
                  else
                    const Text('Owned', style: TextStyle(color: Colors.green, fontWeight: FontWeight.bold)),
                ],
              ),
            ),
          );
        },
      ),
    );
  }
}