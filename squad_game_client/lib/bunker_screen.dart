import 'dart:async';
import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:intl/intl.dart';
import 'armor_health.dart';
import 'game_header.dart';
import 'socket_service.dart';
import 'stolen_items.dart';

// The server (bunker.js) checks and charges everything: keep these in step with it.
const int _bunkerCost = 120000;
const int _maxBalance = 100000; // before any limit upgrades
const int _limitCost = 120000;
const int _limitStep = 100000;
const int _maxLimitUpgrades = 4;
const int _slotCost = 100000;
const int _maxSlots = 12;
const Set<String> _storableTypes = {'weapon', 'headwear', 'armor', 'footwear'};

String _money(num amount) => '\$${NumberFormat('#,###').format(amount)}';

// Bunker screen (side menu → Bunker). Money and items in the bunker survive the
// player's death. Before it is set up, only the button to set it up is shown.
class BunkerScreen extends StatefulWidget {
  final String time;
  final VoidCallback onMenuPressed;

  const BunkerScreen({
    super.key,
    required this.time,
    required this.onMenuPressed,
  });

  @override
  State<BunkerScreen> createState() => _BunkerScreenState();
}

class _BunkerScreenState extends State<BunkerScreen> {
  bool _busy = false;
  Timer? _busyTimeout; // no answer, e.g. because the connection was lost

  @override
  void initState() {
    super.initState();
    SocketService().socket?.on('bunker-result', _onResult);
  }

  @override
  void dispose() {
    _busyTimeout?.cancel();
    SocketService().socket?.off('bunker-result', _onResult);
    super.dispose();
  }

