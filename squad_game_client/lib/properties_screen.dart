import 'package:flutter/material.dart';
import 'socket_service.dart';
import 'dart:async';
import 'package:intl/intl.dart';
import 'game_header.dart';

class PropertiesScreen extends StatefulWidget {
  final Map<String, dynamic> initialStats;

  const PropertiesScreen({
    super.key,
    required this.initialStats,
  });

  @override
  State<PropertiesScreen> createState() => _PropertiesScreenState();
}

class _PropertiesScreenState extends State<PropertiesScreen> {
  // Game clock shown in the header (from the server's 'time' event).
  String _time = '';
  Map<String, dynamic> _stats = {};
  Map<String, int> _remainingMsByProp = {};
  Map<String, bool> _expandedProps = {};
  Timer? _countdownTimer;

  // Visual cue for estate bonus
  Map<String, int> _previousPayouts = {};
  final Map<String, bool> _flashing = {};

  int get _incomeIntervalMs => SocketService().claimIntervalMs;

  bool get _isFrozen {
    final freezeAt = _stats['propertyTaxFreezeAt'] as int?;
    return freezeAt != null && freezeAt <= SocketService().currentServerTime;
  }

  int get _unpaidTax => (_stats['propertyTaxUnpaidBill'] as num?)?.toInt() ?? 0;
  int? get _currentPeriodIncome =>
    (_stats['currentPeriodPropertyIncome'] as num?)?.toInt();

  /// Server-authoritative timestamp of the next tax bill.
  /// The client never calculates this; it only displays the remaining time.
  int? get _nextTaxBillAt => (_stats['nextPropertyTaxBillAt'] as num?)?.toInt();

  int get _taxBillRemainingMs {
    final at = _nextTaxBillAt;
    if (at == null) return 0;
    final remaining = at - SocketService().currentServerTime;
    return remaining > 0 ? remaining : 0;
  }

  static const List<String> upgrades = [
    'Fiber Optic',
    'Smart Appliances',
    'Double Glazing',
    'Energy Recovery Ventilation',
  ];

  @override
  void initState() {
    super.initState();
    final live = SocketService().statsNotifier.value;
    _stats = live.isNotEmpty
        ? Map<String, dynamic>.from(live)
        : Map<String, dynamic>.from(widget.initialStats);

    // Seed previous payouts so first load doesn't flash
    final initialPayouts = _stats['nextPropertyPayouts'] as Map?;
    if (initialPayouts != null) {
      _previousPayouts = Map<String, int>.from(
        initialPayouts.map((k, v) => MapEntry(k.toString(), (v as num?)?.toInt() ?? 0)),
      );
    }

    SocketService().statsNotifier.addListener(_handleStats);
    SocketService().socket?.on('time', _handleTime);
    SocketService().claimIncome();

    // Start the live countdown once and leave it running
    _recomputeRemaining();
    _countdownTimer = Timer.periodic(const Duration(seconds: 1), (_) {
      if (!mounted) return;
      setState(_recomputeRemaining);
    });
  }

  void _handleStats() {
    if (!mounted) return;

    final newStats = Map<String, dynamic>.from(SocketService().statsNotifier.value);
    final newPayoutsRaw = newStats['nextPropertyPayouts'] as Map?;

    final newPayouts = <String, int>{};
    if (newPayoutsRaw != null) {
      newPayoutsRaw.forEach((k, v) {
        newPayouts[k.toString()] = (v as num?)?.toInt() ?? 0;
      });
    }

    // Detect increases (estate bonus applied)
    for (final entry in newPayouts.entries) {
      final old = _previousPayouts[entry.key] ?? 0;
      if (entry.value > old && old > 0) {
        _flashing[entry.key] = true;
        Future.delayed(const Duration(milliseconds: 1500), () {
          if (mounted) {
            setState(() => _flashing.remove(entry.key));
          }
        });
      }
    }
    _previousPayouts = Map<String, int>.from(newPayouts);

    setState(() {
      _stats = newStats;
      _recomputeRemaining();   // refresh remaining times with new lastClaim values
    });
  }

