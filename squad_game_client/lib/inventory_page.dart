import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';
import 'socket_service.dart';
import 'ad_service.dart';
import 'status_app_bar.dart';
import 'dart:async';
import 'stolen_items.dart';
import 'armor_health.dart';
import 'armor_repair.dart';

// Grid inventory:
// - Tap an item to see its details.
// - Long-press an item (or use "Select to sell" in its details) to select it.
//   A quantity selector appears on the item's picture.
// - Several items can be selected at once; the Sell button appears while
//   anything is selected.
class InventoryPage extends StatefulWidget {
  final List<dynamic> initialInventory;
  final Map<String, dynamic> initialStats;
  final String initialTime;

  // True when shown as a tab inside another screen (the profile screen), which
  // already has its own header and background.
  final bool embedded;

  const InventoryPage({
    super.key,
    required this.initialInventory,
    required this.initialStats,
    required this.initialTime,
    this.embedded = false,
  });

  @override
  State<InventoryPage> createState() => _InventoryPageState();
}

class _InventoryPageState extends State<InventoryPage> with AutomaticKeepAliveClientMixin {
  // As a tab, keep the selected items while the player looks at another tab.
  @override
  bool get wantKeepAlive => widget.embedded;

  // Share of an item's cost shown as its sell value (the "safe" rate).
  static const double _displayRate = 0.6;

  late List<dynamic> _inventory;
  late Map<String, dynamic> _stats;
  late String _time;

  // groupKey -> grouped item (first item of the group plus 'quantity').
  late Map<String, Map<String, dynamic>> grouped;

  // groupKey -> how many of that item are selected for sale (always >= 1).
  final Map<String, int> _selected = {};

  // Sell ban countdown
  late int _sellBanEndTime;
  Timer? _banTimer;
  int _banRemainingSeconds = 0;

  // Watching an ad to shorten the sell ban
  bool _isWatchingAd = false;
  bool _isVerifyingAd = false;
  Timer? _verifyTimeout;

  bool get _adsSupported =>
      !kIsWeb && (defaultTargetPlatform == TargetPlatform.android || defaultTargetPlatform == TargetPlatform.iOS);

  @override
  void initState() {
    super.initState();
    _inventory = List.from(widget.initialInventory);
    _stats = Map.from(widget.initialStats);
    _time = widget.initialTime;
    _sellBanEndTime = _stats['sellBanEndTime'] ?? 0;
    _groupInventory();
    _startBanCountdown();

    SocketService().socket?.on('update-stats', _handleUpdateStats);
    SocketService().socket?.on('time', _handleUpdateTime);
    SocketService().socket?.on('sell-result', _handleSellResult);
    SocketService().socket?.on('use-epinephrine-result', _handleUseResult);
    SocketService().socket?.on('use-bpc157-result', _handleUseResult);
    SocketService().socket?.on('sell-ban-ad-authorized', _onBanAdAuthorized);
    SocketService().socket?.on('sell-ban-ad-result', _onBanAdResult);
  }

  @override
  void dispose() {
    SocketService().socket?.off('update-stats', _handleUpdateStats);
    SocketService().socket?.off('time', _handleUpdateTime);
    SocketService().socket?.off('sell-result', _handleSellResult);
    SocketService().socket?.off('use-epinephrine-result', _handleUseResult);
    SocketService().socket?.off('use-bpc157-result', _handleUseResult);
    SocketService().socket?.off('sell-ban-ad-authorized', _onBanAdAuthorized);
    SocketService().socket?.off('sell-ban-ad-result', _onBanAdResult);
    _banTimer?.cancel();
    _verifyTimeout?.cancel();
    super.dispose();
  }

  // ==================== SOCKET HANDLERS ====================

  void _handleUpdateStats(dynamic data) {
    if (data is Map<String, dynamic> && mounted) {
      setState(() {
        _stats = {..._stats, ...data};
        _inventory = List.from(data['inventory'] ?? _inventory);
        _sellBanEndTime = data['sellBanEndTime'] ?? _sellBanEndTime;
        _groupInventory();
        _keepValidSelections();
        _startBanCountdown();
      });
    }
  }

  void _handleUpdateTime(dynamic data) {
    if (data is String && mounted) {
      setState(() => _time = data);
    }
  }