  void _onResult(dynamic data) {
    if (!mounted || data is! Map) return;
    _busyTimeout?.cancel();
    setState(() => _busy = false);
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(data['message']?.toString() ?? ''),
        backgroundColor: data['success'] == true ? Colors.green[700] : Colors.red[700],
      ),
    );
  }

  void _send(String action, [Map<String, dynamic> data = const {}]) {
    if (_busy) return;
    setState(() => _busy = true);
    _busyTimeout = Timer(const Duration(seconds: 10), () {
      if (mounted) setState(() => _busy = false);
    });
    SocketService().socket?.emit('bunker-$action', data);
  }

  // ==================== DIALOGS ====================
  Future<bool> _confirm(String title, String text, String confirm) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(title),
        content: Text(text),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          ElevatedButton(onPressed: () => Navigator.pop(ctx, true), child: Text(confirm)),
        ],
      ),
    );
    return ok == true && mounted;
  }

  Future<void> _setUp() async {
    if (await _confirm('Set up a bunker?', 'This costs ${_money(_bunkerCost)}.', 'Set up')) _send('setup');
  }

  Future<void> _raiseLimit(int upgrades, int limit) async {
    if (await _confirm(
      'Increase the deposit limit?',
      'This costs ${_money(_limitCost)}. Your bunker will hold up to ${_money(limit + _limitStep)} instead of ${_money(limit)}.',
      'Increase',
    )) {
      _send('raise-limit', {'upgrades': upgrades});
    }
  }

  Future<void> _unlock(int slots) async {
    if (await _confirm('Unlock another square?', 'This costs ${_money(_slotCost)}. It holds one more item.', 'Unlock')) {
      _send('unlock', {'slots': slots});
    }
  }

  Future<void> _moveMoney({required bool deposit, required int stored, required int limit, required int balance}) async {
    final int room = limit - stored;
    final int most = deposit ? (balance < room ? balance : room) : stored;
    final controller = TextEditingController();
    final int? amount = await showDialog<int>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setDialogState) {
          final int? value = int.tryParse(controller.text.replaceAll(',', '').trim());
          final bool valid = value != null && value >= 1 && value <= most;
          return AlertDialog(
            title: Text(deposit ? 'Deposit to Bunker' : 'Withdraw from Bunker'),
            content: SingleChildScrollView(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  if (deposit) Text('Your balance: ${_money(balance)}'),
                  Text(deposit ? 'Room in your bunker: ${_money(room)}' : 'In your bunker: ${_money(stored)}'),
                  const SizedBox(height: 8),
                  TextField(
                    controller: controller,
                    autofocus: true,
                    keyboardType: TextInputType.number,
                    decoration: InputDecoration(
                      labelText: 'Amount',
                      prefixText: '\$ ',
                      errorText: controller.text.isEmpty || valid
                          ? null
                          : 'Enter a whole amount from \$1 to ${_money(most)}',
                      errorMaxLines: 2,
                    ),
                    onChanged: (_) => setDialogState(() {}),
                  ),
                  TextButton(
                    onPressed: () => setDialogState(() => controller.text = '$most'),
                    child: Text('Maximum (${_money(most)})'),
                  ),
                ],
              ),
            ),
            actions: [
              TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cancel')),
              ElevatedButton(
                onPressed: valid ? () => Navigator.pop(ctx, value) : null,
                child: Text(deposit ? 'Deposit' : 'Withdraw'),
              ),
            ],
          );
        },
      ),
    );
    if (amount != null && mounted) _send(deposit ? 'deposit' : 'withdraw', {'amount': amount});
  }

  // Lets the player pick a weapon or piece of armor from their inventory.
  Future<void> _pickItem(Map<String, dynamic> stats) async {
    final items = ((stats['inventory'] as List?) ?? [])
        .whereType<Map>()
        .where((i) => _storableTypes.contains(i['type']))
        .toList();
    final Map? item = await showModalBottomSheet<Map>(
      context: context,
      isScrollControlled: true,
      builder: (ctx) => SafeArea(
        child: ConstrainedBox(
          constraints: BoxConstraints(maxHeight: MediaQuery.of(ctx).size.height * 0.7),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Padding(
                padding: EdgeInsets.all(16),
                child: Text('Store an item', style: TextStyle(fontSize: 20, fontWeight: FontWeight.bold)),
              ),
              if (items.isEmpty)
                const Padding(
                  padding: EdgeInsets.fromLTRB(24, 0, 24, 32),
                  child: Text(
                    'You have no weapons or armor in your inventory. Unequip an item first if you want to store it.',
                    textAlign: TextAlign.center,
                  ),
                )
              else
                Flexible(
                  child: ListView.builder(
                    shrinkWrap: true,
                    itemCount: items.length,
                    itemBuilder: (ctx, i) => ListTile(
                      leading: SizedBox(width: 56, height: 56, child: _itemImage(items[i])),
                      title: Text('${items[i]['name']}'),
                      subtitle: Text(_itemDetails(items[i])),
                      trailing: recentlyStolenIcon(items[i]),
                      onTap: () {
                        if (!blockedAsRecentlyStolen(ctx, items[i])) Navigator.pop(ctx, items[i]);
                      },
                    ),
                  ),
                ),
            ],
          ),
        ),
      ),
    );
    if (item == null || !mounted) return;
    _send('store', {
      'item': {
        for (final key in const ['name', 'type', 'power', 'defense', 'armorHealth'])
          if (item[key] != null) key: item[key],
      },
    });
  }

  Future<void> _takeOut(int index, Map item) async {
    if (await _confirm('Take out ${item['name']}?', 'It goes back to your inventory, where it is lost if you die.', 'Take out')) {
      _send('take', {'index': index, 'name': item['name']});
    }
  }

  // ==================== ITEMS ====================
  String _itemDetails(Map item) => item['type'] == 'weapon'
      ? 'Power ${item['power'] ?? 0}'
      : 'Defense ${item['defense'] ?? 0} · ${armorHealthText(item)}';

  Widget _itemImage(Map item) {
    final placeholder = switch (item['type']) {
      'weapon' => 'assets/weapon-empty.jpg',
      'headwear' => 'assets/helmet-empty.jpg',
      'footwear' => 'assets/boots-empty.jpg',
      _ => 'assets/armor-empty.jpg',
    };
    return Image.asset(
      'assets/${item['name']}.jpg',
      fit: BoxFit.contain,
      errorBuilder: (_, _, _) => Image.asset(placeholder, fit: BoxFit.contain),
    );
  }

  // ==================== BUILD ====================
  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: Container(
        decoration: const BoxDecoration(
          image: DecorationImage(
            image: AssetImage('assets/background.jpg'),
            fit: BoxFit.cover,
          ),
        ),
        child: Column(
          children: [
            GameHeader(
              statsNotifier: SocketService().statsNotifier,
              time: widget.time,
              onMenuPressed: widget.onMenuPressed,
            ),
            Container(
              width: double.infinity,
              padding: const EdgeInsets.fromLTRB(14, 20, 14, 10),
              child: Text(
                'Bunker',
                textAlign: TextAlign.center,
                style: GoogleFonts.bebasNeue(
                  fontSize: 38,
                  fontWeight: FontWeight.bold,
                  color: const Color.fromARGB(211, 255, 255, 255),
                  letterSpacing: 1.8,
                ),
              ),
            ),
            Expanded(
              child: Container(
                width: double.infinity,
                color: Colors.black.withValues(alpha: 0.25),
                child: ValueListenableBuilder<Map<String, dynamic>>(
                  valueListenable: SocketService().statsNotifier,
                  builder: (context, stats, _) {
                    final bunker = stats['bunker'];
                    return ListView(
                      padding: const EdgeInsets.all(16),
                      children: [
                        const Text(
                          "Set up a bunker so your money and items survive, even if you don't. "
                          'Whatever is inside will be waiting for your next character.',
                          textAlign: TextAlign.center,
                          style: TextStyle(color: Colors.white, fontSize: 16, height: 1.4),
                        ),
                        const SizedBox(height: 20),
                        if (bunker is Map) ..._buildBunker(stats, bunker) else _buildSetUp(stats),
                      ],
                    );
                  },
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  int _balanceOf(Map<String, dynamic> stats) => ((stats['balance'] as num?) ?? 0).floor();

  Widget _buildSetUp(Map<String, dynamic> stats) {
    final bool canPay = _balanceOf(stats) >= _bunkerCost;
    return Column(
      children: [
        const Icon(Icons.security, size: 90, color: Colors.white38),
        const SizedBox(height: 20),
        ElevatedButton(
          onPressed: canPay && !_busy ? _setUp : null,
          style: ElevatedButton.styleFrom(
            backgroundColor: Colors.green[700],
            foregroundColor: Colors.white,
            disabledBackgroundColor: Colors.grey[800],
            disabledForegroundColor: Colors.white54,
            padding: const EdgeInsets.symmetric(horizontal: 28, vertical: 14),
          ),
          child: Column(
            children: [
              const Text('Set Up Bunker', style: TextStyle(fontSize: 18, fontWeight: FontWeight.bold)),
              Text('Costs ${_money(_bunkerCost)}', style: const TextStyle(fontSize: 14)),
            ],
          ),
        ),
        if (!canPay) ...[
          const SizedBox(height: 10),
          const Text("You don't have enough money yet.", style: TextStyle(color: Colors.white70)),
        ],
      ],
    );
  }

  List<Widget> _buildBunker(Map<String, dynamic> stats, Map bunker) {
    final int stored = ((bunker['balance'] as num?) ?? 0).toInt();
    final int upgrades = ((bunker['limitUpgrades'] as num?) ?? 0).toInt();
    final int limit = _maxBalance + upgrades * _limitStep;
    final int slots = ((bunker['slots'] as num?) ?? 1).toInt();
    final List<Map> items = ((bunker['items'] as List?) ?? []).whereType<Map>().toList();
    final int balance = _balanceOf(stats);

    return [
      // ---------- Money ----------
      Container(
        padding: const EdgeInsets.all(16),
        decoration: BoxDecoration(
          color: Colors.black54,
          borderRadius: BorderRadius.circular(12),
          border: Border.all(color: Colors.white12),
        ),
        child: Column(
          children: [
            const Text('Money in bunker', style: TextStyle(color: Colors.white70, fontSize: 14)),
            const SizedBox(height: 4),
            Text(
              '${_money(stored)} / ${_money(limit)}',
              style: const TextStyle(color: Colors.white, fontSize: 22, fontWeight: FontWeight.bold),
            ),
            const SizedBox(height: 10),
            LinearProgressIndicator(
              value: (stored / limit).clamp(0.0, 1.0),
              color: Colors.green,
              backgroundColor: Colors.white12,
            ),
            const SizedBox(height: 14),
            Row(
              children: [
                Expanded(
                  child: ElevatedButton(
                    onPressed: _busy || stored >= limit || balance < 1
                        ? null
                        : () => _moveMoney(deposit: true, stored: stored, limit: limit, balance: balance),
                    child: const Text('Deposit'),
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: ElevatedButton(
                    onPressed: _busy || stored < 1
                        ? null
                        : () => _moveMoney(deposit: false, stored: stored, limit: limit, balance: balance),
                    child: const Text('Withdraw'),
                  ),
                ),
              ],
            ),
            if (upgrades < _maxLimitUpgrades) ...[
              const SizedBox(height: 12),
              ElevatedButton(
                onPressed: _busy || balance < _limitCost ? null : () => _raiseLimit(upgrades, limit),
                style: ElevatedButton.styleFrom(
                  backgroundColor: Colors.green[700],
                  foregroundColor: Colors.white,
                  disabledBackgroundColor: Colors.grey[800],
                  disabledForegroundColor: Colors.white54,
                  padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
                ),
                child: Text(
                  'Increase limit by ${_money(_limitStep)}: ${_money(_limitCost)}',
                  textAlign: TextAlign.center,
                ),
              ),
            ],
          ],
        ),
      ),
      const SizedBox(height: 20),

      // ---------- Items ----------
      const Text('Items', style: TextStyle(color: Colors.white, fontSize: 18, fontWeight: FontWeight.bold)),
      const SizedBox(height: 4),
      const Text(
        'One weapon or piece of armor per square. Vehicles cannot be stored.',
        style: TextStyle(color: Colors.white70, fontSize: 13),
      ),
      const SizedBox(height: 12),
      GridView.builder(
        shrinkWrap: true,
        physics: const NeverScrollableScrollPhysics(),
        padding: EdgeInsets.zero,
        gridDelegate: const SliverGridDelegateWithMaxCrossAxisExtent(
          maxCrossAxisExtent: 130,
          mainAxisSpacing: 10,
          crossAxisSpacing: 10,
          childAspectRatio: 1,
        ),
        itemCount: _maxSlots,
        itemBuilder: (context, i) {
          if (i < items.length) return _itemSquare(i, items[i]);
          if (i < slots) return _square(onTap: () => _pickItem(stats), icon: Icons.add, label: 'Store an item');
          return _square(locked: true, icon: Icons.lock, label: 'Locked');
        },
      ),
      if (slots < _maxSlots) ...[
        const SizedBox(height: 16),
        ElevatedButton.icon(
          onPressed: _busy || balance < _slotCost ? null : () => _unlock(slots),
          icon: const Icon(Icons.lock_open),
          label: Text('Unlock another square: ${_money(_slotCost)}'),
          style: ElevatedButton.styleFrom(
            backgroundColor: Colors.green[700],
            foregroundColor: Colors.white,
            disabledBackgroundColor: Colors.grey[800],
            disabledForegroundColor: Colors.white54,
            padding: const EdgeInsets.symmetric(vertical: 14),
          ),
        ),
      ],
    ];
  }

  // A square without an item: free to use, or still locked (can't be tapped).
  Widget _square({VoidCallback? onTap, required IconData icon, required String label, bool locked = false}) {
    final color = locked ? Colors.white24 : Colors.white70;
    return Material(
      color: locked ? Colors.black45 : Colors.grey[900],
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(12),
        side: BorderSide(color: locked ? Colors.white10 : Colors.green, width: locked ? 1 : 2),
      ),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: _busy ? null : onTap,
        child: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Icon(icon, color: color, size: 30),
            const SizedBox(height: 4),
            Text(label, textAlign: TextAlign.center, style: TextStyle(color: color, fontSize: 11)),
          ],
        ),
      ),
    );
  }

  Widget _itemSquare(int index, Map item) {
    return Material(
      color: Colors.grey[900],
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(12),
        side: const BorderSide(color: Colors.white12),
      ),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: _busy ? null : () => _takeOut(index, item),
        child: Column(
          children: [
            Expanded(child: Padding(padding: const EdgeInsets.all(6), child: _itemImage(item))),
            Container(
              width: double.infinity,
              color: Colors.black54,
              padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 6),
              child: Text(
                '${item['name']}',
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                textAlign: TextAlign.center,
                style: const TextStyle(color: Colors.white, fontSize: 11, fontWeight: FontWeight.w600),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