  Map<String, dynamic>? _claimFor(String name) {
    final claims = _stats['propertyClaims'] as List<dynamic>? ?? [];
    for (final claim in claims) {
      if (claim is Map && claim['name'] == name) {
        return Map<String, dynamic>.from(claim);
      }
    }
    return null;
  }

  /// Server-authoritative next payout. Client does not calculate this.
  int _serverNextPayout(String propertyName) {
    final payouts = _stats['nextPropertyPayouts'] as Map<String, dynamic>? ?? {};
    return (payouts[propertyName] as num?)?.toInt() ?? 0;
  }

  void _recomputeRemaining() {
    final now = SocketService().currentServerTime;
    final interval = _incomeIntervalMs;
    final claims = _stats['propertyClaims'] as List<dynamic>? ?? [];
    final owned = _stats['ownedProperties'] as List<dynamic>? ?? [];
    final freezeAt = _stats['propertyTaxFreezeAt'] as int?;

    _remainingMsByProp.clear();

    for (final claim in claims) {
      if (claim is! Map) continue;
      final name = claim['name'] as String?;
      if (name == null || !owned.contains(name)) continue;

      final lastClaim = (claim['lastClaim'] as num?)?.toInt() ?? 0;
      if (interval <= 0) continue;

      int remaining;
      if (_isFrozen && freezeAt != null) {
        // Freeze the countdown at the moment the tax freeze began
        remaining = interval - (freezeAt - lastClaim);
      } else {
        // Normal live countdown using server time
        remaining = interval - (now - lastClaim);
      }
      if (remaining < 0) remaining = 0;
      _remainingMsByProp[name] = remaining;
    }
  }

  void _toggleExpand(String name) {
    setState(() {
      _expandedProps[name] = !(_expandedProps[name] ?? false);
    });
  }

  void _buyUpgrade(String propertyName, String upgradeName) {
    SocketService().buyUpgrade(propertyName, upgradeName);
  }

  String _intervalLabel() {
    final ms = _incomeIntervalMs;
    if (ms >= 3600000) {
      final hours = (ms / 3600000).round();
      return hours == 1 ? '1 hour' : '$hours hours';
    }
    final minutes = (ms / 60000).round();
    return minutes == 1 ? '1 minute' : '$minutes minutes';
  }

  String _formatTime(int ms) {
    if (ms <= 0) return '00:00:00';
    final totalSeconds = (ms / 1000).ceil();
    final hours = totalSeconds ~/ 3600;
    final minutes = (totalSeconds % 3600) ~/ 60;
    final seconds = totalSeconds % 60;
    return '${hours.toString().padLeft(2, '0')}:'
          '${minutes.toString().padLeft(2, '0')}:'
          '${seconds.toString().padLeft(2, '0')}';
  }

  List<Map> get _reminderChoices =>
      (SocketService().taxReminders['choices'] as List? ?? []).whereType<Map>().toList();

  String? get _reminderChoice =>
      (_stats['propertyTaxReminder'] ?? SocketService().taxReminders['default']) as String?;

  /// When this reminder arrives, in the player's own time zone. Null for "Off".
  String? _reminderTime(Map choice) {
    final offset = (choice['offsetMs'] as num?)?.toInt();
    final billAt = _nextTaxBillAt;
    if (offset == null || billAt == null) return null;
    return DateFormat('EEEE HH:mm').format(DateTime.fromMillisecondsSinceEpoch(billAt + offset));
  }

