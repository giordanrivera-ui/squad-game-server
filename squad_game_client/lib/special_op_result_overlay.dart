import 'package:flutter/material.dart';

/// Shown to every crew member when a special operation succeeds.
///
/// Every crew member sees the same overlay: which crew member stole which
/// weapon (name and image). [moneyStolen] is for future money loot.
class SpecialOpResultOverlay extends StatefulWidget {
  final String operation;
  final int overallPower;
  final int successChance;
  final int moneyStolen;
  // One entry per stolen gun: {'recipient': name, 'weapon': weapon name}.
  final List<Map<String, String>> lootItems;
  final VoidCallback onDismiss;

  const SpecialOpResultOverlay({
    super.key,
    required this.operation,
    required this.overallPower,
    required this.successChance,
    required this.onDismiss,
    this.moneyStolen = 0,
    this.lootItems = const [],
  });

  @override
  State<SpecialOpResultOverlay> createState() => _SpecialOpResultOverlayState();
}

class _SpecialOpResultOverlayState extends State<SpecialOpResultOverlay>
    with SingleTickerProviderStateMixin {
  late final AnimationController _controller;
  late final Animation<double> _scaleAnimation;
  late final Animation<double> _fadeAnimation;
  bool _showTapHint = false;

  @override
  void initState() {
    super.initState();
    _controller = AnimationController(duration: const Duration(milliseconds: 800), vsync: this);
    _scaleAnimation = CurvedAnimation(parent: _controller, curve: Curves.elasticOut);
    _fadeAnimation = CurvedAnimation(parent: _controller, curve: Curves.easeOut);
    _controller.forward();

    Future.delayed(const Duration(milliseconds: 1200), () {
      if (mounted) setState(() => _showTapHint = true);
    });
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  Widget _statRow(IconData icon, String label, String value, Color color) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, color: color, size: 26),
          const SizedBox(width: 8),
          Text('$label ', style: const TextStyle(fontSize: 18, color: Colors.white70)),
          Text(value, style: TextStyle(fontSize: 22, fontWeight: FontWeight.bold, color: color)),
        ],
      ),
    );
  }

  Widget _buildLootItem(Map<String, String> item) {
    final weaponName = item['weapon'] ?? '';
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: Row(
        children: [
          ClipRRect(
            borderRadius: BorderRadius.circular(8),
            child: Image.asset(
              'assets/$weaponName.jpg',
              width: 96,
              height: 48,
              fit: BoxFit.cover,
              errorBuilder: (_, __, ___) => Image.asset('assets/weapon-empty.jpg', width: 96, height: 48, fit: BoxFit.cover),
            ),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  weaponName,
                  style: const TextStyle(fontSize: 18, fontWeight: FontWeight.bold, color: Colors.orangeAccent),
                ),
                const SizedBox(height: 2),
                Row(
                  children: [
                    const Icon(Icons.person, size: 16, color: Colors.white70),
                    const SizedBox(width: 4),
                    Flexible(
                      child: Text(
                        'Stolen by ${item['recipient'] ?? 'Unknown'}',
                        style: const TextStyle(fontSize: 15, color: Colors.white),
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildLootSection() {
    final items = widget.lootItems;

    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: Colors.white.withOpacity(0.06),
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: Colors.white24),
      ),
      child: Column(
        children: [
          const Text(
            'LOOT',
            style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold, color: Colors.white70, letterSpacing: 2),
          ),
          const SizedBox(height: 8),
          if (items.isNotEmpty)
            ...items.map(_buildLootItem)
          else
            const Text(
              "Your crew didn't manage to steal any weapons.",
              style: TextStyle(fontSize: 16, color: Colors.white54, fontStyle: FontStyle.italic),
              textAlign: TextAlign.center,
            ),
          if (widget.moneyStolen > 0) ...[
            const SizedBox(height: 12),
            _statRow(Icons.attach_money, 'Money stolen:', '\$${widget.moneyStolen}', Colors.greenAccent),
          ],
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: widget.onDismiss,
      child: Material(
        color: Colors.transparent,
        child: Stack(
          children: [
            Container(color: Colors.black.withOpacity(0.85)),
            Center(
              child: ScaleTransition(
                scale: _scaleAnimation,
                child: FadeTransition(
                  opacity: _fadeAnimation,
                  child: Container(
                    margin: const EdgeInsets.symmetric(horizontal: 24),
                    padding: const EdgeInsets.symmetric(horizontal: 28, vertical: 36),
                    constraints: const BoxConstraints(maxWidth: 460),
                    decoration: BoxDecoration(
                      color: Colors.black87,
                      borderRadius: BorderRadius.circular(30),
                      border: Border.all(color: Colors.orange.shade400, width: 5),
                      boxShadow: [
                        BoxShadow(color: Colors.orange.withOpacity(0.6), blurRadius: 60, spreadRadius: 16),
                      ],
                    ),
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        const Icon(Icons.military_tech, size: 90, color: Colors.orange),
                        const SizedBox(height: 12),
                        const Text(
                          'SPECIAL OP SUCCESSFUL!',
                          style: TextStyle(
                            fontSize: 30,
                            fontWeight: FontWeight.bold,
                            color: Colors.white,
                            letterSpacing: 1.2,
                          ),
                          textAlign: TextAlign.center,
                        ),
                        const SizedBox(height: 8),
                        Text(
                          widget.operation,
                          style: const TextStyle(fontSize: 22, color: Colors.orangeAccent, fontWeight: FontWeight.w600),
                          textAlign: TextAlign.center,
                        ),
                        const SizedBox(height: 20),
                        _statRow(Icons.bolt, 'Crew power:', '${widget.overallPower}', Colors.amber),
                        _statRow(Icons.percent, 'Success chance:', '${widget.successChance}%', Colors.lightBlueAccent),
                        const SizedBox(height: 20),
                        _buildLootSection(),
                      ],
                    ),
                  ),
                ),
              ),
            ),
            if (_showTapHint)
              Positioned(
                bottom: 60,
                left: 0,
                right: 0,
                child: Center(
                  child: Text(
                    'Tap anywhere to continue',
                    style: TextStyle(fontSize: 16, color: Colors.white.withOpacity(0.7), fontStyle: FontStyle.italic),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}
