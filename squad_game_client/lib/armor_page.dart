import 'package:flutter/material.dart';
import 'socket_service.dart';
import 'status_app_bar.dart';

class ArmorPage extends StatefulWidget {
  final int currentBalance;
  final int currentHealth;
  final String currentTime;
  final String currentLocation;

  const ArmorPage({
    super.key,
    required this.currentBalance,
    required this.currentHealth,
    required this.currentTime,
    required this.currentLocation,
  });

  @override
  State<ArmorPage> createState() => _ArmorPageState();
}

class _ArmorPageState extends State<ArmorPage> {
  late int _currentBalance;
  late int _currentHealth;

  final Map<String, bool> _checked = {};
  final Map<String, int> _quantities = {};
  int _totalCost = 0;

  @override
  void initState() {
    super.initState();
    _currentBalance = widget.currentBalance;
    _currentHealth = widget.currentHealth;

    // Request authoritative armor list from server
    SocketService().requestArmor();

    SocketService().socket?.on('update-stats', _handleStatsUpdate);
    SocketService().socket?.on('armor-list', _handleArmorList);
    SocketService().socket?.on('purchase-result', _handlePurchaseResult);
  }

  void _handleStatsUpdate(dynamic data) {
    if (data is Map<String, dynamic> && mounted) {
      setState(() {
        _currentBalance = data['balance'] ?? _currentBalance;
        _currentHealth = data['health'] ?? _currentHealth;
      });
    }
  }

  void _handleArmorList(dynamic data) {
    if (mounted) setState(() {});
  }

  void _handlePurchaseResult(dynamic data) {
    if (!mounted || data is! Map) return;

    final bool success = data['success'] == true;
    final String message = data['message']?.toString() ??
        (success ? 'Armor purchased!' : 'Purchase failed.');

    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(message),
        backgroundColor: success ? Colors.green : Colors.red,
      ),
    );
  }

  @override
  void dispose() {
    SocketService().socket?.off('update-stats', _handleStatsUpdate);
    SocketService().socket?.off('armor-list', _handleArmorList);
    SocketService().socket?.off('purchase-result', _handlePurchaseResult);
    super.dispose();
  }

  List<Map<String, dynamic>> get _armor => SocketService().armorListNotifier.value;

  void _updateTotal() {
    int total = 0;
    for (var item in _armor) {
      final key = item['name'] as String;
      if (_checked[key] == true) {
        total += (_quantities[key] ?? 0) * (item['cost'] as int? ?? 0);
      }
    }
    setState(() => _totalCost = total);
  }

  void _purchaseItems() {
    final List<Map<String, dynamic>> purchased = [];

    for (var item in _armor) {
      final key = item['name'] as String;
      final qty = _quantities[key] ?? 0;
      if (_checked[key] == true && qty > 0) {
        for (int i = 0; i < qty; i++) {
          purchased.add(Map<String, dynamic>.from(item));
        }
      }
    }

    if (purchased.isEmpty) return;

    SocketService().purchaseArmor(purchased, _totalCost);

    setState(() {
      _checked.clear();
      _quantities.clear();
      _totalCost = 0;
    });
  }

  Widget _buildSection(String title, List<Map<String, dynamic>> items) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 8.0),
          child: Text(
            title,
            style: const TextStyle(fontSize: 20, fontWeight: FontWeight.bold),
          ),
        ),
        ...items.map((item) {
          final key = item['name'] as String;
          final checked = _checked[key] ?? false;
          final quantity = _quantities[key] ?? 1;

          String? imagePath;
          if (title == 'Foot wear' || title == 'Head wear') {
            imagePath = 'assets/${item['name']}.jpg';
          }

          return Card(
            child: Padding(
              padding: const EdgeInsets.all(8.0),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  if (imagePath != null)
                    ClipOval(
                      child: Image.asset(
                        imagePath,
                        width: 50,
                        height: 50,
                        fit: BoxFit.cover,
                        errorBuilder: (_, __, ___) => const SizedBox(
                          width: 50,
                          height: 50,
                          child: Icon(Icons.shield),
                        ),
                      ),
                    ),
                  if (imagePath != null) const SizedBox(width: 8),
                  Checkbox(
                    value: checked,
                    onChanged: (v) {
                      setState(() {
                        _checked[key] = v!;
                        _quantities[key] = v ? 1 : 0;
                      });
                      _updateTotal();
                    },
                  ),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          item['name'] as String,
                          style: const TextStyle(fontWeight: FontWeight.bold),
                        ),
                        Text('Cost: ${item['cost']}'),
                        const SizedBox(height: 4),
                        Text(
                          item['description'] as String? ?? '',
                          style: const TextStyle(fontSize: 12, color: Colors.grey),
                        ),
                      ],
                    ),
                  ),
                  if (checked)
                    Row(
                      children: [
                        IconButton(
                          icon: const Icon(Icons.remove),
                          onPressed: quantity > 1
                              ? () {
                                  setState(() => _quantities[key] = quantity - 1);
                                  _updateTotal();
                                }
                              : null,
                        ),
                        Text('$quantity'),
                        IconButton(
                          icon: const Icon(Icons.add),
                          onPressed: () {
                            setState(() => _quantities[key] = quantity + 1);
                            _updateTotal();
                          },
                        ),
                      ],
                    ),
                ],
              ),
            ),
          );
        }),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final canPurchase = _totalCost > 0 && _currentBalance >= _totalCost;

    final footwear = _armor.where((i) => i['type'] == 'footwear').toList();
    final bodyArmor = _armor.where((i) => i['type'] == 'armor').toList();
    final headwear = _armor.where((i) => i['type'] == 'headwear').toList();

    return Scaffold(
      appBar: StatusAppBar(
        title: 'Armor',
        statsNotifier: SocketService().statsNotifier,
        time: widget.currentTime,
        onMenuPressed: () => Navigator.pop(context),
      ),
      body: Column(
        children: [
          Expanded(
            child: _armor.isEmpty
                ? const Center(child: CircularProgressIndicator())
                : ListView(
                    padding: const EdgeInsets.all(16),
                    children: [
                      _buildSection('Foot wear', footwear),
                      _buildSection('Body Armor', bodyArmor),
                      _buildSection('Head wear', headwear),
                    ],
                  ),
          ),
          Container(
            width: double.infinity,
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(
              color: Colors.white,
              boxShadow: [
                BoxShadow(
                  color: Colors.black.withOpacity(0.08),
                  blurRadius: 12,
                  offset: const Offset(0, -3),
                ),
              ],
            ),
            child: SafeArea(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    'Total Cost: $_totalCost',
                    style: const TextStyle(fontSize: 18, fontWeight: FontWeight.bold),
                  ),
                  const SizedBox(height: 8),
                  SizedBox(
                    width: double.infinity,
                    child: ElevatedButton(
                      onPressed: canPurchase ? _purchaseItems : null,
                      style: ElevatedButton.styleFrom(
                        backgroundColor: canPurchase ? Colors.green : Colors.grey,
                        padding: const EdgeInsets.symmetric(vertical: 16),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(12),
                        ),
                      ),
                      child: const Text('Purchase items', style: TextStyle(fontSize: 20)),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}