  void _chooseReminder() {
    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      shape: const RoundedRectangleBorder(
          borderRadius: BorderRadius.vertical(top: Radius.circular(20))),
      builder: (sheetContext) => SafeArea(
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const ListTile(
                title: Text('Property tax reminder', style: TextStyle(fontWeight: FontWeight.bold)),
                subtitle: Text('One phone notification a week, shown in your local time.'),
              ),
              for (final choice in _reminderChoices)
                ListTile(
                  title: Text(choice['label'] as String),
                  subtitle: _reminderTime(choice) == null ? null : Text(_reminderTime(choice)!),
                  trailing: choice['id'] == _reminderChoice
                      ? const Icon(Icons.check, color: Colors.green)
                      : null,
                  onTap: () {
                    Navigator.pop(sheetContext);
                    SocketService().setPropertyTaxReminder(choice['id'] as String);
                  },
                ),
            ],
          ),
        ),
      ),
    );
  }

  /// "Reminder: Saturday 21:00", tap to change.
  Widget _buildReminderRow() {
    final current = _reminderChoices.where((c) => c['id'] == _reminderChoice).firstOrNull;
    final text = current == null ? '' : (_reminderTime(current) ?? current['label'] as String);
    return InkWell(
      onTap: _chooseReminder,
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 8),
        child: Row(
          children: [
            const Icon(Icons.notifications_outlined, color: Colors.white70, size: 18),
            const SizedBox(width: 6),
            Expanded(
              child: Text('Reminder: $text', style: const TextStyle(fontSize: 14, color: Colors.white70)),
            ),
            const Text('Change', style: TextStyle(fontSize: 14, color: Colors.lightBlueAccent)),
          ],
        ),
      ),
    );
  }

  void _showFullImage(String imagePath) {
    showDialog(
      context: context,
      builder: (ctx) => Dialog(
        child: Image.asset(
          imagePath,
          fit: BoxFit.contain,
        ),
      ),
    );
  }

  @override
  void dispose() {
    _countdownTimer?.cancel();
    SocketService().statsNotifier.removeListener(_handleStats);
    SocketService().socket?.off('time', _handleTime);
    super.dispose();
  }

  void _handleTime(dynamic data) {
    if (data is String && mounted) setState(() => _time = data);
  }

  @override
  Widget build(BuildContext context) {
    final owned = List<String>.from(_stats['ownedProperties'] ?? []);
    final ownedUpgrades = Map<String, dynamic>.from(_stats['ownedUpgrades'] ?? {});
    final int balance = (_stats['balance'] as num?)?.toInt() ?? 0;
    final int? availableBalance = (_stats['availableBalance'] as num?)?.toInt();

    // Only honor availableBalance while a crime freeze is actually active.
    final freezeUntil = (_stats['crimeFreezeUntil'] as num?)?.toInt();
    final bool crimeFrozen = freezeUntil != null &&
        freezeUntil > SocketService().currentServerTime;

    final int available = (crimeFrozen && availableBalance != null)
        ? availableBalance
        : balance;

    final costs = SocketService().upgradeCosts;
    final boosts = SocketService().upgradeBoosts;

    return Scaffold(
      body: Column(
        children: [
          // ==================== GAME HEADER ====================
          // This screen is pushed on top of Businesses, so the menu button goes back.
          GameHeader(
            statsNotifier: SocketService().statsNotifier,
            time: _time,
            onMenuPressed: () => Navigator.pop(context),
          ),

          // Server-authoritative next tax bill countdown.
          // Resets only when the server sends a new nextPropertyTaxBillAt after billing.
          if (_nextTaxBillAt != null && owned.isNotEmpty)
            Card(
              color: Colors.blueGrey[900],
              margin: const EdgeInsets.fromLTRB(12, 12, 12, 0),
              child: Padding(
                padding: const EdgeInsets.all(12),
                child: Row(
                  children: [
                    const Icon(Icons.receipt_long, color: Colors.lightBlueAccent, size: 22),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          const Text(
                            'Next property tax bill',
                            style: TextStyle(fontSize: 14, color: Colors.white70),
                          ),
                          const SizedBox(height: 2),
                          Text(
                            _taxBillRemainingMs > 0
                                ? _formatTime(_taxBillRemainingMs)
                                : 'Billing in progress…',
                            style: const TextStyle(
                              fontSize: 18,
                              fontWeight: FontWeight.bold,
                              color: Colors.lightBlueAccent,
                            ),
                          ),
                          // Server-authoritative expected tax for the current period
                          // (only present after Advanced Bookkeeping is completed)
                          if (_stats['expectedCurrentPeriodTax'] != null) ...[
                            const SizedBox(height: 4),
                            Text(
                              'Expected tax this period: \$${NumberFormat('#,###').format((_stats['expectedCurrentPeriodTax'] as num).toInt())}',
                              style: const TextStyle(
                                fontSize: 14,
                                fontWeight: FontWeight.w600,
                                color: Colors.lightBlueAccent,
                              ),
                            ),
                          ],
                          if (_reminderChoices.isNotEmpty) _buildReminderRow(),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
                        ),
          // Server-authoritative income for the current tax period.
          // Shown only when the server sends the value (basic bookkeeping).
          if (_currentPeriodIncome != null && owned.isNotEmpty)
            Card(
              color: Colors.green[900],
              margin: const EdgeInsets.fromLTRB(12, 8, 12, 0),
              child: Padding(
                padding: const EdgeInsets.all(12),
                child: Row(
                  children: [
                    const Icon(Icons.account_balance_wallet, color: Colors.greenAccent, size: 22),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          const Text(
                            'Property income this tax period',
                            style: TextStyle(fontSize: 14, color: Colors.white70),
                          ),
                          const SizedBox(height: 2),
                          Text(
                            '\$${NumberFormat('#,###').format(_currentPeriodIncome)}',
                            style: const TextStyle(
                              fontSize: 18,
                              fontWeight: FontWeight.bold,
                              color: Colors.greenAccent,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ),
          if (_unpaidTax > 0)
            Card(
              color: Colors.red[900],
              margin: const EdgeInsets.all(12),
              child: Padding(
                padding: const EdgeInsets.all(12),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'Unpaid Property Tax: \$${NumberFormat('#,###').format(_unpaidTax)}',
                      style: const TextStyle(fontSize: 16, fontWeight: FontWeight.bold, color: Colors.white),
                    ),
                    const SizedBox(height: 6),
                    Text(
                      _isFrozen
                          ? 'Properties are frozen until tax is paid.'
                          : 'Pay before the deadline to avoid freeze.',
                      style: const TextStyle(color: Colors.white70),
                    ),
                    const SizedBox(height: 8),
                    ElevatedButton(
                      onPressed: () => SocketService().payPropertyTax(),
                      style: ElevatedButton.styleFrom(backgroundColor: Colors.white, foregroundColor: Colors.red[900]),
                      child: const Text('Pay Tax'),
                    ),
                  ],
                ),
              ),
            ),
          Expanded(
            child: ListView.builder(
              padding: const EdgeInsets.all(12),
              itemCount: SocketService().properties.length,
              itemBuilder: (context, index) {
                final prop = SocketService().properties[index];
                final name = prop['name'] as String;
                final cost = (prop['cost'] as num?)?.toInt() ?? 0;
                final baseIncome = (prop['income'] as num?)?.toInt() ?? 0;
                final desc = prop['description'] as String? ?? '';
                final isOwned = owned.contains(name);
                final nextPayout = _serverNextPayout(name);
                final remaining = _remainingMsByProp[name] ?? 0;
                final progress = _incomeIntervalMs > 0
                    ? (1.0 - (remaining / _incomeIntervalMs)).clamp(0.0, 1.0)
                    : 0.0;

                final propUpgrades = List<String>.from(ownedUpgrades[name] ?? []);
                final isFlashing = _flashing[name] == true;

                // Image path (matches old version)
                final imagePath = 'assets/$name.jpg';

                // Richer income text using server data
                int totalBoost = 0;
                for (final up in propUpgrades) {
                  totalBoost += boosts[up]?[name] ?? 0;
                }
                final money = NumberFormat('#,###');
                final intervalLabel = _intervalLabel();
                final incomeText = totalBoost > 0
                    ? '\$${money.format(baseIncome)} property + \$${money.format(totalBoost)} upgrades / $intervalLabel'
                    : '\$${money.format(nextPayout)} / $intervalLabel';

                return Card(
                  margin: const EdgeInsets.only(bottom: 12),
                  child: Padding(
                    padding: const EdgeInsets.all(12),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        // Image (tappable for full-size dialog)
                        GestureDetector(
                          onTap: () => _showFullImage(imagePath),
                          child: ClipRRect(
                            borderRadius: BorderRadius.circular(8),
                            child: Image.asset(
                              imagePath,
                              fit: BoxFit.cover,
                              width: double.infinity,
                              height: 180,
                              errorBuilder: (context, error, stackTrace) {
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
                        const SizedBox(height: 12),

                        Text(
                          name,
                          style: const TextStyle(fontSize: 18, fontWeight: FontWeight.bold),
                        ),
                        const SizedBox(height: 4),
                        Text(desc, style: const TextStyle(color: Colors.grey)),
                        const SizedBox(height: 8),

                        if (!isOwned)
                          Text('Cost: \$${money.format(cost)}'),

                        if (isOwned) ...[
                          Text(
                            'Next payout: $incomeText',
                            style: TextStyle(
                              fontWeight: FontWeight.bold,
                              color: isFlashing ? Colors.greenAccent : null,
                            ),
                          ),
                          if (isFlashing)
                            const Padding(
                              padding: EdgeInsets.only(top: 2),
                              child: Text(
                                'Estate bonus applied',
                                style: TextStyle(color: Colors.greenAccent, fontSize: 12),
                              ),
                            ),
                          const SizedBox(height: 6),
                          Row(
                            children: [
                              Expanded(
                                child: LinearProgressIndicator(
                                  value: _isFrozen ? 0 : progress,
                                  backgroundColor: Colors.grey[800],
                                  color: _isFrozen ? Colors.orange : Colors.green,
                                  minHeight: 8,
                                ),
                              ),
                              const SizedBox(width: 12),
                              SizedBox(
                                width: 70,
                                child: Text(
                                  _isFrozen ? 'Frozen' : _formatTime(remaining),
                                  style: TextStyle(
                                    color: _isFrozen ? Colors.orange : Colors.amber,
                                    fontSize: 14,
                                    fontWeight: FontWeight.bold,
                                  ),
                                  textAlign: TextAlign.right,
                                ),
                              ),
                            ],
                          ),
                          const SizedBox(height: 4),
                          if (_isFrozen)
                            Text(
                              'Resumes in ${_formatTime(remaining)} after tax paid',
                              style: const TextStyle(color: Colors.orange, fontSize: 12),
                            ),
                        ],

                        const SizedBox(height: 8),

                        if (!isOwned)
                          ElevatedButton(
                            onPressed: _isFrozen || available < cost
                                ? null
                                : () => SocketService().buyProperty(name),
                            child: const Text('Buy'),
                          ),

                        if (isOwned) ...[
                          TextButton(
                            onPressed: () => _toggleExpand(name),
                            child: Text(_expandedProps[name] == true ? 'Hide upgrades' : 'Show upgrades'),
                          ),
                          if (_expandedProps[name] == true)
                            ...upgrades.map((upgrade) {
                              final alreadyOwned = propUpgrades.contains(upgrade);
                              final upgradeCost = costs[upgrade]?[name] ?? 0;
                              final boost = boosts[upgrade]?[name] ?? 0;
                              return ListTile(
                                dense: true,
                                title: Text(upgrade),
                                subtitle: Text('+\$${money.format(boost)} / $intervalLabel'),
                                trailing: alreadyOwned
                                    ? const Icon(Icons.check, color: Colors.green)
                                    : ElevatedButton(
                                        onPressed: _isFrozen || available < upgradeCost
                                            ? null
                                            : () => _buyUpgrade(name, upgrade),
                                        child: Text('\$${money.format(upgradeCost)}'),
                                      ),
                              );
                            }),
                        ],
                      ],
                    ),
                  ),
                );
              },
            ),
          ),
        ],
      ),
    );
  }
}