  // Only refused sales need a message. A completed sale shows in the balance and
  // inventory, and a sale with no buyer shows the customer countdown.
  void _handleSellResult(dynamic data) {
    if (data is! Map || !mounted) return;
    if (data['success'] == true || data['noBuyer'] == true) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(data['message'] ?? 'Could not complete the sale. Please try again.'),
        backgroundColor: Colors.red,
      ),
    );
  }

  // ==================== SELL BAN ====================

  void _startBanCountdown() {
    _banTimer?.cancel();

    final now = SocketService().currentServerTime;
    _banRemainingSeconds = ((_sellBanEndTime - now) / 1000).ceil().clamp(0, 999999);

    if (_banRemainingSeconds > 0) {
      _banTimer = Timer.periodic(const Duration(seconds: 1), (timer) {
        if (!mounted) {
          timer.cancel();
          return;
        }
        setState(() {
          _banRemainingSeconds--;
          if (_banRemainingSeconds <= 0) {
            timer.cancel();
            _sellBanEndTime = 0;
          }
        });
      });
    }
  }

  bool get _isBanned => _banRemainingSeconds > 0;

  String _formatBanTime(int seconds) {
    final hours = seconds ~/ 3600;
    final mins = (seconds % 3600) ~/ 60;
    final secs = seconds % 60;
    return '${hours.toString().padLeft(2, '0')}:${mins.toString().padLeft(2, '0')}:${secs.toString().padLeft(2, '0')}';
  }

  // ==================== WATCH AD TO SHORTEN SELL BAN ====================
  // 1) ask the server for an ad session, 2) show the ad tagged with that session,
  // 3) Google confirms the ad to the server, which sends the result back here.
  // Each ad takes 2 hours off; there is no limit on ads per ban.
  void _watchAdForBan() {
    if (_isWatchingAd || _isVerifyingAd) return;
    setState(() => _isWatchingAd = true);
    SocketService().socket?.emit('sell-ban-ad-start');
  }

  void _onBanAdAuthorized(dynamic data) {
    if (!mounted) return;
    final String? sessionId = (data is Map) ? data['customData']?.toString() : null;
    // Testing only: the server says it will accept the app's own report.
    final bool allowUnverified = (data is Map) && data['allowUnverified'] == true;
    if (sessionId == null || sessionId.isEmpty) {
      setState(() => _isWatchingAd = false);
      return;
    }

    bool earned = false;
    AdService.showRewardedAd(
      context: context,
      ssvCustomData: sessionId,
      onAdWatched: () => earned = true,
      onAdClosed: () {
        if (!mounted) return;
        if (!earned) {
          setState(() => _isWatchingAd = false);
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(content: Text('The ad must be watched to the end to find customers sooner.')),
          );
          return;
        }
        // Testing mode: report the finished ad ourselves (the server refuses this in production).
        if (allowUnverified) {
          SocketService().socket?.emit('sell-ban-ad-unverified-complete', {'customData': sessionId});
        }
        // Wait for the server's verdict (it arrives once Google confirms).
        setState(() => _isVerifyingAd = true);
        _verifyTimeout?.cancel();
        _verifyTimeout = Timer(const Duration(seconds: 60), () {
          if (!mounted || !_isVerifyingAd) return;
          setState(() {
            _isVerifyingAd = false;
            _isWatchingAd = false;
          });
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(
              content: Text('Ad verification is taking longer than usual. Your customer search will update once it is confirmed.'),
            ),
          );
        });
      },
      onAdFailed: () {
        if (!mounted) return;
        setState(() => _isWatchingAd = false);
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Ad could not be shown. Please try again.')),
        );
      },
    );
  }

  void _onBanAdResult(dynamic data) {
    if (data is! Map || !mounted) return;
    _verifyTimeout?.cancel();
    setState(() {
      _isWatchingAd = false;
      _isVerifyingAd = false;
    });
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(data['message']?.toString() ?? ''),
        backgroundColor: data['success'] == true ? Colors.green[700] : Colors.red[700],
      ),
    );
  }

  Widget _buildBanAdButton() {
    if (_isVerifyingAd) {
      return const Row(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          SizedBox(
            height: 20,
            width: 20,
            child: CircularProgressIndicator(color: Colors.purple, strokeWidth: 2.5),
          ),
          SizedBox(width: 10),
          Text('Verifying your ad...', style: TextStyle(fontSize: 15)),
        ],
      );
    }

    if (!_adsSupported) {
      return Text(
        'Watching an ad to shorten this is available in the mobile app.',
        textAlign: TextAlign.center,
        style: TextStyle(fontSize: 13, color: Colors.grey[700], fontStyle: FontStyle.italic),
      );
    }

    return ValueListenableBuilder<bool>(
      valueListenable: AdService.adReadyNotifier,
      builder: (context, isAdReady, _) {
        final bool canWatch = isAdReady && !_isWatchingAd;
        return SizedBox(
          width: double.infinity,
          child: ElevatedButton(
            onPressed: canWatch ? _watchAdForBan : null,
            style: ElevatedButton.styleFrom(
              backgroundColor: Colors.purple,
              disabledBackgroundColor: Colors.grey[500],
              padding: const EdgeInsets.symmetric(vertical: 14),
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
            ),
            child: _isWatchingAd
                ? const SizedBox(
                    height: 22,
                    width: 22,
                    child: CircularProgressIndicator(color: Colors.white, strokeWidth: 2.5),
                  )
                : Text(
                    isAdReady ? '🎬 Watch Ad: −2 Hours' : 'Loading Ad...',
                    style: const TextStyle(fontSize: 17, color: Colors.white),
                  ),
          ),
        );
      },
    );
  }

  // ==================== GROUPING ====================

  static const String _epinephrine = 'Epinephrine solution';
  static const String _bpc157 = 'BPC-157';

  // Items whose quality matters: each quality has its own square and picture.
  bool _hasQualities(dynamic name) => name == _epinephrine || name == _bpc157;

  String _groupKeyFor(dynamic item) {
    final name = item['name'] as String;
    if (_hasQualities(name)) return '$name-Q${item['quality'] ?? 1}';
    // Armor with different Armor Health gets its own square, so the player can
    // pick which one to equip, repair or sell.
    if (isArmorItem(item)) return '$name-H${armorHealthOf(item)}';
    return name;
  }

  void _groupInventory() {
    grouped = {};
    for (var item in _inventory) {
      final groupKey = _groupKeyFor(item);
      if (grouped.containsKey(groupKey)) {
        grouped[groupKey]!['quantity'] += 1;
      } else {
        grouped[groupKey] = {
          ...item,
          'quantity': 1,
          'groupKey': groupKey,
        };
      }
    }
  }

  // After the inventory changes, keep selections that still exist and never
  // select more than the player now owns.
  void _keepValidSelections() {
    _selected.removeWhere((key, _) => !grouped.containsKey(key));
    _selected.updateAll((key, qty) {
      final owned = grouped[key]!['quantity'] as int;
      return qty.clamp(1, owned);
    });
  }

  // ==================== SELECTION ====================

  // Full (100%) price of an item. Consumables are priced by quality, and worn
  // armor is worth less.
  int _basePrice(Map<String, dynamic> item) {
    final byQuality = SocketService().consumablePrices[item['name']];
    final price = byQuality is Map ? byQuality['${item['quality'] ?? 1}'] : item['cost'];
    return armorValue(item, (price as num?)?.toInt() ?? 0);
  }

  int _unitSellValue(Map<String, dynamic> item) {
    return (_basePrice(item) * _displayRate).floor();
  }

  int get _totalSellValue {
    int total = 0;
    _selected.forEach((key, qty) {
      final item = grouped[key];
      if (item != null) total += qty * _unitSellValue(item);
    });
    return total;
  }

  int get _selectedItemCount => _selected.values.fold(0, (sum, q) => sum + q);

  void _toggleSelection(String key) {
    if (_isBanned) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text('You are looking for new customers. ${_formatBanTime(_banRemainingSeconds)} left.'),
          backgroundColor: Colors.red,
        ),
      );
      return;
    }
    setState(() {
      if (_selected.containsKey(key)) {
        _selected.remove(key);
      } else {
        _selected[key] = 1;
      }
    });
  }

  void _changeQuantity(String key, int delta) {
    final owned = grouped[key]?['quantity'] as int? ?? 0;
    final current = _selected[key] ?? 0;
    final next = current + delta;
    if (next < 1 || next > owned) return;
    setState(() => _selected[key] = next);
  }

  // ==================== SELLING ====================

  void _sellItems() {
    // Send the player's actual inventory items (first N of each selected group).
    final List<Map<String, dynamic>> toSell = [];
    _selected.forEach((key, qty) {
      final matches = _inventory.where((i) => _groupKeyFor(i) == key).take(qty);
      for (final item in matches) {
        toSell.add(Map<String, dynamic>.from(item as Map));
      }
    });

    if (toSell.isEmpty) return;

    showDialog(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Choose Your Price'),
        content: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const Text(
                'The more you ask for, the harder it is to find a buyer. '
                'If nobody buys, you keep your items but need time to find new customers before you can sell again.',
              ),
              const SizedBox(height: 16),
              for (final option in _sellOptions) ...[
                _sellOptionButton(ctx, toSell, option),
                const SizedBox(height: 10),
              ],
            ],
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Cancel'),
          ),
        ],
      ),
    );
  }

  // The prices a player can ask for. The chances and bans are decided by the
  // server: keep these texts in step with SELL_RATES in sell.js.
  static const List<({int rate, String risk, String detail, Color color})> _sellOptions = [
    (rate: 60, risk: 'Safe', detail: 'Buyer guaranteed', color: Color(0xFF2E7D32)),
    (rate: 80, risk: 'Medium Risk', detail: '55% chance of no buyer\n3 hours to find new customers', color: Color(0xFFB45309)),
    (rate: 100, risk: 'High Risk', detail: '88% chance of no buyer\n8 hours to find new customers', color: Color(0xFFB71C1C)),
  ];

  // What the items pay at this rate, rounded down per item like the server does.
  int _saleValue(List<Map<String, dynamic>> toSell, int rate) {
    int total = 0;
    for (final item in toSell) {
      final cost = _basePrice(item);
      total += (cost * (rate / 100)).floor();
    }
    return total;
  }

  String _formatMoney(int amount) =>
      '\$${amount.toString().replaceAllMapped(RegExp(r'\B(?=(\d{3})+(?!\d))'), (_) => ',')}';

  Widget _sellOptionButton(
    BuildContext ctx,
    List<Map<String, dynamic>> toSell,
    ({int rate, String risk, String detail, Color color}) option,
  ) {
    return ElevatedButton(
      style: ElevatedButton.styleFrom(
        backgroundColor: option.color,
        foregroundColor: Colors.white,
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
      ),
      onPressed: () => _confirmSell(ctx, toSell, option.rate),
      child: Column(
        children: [
          Text(
            _formatMoney(_saleValue(toSell, option.rate)),
            style: const TextStyle(fontSize: 22, fontWeight: FontWeight.bold),
          ),
          const SizedBox(height: 2),
          Text(option.risk, style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600)),
          Text(option.detail, textAlign: TextAlign.center, style: const TextStyle(fontSize: 12)),
        ],
      ),
    );
  }

  void _confirmSell(BuildContext ctx, List<Map<String, dynamic>> toSell, int rate) {
    Navigator.pop(ctx);

    SocketService().sellItems(toSell, _saleValue(toSell, rate), rate);

    setState(() => _selected.clear());
  }

  // ==================== ITEM PICTURES ====================

  String _imagePathFor(Map<String, dynamic> item) {
    final name = item['name'] as String? ?? '';
    if (name == _epinephrine) return 'assets/epinephrine_${item['quality'] ?? 1}.png';
    if (name == _bpc157) return 'assets/bpc157_${item['quality'] ?? 1}.png';
    return 'assets/$name.jpg';
  }

  String? _placeholderFor(Map<String, dynamic> item) {
    switch (item['type']) {
      case 'weapon':
        return 'assets/weapon-empty.jpg';
      case 'armor':
        return 'assets/armor-empty.jpg';
      case 'footwear':
        return 'assets/boots-empty.jpg';
      case 'headwear':
        return 'assets/helmet-empty.jpg';
      default:
        return null;
    }
  }

  Widget _itemImage(Map<String, dynamic> item) {
    final placeholder = _placeholderFor(item);
    Widget fallback() => placeholder != null
        ? Image.asset(placeholder, fit: BoxFit.contain,
            errorBuilder: (_, _, _) => const Center(child: Icon(Icons.inventory_2, color: Colors.white54, size: 36)))
        : const Center(child: Icon(Icons.inventory_2, color: Colors.white54, size: 36));

    return Image.asset(
      _imagePathFor(item),
      fit: BoxFit.contain,
      errorBuilder: (_, _, _) => fallback(),
    );
  }

  String _displayName(Map<String, dynamic> item) {
    final name = item['name'] as String? ?? 'Unknown';
    if (_hasQualities(name)) return '$name (Q${item['quality'] ?? 1})';
    return name;
  }

  bool _isFrozen(Map<String, dynamic> item) => isRecentlyStolen(item);

  // ==================== ITEM DETAILS ====================

  void _showItemInfo(String key) {
    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(16)),
      ),
      builder: (sheetContext) {
        final item = grouped[key];
        if (item == null) return const SizedBox.shrink();
        final quantity = item['quantity'] as int;
        final description = item['description'] as String? ?? 'No description';
        final isSelected = _selected.containsKey(key);

        final stats = <MapEntry<String, String>>[
          MapEntry('Owned', 'x$quantity'),
          if (item['type'] != null) MapEntry('Type', _capitalize(item['type'].toString())),
          if (item['power'] != null) MapEntry('Power', '${item['power']}'),
          if (item['defense'] != null) MapEntry('Defense', '${item['defense']}'),
          if (item['quality'] != null) MapEntry('Quality', '${item['quality']}'),
          if (isArmorItem(item)) MapEntry('Armor Health', '${armorHealthOf(item)}/$maxArmorHealth'),
          MapEntry('Sell value (60%)', '\$${_unitSellValue(item)} each'),
        ];

        return ConstrainedBox(
          constraints: BoxConstraints(maxHeight: MediaQuery.of(sheetContext).size.height * 0.85),
          child: SingleChildScrollView(
            padding: const EdgeInsets.fromLTRB(20, 12, 20, 24),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Center(
                  child: Container(
                    width: 40,
                    height: 4,
                    decoration: BoxDecoration(color: Colors.grey[400], borderRadius: BorderRadius.circular(2)),
                  ),
                ),
                const SizedBox(height: 16),
                Container(
                  height: 160,
                  decoration: BoxDecoration(
                    color: Colors.grey[900],
                    borderRadius: BorderRadius.circular(12),
                  ),
                  padding: const EdgeInsets.all(8),
                  child: _itemImage(item),
                ),
                const SizedBox(height: 16),
                Text(
                  _displayName(item),
                  style: const TextStyle(fontSize: 22, fontWeight: FontWeight.bold),
                  textAlign: TextAlign.center,
                ),
                const SizedBox(height: 12),
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  alignment: WrapAlignment.center,
                  children: stats
                      .map((s) => Chip(
                            label: Text('${s.key}: ${s.value}', style: const TextStyle(fontSize: 13)),
                            visualDensity: VisualDensity.compact,
                          ))
                      .toList(),
                ),
                if (_isFrozen(item)) ...[
                  const SizedBox(height: 8),
                  const Row(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      Icon(Icons.lock_clock, size: 18, color: Colors.orange),
                      SizedBox(width: 6),
                      Text('Recently stolen — cannot be used or sold yet', style: TextStyle(color: Colors.orange)),
                    ],
                  ),
                ],
                const SizedBox(height: 16),
                Text(description, style: TextStyle(fontSize: 14, color: Colors.grey[700])),
                const SizedBox(height: 20),
                if (ArmorRepairSection.isAvailable(item, (_stats['skill'] as num?)?.toInt() ?? 0)) ...[
                  ArmorRepairSection(
                    item: Map<String, dynamic>.from(_inventory.firstWhere((i) => _groupKeyFor(i) == key) as Map),
                    onRepaired: (message) {
                      Navigator.pop(sheetContext);
                      ScaffoldMessenger.of(context).showSnackBar(
                        SnackBar(content: Text(message), backgroundColor: Colors.green[700]),
                      );
                    },
                  ),
                  const SizedBox(height: 12),
                ],
                Row(
                  children: [
                    if (_isEquippable(item)) ...[
                      Expanded(
                        child: ElevatedButton.icon(
                          onPressed: () {
                            Navigator.pop(sheetContext);
                            _equipItem(key);
                          },
                          icon: const Icon(Icons.shield_outlined),
                          label: const Text('Equip'),
                          style: ElevatedButton.styleFrom(
                            backgroundColor: Colors.green[700],
                            foregroundColor: Colors.white,
                            padding: const EdgeInsets.symmetric(vertical: 14),
                          ),
                        ),
                      ),
                      const SizedBox(width: 12),
                    ],
                    if (_useChance(item) != null) ...[
                      Expanded(
                        child: ElevatedButton.icon(
                          onPressed: _isFrozen(item) || _effectActive(item)
                              ? null
                              : () {
                                  Navigator.pop(sheetContext);
                                  _confirmUse(item);
                                },
                          icon: Icon(item['name'] == _bpc157 ? Icons.favorite : Icons.bolt),
                          label: Text(_effectActive(item) ? 'Already active' : 'Use'),
                          style: ElevatedButton.styleFrom(
                            backgroundColor: Colors.green[700],
                            foregroundColor: Colors.white,
                            padding: const EdgeInsets.symmetric(vertical: 14),
                          ),
                        ),
                      ),
                      const SizedBox(width: 12),
                    ],
                    Expanded(
                      child: ElevatedButton.icon(
                        onPressed: _isBanned
                            ? null
                            : () {
                                Navigator.pop(sheetContext);
                                _toggleSelection(key);
                              },
                        icon: Icon(isSelected ? Icons.remove_shopping_cart : Icons.sell),
                        label: Text(_isBanned
                            ? 'Finding customers'
                            : isSelected
                                ? 'Remove from sale'
                                : 'Select to sell'),
                        style: ElevatedButton.styleFrom(
                          backgroundColor: isSelected ? Colors.grey[700] : Colors.red,
                          foregroundColor: Colors.white,
                          padding: const EdgeInsets.symmetric(vertical: 14),
                        ),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
        );
      },
    );
  }

  String _capitalize(String s) => s.isEmpty ? s : s[0].toUpperCase() + s.substring(1);

  // ==================== USING EPINEPHRINE AND BPC-157 ====================

  // Chances and effects of this item, from the server.
  Map<String, dynamic> _useRules(Map<String, dynamic> item) => switch (item['name']) {
        _epinephrine => SocketService().epinephrineUse,
        _bpc157 => SocketService().bpc157Use,
        _ => const {},
      };

  // Chance (0-1) that using this item works, or null if it can't be used.
  double? _useChance(Map<String, dynamic> item) {
    final chances = _useRules(item)['successChance'];
    final chance = chances is Map ? (chances['${item['quality'] ?? 1}'] as num?)?.toDouble() : null;
    if (chance != null && _stats['reliableItemUse'] == true) return SocketService().reliableUseChance ?? chance;
    return chance;
  }

  // Whether an earlier one is still working.
  bool _effectActive(Map<String, dynamic> item) {
    final field = item['name'] == _bpc157 ? 'maxHealthBoostEndTime' : 'enhancedStaminaEndTime';
    return ((_stats[field] as num?)?.toInt() ?? 0) > SocketService().currentServerTime;
  }

  void _confirmUse(Map<String, dynamic> item) {
    final chance = _useChance(item);
    if (chance == null) return;
    final bool isBpc157 = item['name'] == _bpc157;
    final rules = _useRules(item);
    final int success = (chance * 100).round();
    final int damage = (rules['failDamage'] as num).toInt();
    final int health = (_stats['health'] as num?)?.toInt() ?? 100;

    showDialog(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(isBpc157 ? 'Use BPC-157?' : 'Use epinephrine?'),
        content: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(isBpc157
                  ? '$success% chance: +${rules['maxHealthBoost']} max health for ${rules['boostMinutes']} minutes.'
                  : '$success% chance: Enhanced Stamina for ${rules['buffMinutes']} minutes '
                      '(operation cooldowns are 3 seconds shorter).'),
              const SizedBox(height: 10),
              Text("${100 - success}% chance: a bad reaction costs you $damage health. Armor doesn't help."),
              const SizedBox(height: 10),
              const Text('It is used up either way.'),
              if (health <= damage) ...[
                const SizedBox(height: 14),
                Text(
                  'You only have $health health. A bad reaction will kill you!',
                  style: const TextStyle(color: Colors.red, fontWeight: FontWeight.bold),
                ),
              ],
            ],
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Cancel'),
          ),
          ElevatedButton(
            onPressed: () {
              Navigator.pop(ctx);
              final int quality = (item['quality'] as num?)?.toInt() ?? 1;
              isBpc157 ? SocketService().useBpc157(quality) : SocketService().useEpinephrine(quality);
            },
            style: ElevatedButton.styleFrom(
              backgroundColor: health <= damage ? Colors.red : Colors.green[700],
              foregroundColor: Colors.white,
            ),
            child: const Text('Use'),
          ),
        ],
      ),
    );
  }

  void _handleUseResult(dynamic data) {
    if (data is! Map || !mounted) return;
    if (data['died'] == true) {
      // Close this page so the death screen behind it shows.
      Navigator.of(context).popUntil((route) => route.isFirst);
      return;
    }
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(data['message']?.toString() ?? ''),
        backgroundColor: data['success'] == true ? Colors.green[700] : Colors.red,
      ),
    );
  }

  // ==================== EQUIPPING ====================

  // Item types that go in an equipment slot (the slot has the same name).
  static const Set<String> _equipSlots = {'weapon', 'armor', 'headwear', 'footwear'};

  bool _isEquippable(Map<String, dynamic> item) => _equipSlots.contains(item['type']);

  String _slotLabel(String slot) {
    switch (slot) {
      case 'weapon':
        return 'weapon';
      case 'armor':
        return 'body armor';
      case 'headwear':
        return 'headwear';
      case 'footwear':
        return 'footwear';
      default:
        return slot;
    }
  }

  // What the player currently wears in a slot (latest stats from the server).
  Map<String, dynamic>? _equippedIn(String slot) {
    final latest = SocketService().statsNotifier.value;
    final equipped = latest.containsKey(slot) ? latest[slot] : _stats[slot];
    return equipped is Map ? Map<String, dynamic>.from(equipped) : null;
  }

  void _equipItem(String key) {
    final grouped0 = grouped[key];
    if (grouped0 == null) return;
    final slot = grouped0['type'] as String;

    // Equip one of the player's actual items (not the grouped copy).
    // Prefer a copy that wasn't just stolen.
    final copies = _inventory.where((i) => _groupKeyFor(i) == key).cast<Map>().toList();
    if (copies.isEmpty) return;
    final match = copies.firstWhere((i) => !isRecentlyStolen(i), orElse: () => copies.first);
    if (blockedAsRecentlyStolen(context, match)) return;
    final newItem = Map<String, dynamic>.from(match);

    final current = _equippedIn(slot);
    if (current == null) {
      _sendEquip(slot, newItem);
      return;
    }

    showDialog(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text('Replace your ${_slotLabel(slot)}?'),
        content: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              _equipCompareCard('Currently equipped', current, Colors.grey[700]!),
              const Padding(
                padding: EdgeInsets.symmetric(vertical: 8),
                child: Icon(Icons.arrow_downward, color: Colors.grey),
              ),
              _equipCompareCard('New', newItem, Colors.green[700]!),
              const SizedBox(height: 12),
              Text(
                '${current['name']} will go back to your inventory.',
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 13, color: Colors.grey[700]),
              ),
            ],
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Cancel'),
          ),
          ElevatedButton(
            onPressed: () {
              Navigator.pop(ctx);
              _sendEquip(slot, newItem);
            },
            style: ElevatedButton.styleFrom(
              backgroundColor: Colors.green[700],
              foregroundColor: Colors.white,
            ),
            child: const Text('Equip'),
          ),
        ],
      ),
    );
  }

  void _sendEquip(String slot, Map<String, dynamic> item) {
    SocketService().equipArmor(slot, item);
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text('Equipped ${item['name']}.'),
        backgroundColor: Colors.green[700],
      ),
    );
  }

  // One row in the replace dialog: picture, name and its main stat.
  Widget _equipCompareCard(String label, Map<String, dynamic> item, Color labelColor) {
    final stat = item['power'] != null
        ? 'Power ${item['power']}'
        : item['defense'] != null
            ? 'Defense ${item['defense']}'
            : '';
    return Container(
      padding: const EdgeInsets.all(8),
      decoration: BoxDecoration(
        border: Border.all(color: Colors.grey[300]!),
        borderRadius: BorderRadius.circular(10),
      ),
      child: Row(
        children: [
          Container(
            width: 72,
            height: 56,
            padding: const EdgeInsets.all(4),
            decoration: BoxDecoration(
              color: Colors.grey[900],
              borderRadius: BorderRadius.circular(8),
            ),
            child: _itemImage(item),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(label, style: TextStyle(fontSize: 12, color: labelColor, fontWeight: FontWeight.w600)),
                Text(
                  item['name']?.toString() ?? 'Unknown',
                  style: const TextStyle(fontSize: 15, fontWeight: FontWeight.bold),
                ),
                if (stat.isNotEmpty) Text(stat, style: const TextStyle(fontSize: 13)),
                if (isArmorItem(item))
                  Text(armorHealthText(item), style: TextStyle(fontSize: 12, color: Colors.grey[600])),
              ],
            ),
          ),
        ],
      ),
    );
  }

  // ==================== GRID TILE ====================

  Widget _buildTile(String key, Map<String, dynamic> item) {
    final quantity = item['quantity'] as int;
    final selectedQty = _selected[key];
    final isSelected = selectedQty != null;

    return Material(
      color: Colors.grey[900],
      borderRadius: BorderRadius.circular(12),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: () => _showItemInfo(key),
        onLongPress: () => _toggleSelection(key),
        child: AnimatedContainer(
          duration: const Duration(milliseconds: 150),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(12),
            border: Border.all(
              color: isSelected ? Colors.orangeAccent : Colors.white12,
              width: isSelected ? 3 : 1,
            ),
          ),
          child: Stack(
            children: [
              // Picture
              Positioned.fill(
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(6, 6, 6, 30),
                  child: _itemImage(item),
                ),
              ),

              // Owned quantity
              if (quantity > 1)
                Positioned(
                  top: 4,
                  right: 4,
                  child: _badge('x$quantity', Colors.black87),
                ),

              // Armor Health, once it is worn
              if (isArmorItem(item) && armorHealthOf(item) < maxArmorHealth)
                Positioned(
                  top: quantity > 1 ? 26 : 4,
                  right: 4,
                  child: _badge('${armorHealthOf(item)}/$maxArmorHealth', Colors.black87),
                ),

              // Selected tick
              if (isSelected)
                const Positioned(
                  top: 4,
                  left: 4,
                  child: CircleAvatar(
                    radius: 11,
                    backgroundColor: Colors.orangeAccent,
                    child: Icon(Icons.check, size: 15, color: Colors.black),
                  ),
                )
              else if (_isFrozen(item))
                const Positioned(
                  top: 4,
                  left: 4,
                  child: Icon(Icons.lock_clock, size: 18, color: Colors.orange),
                ),

              // Bottom strip: name, or the quantity selector when selected
              Positioned(
                left: 0,
                right: 0,
                bottom: 0,
                child: isSelected
                    ? _quantitySelector(key, selectedQty, quantity)
                    : Container(
                        color: Colors.black54,
                        padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 6),
                        child: Text(
                          _displayName(item),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          textAlign: TextAlign.center,
                          style: const TextStyle(color: Colors.white, fontSize: 11, fontWeight: FontWeight.w600),
                        ),
                      ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _badge(String text, Color color) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
      decoration: BoxDecoration(color: color, borderRadius: BorderRadius.circular(8)),
      child: Text(text, style: const TextStyle(color: Colors.white, fontSize: 11, fontWeight: FontWeight.bold)),
    );
  }

  // − n/owned + on the item's picture. Its own taps don't open the details.
  Widget _quantitySelector(String key, int selectedQty, int owned) {
    Widget button(IconData icon, bool enabled, VoidCallback onTap) {
      return GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: enabled ? onTap : () {},
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 4),
          child: Icon(icon, size: 18, color: enabled ? Colors.white : Colors.white24),
        ),
      );
    }

    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: () {}, // swallow taps between the buttons
      child: Container(
        color: Colors.orangeAccent.withValues(alpha: 0.9),
        child: Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            button(Icons.remove, selectedQty > 1, () => _changeQuantity(key, -1)),
            Flexible(
              child: Text(
                owned > 1 ? '$selectedQty/$owned' : '$selectedQty',
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(color: Colors.black, fontSize: 13, fontWeight: FontWeight.bold),
              ),
            ),
            button(Icons.add, selectedQty < owned, () => _changeQuantity(key, 1)),
          ],
        ),
      ),
    );
  }

  // ==================== BOTTOM BAR ====================

  Widget _buildBottomBar() {
    if (_isBanned) {
      return Container(
        width: double.infinity,
        padding: const EdgeInsets.all(16),
        color: Colors.grey[200],
        child: SafeArea(
          top: false,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(
                'Finding new customers: ${_formatBanTime(_banRemainingSeconds)} left',
                textAlign: TextAlign.center,
                style: const TextStyle(fontSize: 18, fontWeight: FontWeight.bold, color: Colors.red),
              ),
              const SizedBox(height: 12),
              _buildBanAdButton(),
            ],
          ),
        ),
      );
    }

    if (_selected.isEmpty) return const SizedBox.shrink();

    final count = _selectedItemCount;
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 16),
      decoration: BoxDecoration(
        color: Colors.grey[200],
        boxShadow: const [BoxShadow(color: Colors.black26, blurRadius: 6, offset: Offset(0, -2))],
      ),
      child: SafeArea(
        top: false,
        child: Row(
          children: [
            Expanded(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    '$count item${count == 1 ? '' : 's'} selected',
                    style: TextStyle(fontSize: 13, color: Colors.grey[700]),
                  ),
                  Text(
                    'Sell value: \$$_totalSellValue',
                    style: const TextStyle(fontSize: 18, fontWeight: FontWeight.bold),
                  ),
                ],
              ),
            ),
            TextButton(
              onPressed: () => setState(() => _selected.clear()),
              child: const Text('Clear'),
            ),
            const SizedBox(width: 4),
            ElevatedButton.icon(
              onPressed: _sellItems,
              icon: const Icon(Icons.sell),
              label: const Text('SELL'),
              style: ElevatedButton.styleFrom(
                backgroundColor: Colors.red,
                foregroundColor: Colors.white,
                padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 12),
              ),
            ),
          ],
        ),
      ),
    );
  }

  // ==================== BUILD ====================

  @override
  Widget build(BuildContext context) {
    super.build(context);

    if (widget.embedded) return _buildContent();

    return Scaffold(
      appBar: StatusAppBar(
        title: 'Inventory',
        statsNotifier: SocketService().statsNotifier,
        time: _time,
        onMenuPressed: () => Navigator.pop(context),
      ),
      // Same background as the operations screen.
      body: Container(
        decoration: const BoxDecoration(
          image: DecorationImage(
            image: AssetImage('assets/background.jpg'),
            fit: BoxFit.cover,
          ),
        ),
        child: _buildContent(),
      ),
    );
  }

  // Heading, item grid and bottom bar.
  Widget _buildContent() {
    final keys = grouped.keys.toList();

    return Column(
      children: [
        // Heading, styled like the operations screen's.
        Container(
          width: double.infinity,
          padding: const EdgeInsets.fromLTRB(14, 20, 14, 10),
          child: Column(
            children: [
              Text(
                'Inventory',
                textAlign: TextAlign.center,
                style: GoogleFonts.bebasNeue(
                  fontSize: 38,
                  fontWeight: FontWeight.bold,
                  color: const Color.fromARGB(211, 255, 255, 255),
                  letterSpacing: 1.8,
                ),
              ),
              if (grouped.isNotEmpty)
                const Text(
                  'Tap an item for details · Long-press to select items to sell',
                  textAlign: TextAlign.center,
                  style: TextStyle(fontSize: 12, color: Colors.white70),
                ),
            ],
          ),
        ),
        Expanded(
          child: Container(
            color: Colors.black.withValues(alpha: 0.25),
            child: Column(
              children: [
                Expanded(
                  child: grouped.isEmpty
                      ? const Center(
                          child: Text(
                            'Your inventory is empty.',
                            style: TextStyle(color: Colors.white70, fontSize: 16),
                          ),
                        )
                      : GridView.builder(
                          padding: const EdgeInsets.all(12),
                          gridDelegate: const SliverGridDelegateWithMaxCrossAxisExtent(
                            maxCrossAxisExtent: 130,
                            mainAxisSpacing: 10,
                            crossAxisSpacing: 10,
                            childAspectRatio: 1,
                          ),
                          itemCount: keys.length,
                          itemBuilder: (context, index) => _buildTile(keys[index], grouped[keys[index]]!),
                        ),
                ),
              ],
            ),
          ),
        ),
        AnimatedSize(
          duration: const Duration(milliseconds: 200),
          child: _buildBottomBar(),
        ),
      ],
    );
  }
}
