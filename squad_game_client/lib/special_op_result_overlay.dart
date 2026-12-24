import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';

/// Damage one crew member took during a special op.
class SpecialOpDamage {
  final String name;
  final int damage;
  final bool died;

  const SpecialOpDamage({required this.name, required this.damage, this.died = false});

  factory SpecialOpDamage.fromMap(Map data) => SpecialOpDamage(
        name: data['name']?.toString() ?? 'Unknown',
        damage: (data['damage'] as num?)?.toInt() ?? 0,
        died: data['died'] == true,
      );
}

/// Shown to every crew member when a special operation succeeds.
///
/// Every crew member sees the same overlay: which crew member stole which
/// weapon (name and image). [moneyStolen] is the total cash stolen and
/// [moneyShare] what each crew member received.
class SpecialOpResultOverlay extends StatefulWidget {
  final String operation;
  final int overallPower;
  final int successChance;
  final int moneyStolen;
  final int moneyShare;
  // Experience every crew member received.
  final int xpReward;
  // Names of crew members who broke a bone.
  final List<String> brokenBones;
  // Damage each crew member took.
  final List<SpecialOpDamage> damageTaken;

  // Worn armor that ran out of Armor Health, e.g. "Bob's Flak Jacket".
  final List<String> armorDestroyed;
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
    this.moneyShare = 0,
    this.xpReward = 0,
    this.brokenBones = const [],
    this.damageTaken = const [],
    this.armorDestroyed = const [],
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
  final PageController _lootPageController = PageController();
  int _currentLootPage = 0;

  @override
  void initState() {
    super.initState();
    _controller = AnimationController(
      duration: const Duration(milliseconds: 800),
      vsync: this,
    );
    _scaleAnimation = CurvedAnimation(
      parent: _controller,
      curve: Curves.elasticOut,
    );
    _fadeAnimation = CurvedAnimation(
      parent: _controller,
      curve: Curves.easeOut,
    );
    _controller.forward();

    Future.delayed(const Duration(milliseconds: 1200), () {
      if (mounted) setState(() => _showTapHint = true);
    });
  }

  @override
  void dispose() {
    _controller.dispose();
    _lootPageController.dispose();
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
          Text(
            '$label ',
            style: const TextStyle(fontSize: 18, color: Colors.white70),
          ),
          Text(
            value,
            style: TextStyle(
              fontSize: 22,
              fontWeight: FontWeight.bold,
              color: color,
            ),
          ),
        ],
      ),
    );
  }

  // One swipeable page per crew member who stole an item (gun or gear).
  Widget _buildLootPage(Map<String, String> item) {
    final weaponName = item['weapon'] ?? '';
    return Column(
      mainAxisAlignment: MainAxisAlignment.center,
      children: [
        ClipRRect(
          borderRadius: BorderRadius.circular(8),
          child: Image.asset(
            'assets/$weaponName.jpg',
            width: 160,
            height: 80,
            fit: BoxFit.cover,
            errorBuilder: (_, __, ___) => Image.asset(
              'assets/weapon-empty.jpg',
              width: 160,
              height: 80,
              fit: BoxFit.cover,
            ),
          ),
        ),
        const SizedBox(height: 8),
        Text(
          weaponName,
          style: const TextStyle(
            fontSize: 22,
            fontWeight: FontWeight.bold,
            color: Colors.orangeAccent,
          ),
          textAlign: TextAlign.center,
        ),
        const SizedBox(height: 12),
        const Text(
          'Stolen by',
          style: TextStyle(fontSize: 14, color: Colors.white54),
        ),
        const SizedBox(height: 4),
        Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Icon(Icons.person, size: 18, color: Colors.white70),
            const SizedBox(width: 6),
            Flexible(
              child: Text(
                item['recipient'] ?? 'Unknown',
                style: const TextStyle(fontSize: 18, color: Colors.white),
                overflow: TextOverflow.ellipsis,
              ),
            ),
          ],
        ),
      ],
    );
  }

  // Dots under the loot pages, the current page highlighted.
  Widget _buildPageDots(int count) {
    return Row(
      mainAxisAlignment: MainAxisAlignment.center,
      children: List.generate(count, (i) {
        final active = i == _currentLootPage;
        return AnimatedContainer(
          duration: const Duration(milliseconds: 200),
          margin: const EdgeInsets.symmetric(horizontal: 4),
          width: active ? 18 : 8,
          height: 8,
          decoration: BoxDecoration(
            color: active ? Colors.orangeAccent : Colors.white30,
            borderRadius: BorderRadius.circular(4),
          ),
        );
      }),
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
            style: TextStyle(
              fontSize: 16,
              fontWeight: FontWeight.bold,
              color: Colors.white70,
              letterSpacing: 2,
            ),
          ),
          const SizedBox(height: 12),
          if (items.isNotEmpty) ...[
            SizedBox(
              height: 190,
              // Let mouse and trackpad drags swipe too (desktop / web).
              child: ScrollConfiguration(
                behavior: ScrollConfiguration.of(
                  context,
                ).copyWith(dragDevices: PointerDeviceKind.values.toSet()),
                child: PageView.builder(
                  controller: _lootPageController,
                  itemCount: items.length,
                  onPageChanged: (page) =>
                      setState(() => _currentLootPage = page),
                  itemBuilder: (_, i) => _buildLootPage(items[i]),
                ),
              ),
            ),
            if (items.length > 1) ...[
              const SizedBox(height: 8),
              _buildPageDots(items.length),
              const SizedBox(height: 6),
              Text(
                '${_currentLootPage + 1} of ${items.length} · swipe to see more',
                style: const TextStyle(
                  fontSize: 13,
                  color: Colors.white38,
                  fontStyle: FontStyle.italic,
                ),
              ),
            ],
          ] else
            const Text(
              "Your crew didn't manage to steal anything.",
              style: TextStyle(
                fontSize: 16,
                color: Colors.white54,
                fontStyle: FontStyle.italic,
              ),
              textAlign: TextAlign.center,
            ),
          if (widget.moneyStolen > 0) ...[
            const SizedBox(height: 12),
            _statRow(
              Icons.attach_money,
              'Money stolen:',
              widget.moneyShare > 0
                  ? '\$${widget.moneyStolen} (\$${widget.moneyShare} each)'
                  : '\$${widget.moneyStolen}',
              Colors.greenAccent,
            ),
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
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 24),
                    // Taps on the card itself are swallowed, so only a tap
                    // outside the card closes the overlay. Swipes still reach
                    // the loot pages.
                    child: GestureDetector(
                      onTap: () {},
                      child: Container(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 28,
                          vertical: 36,
                        ),
                        constraints: const BoxConstraints(maxWidth: 460),
                        decoration: BoxDecoration(
                          color: Colors.black87,
                          borderRadius: BorderRadius.circular(30),
                          border: Border.all(
                            color: Colors.orange.shade400,
                            width: 5,
                          ),
                          boxShadow: [
                            BoxShadow(
                              color: Colors.orange.withOpacity(0.6),
                              blurRadius: 60,
                              spreadRadius: 16,
                            ),
                          ],
                        ),
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            const Icon(
                              Icons.military_tech,
                              size: 90,
                              color: Colors.orange,
                            ),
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
                              style: const TextStyle(
                                fontSize: 22,
                                color: Colors.orangeAccent,
                                fontWeight: FontWeight.w600,
                              ),
                              textAlign: TextAlign.center,
                            ),
                            const SizedBox(height: 20),
                            _statRow(
                              Icons.bolt,
                              'Crew power:',
                              '${widget.overallPower}',
                              Colors.amber,
                            ),
                            _statRow(
                              Icons.percent,
                              'Success chance:',
                              '${widget.successChance}%',
                              Colors.lightBlueAccent,
                            ),
                            if (widget.xpReward > 0)
                              _statRow(
                                Icons.star,
                                'Experience:',
                                '+${widget.xpReward} XP each',
                                Colors.purpleAccent,
                              ),
                            if (widget.damageTaken.isNotEmpty)
                              Padding(
                                padding: const EdgeInsets.only(top: 6),
                                child: Text(
                                  '💥 Damage: ${widget.damageTaken.map((d) => d.died ? '☠️ ${d.name} killed' : '${d.name} -${d.damage} HP').join(', ')}',
                                  style: const TextStyle(
                                    fontSize: 17,
                                    color: Colors.orangeAccent,
                                    fontWeight: FontWeight.w600,
                                  ),
                                  textAlign: TextAlign.center,
                                ),
                              ),
                            if (widget.armorDestroyed.isNotEmpty)
                              Padding(
                                padding: const EdgeInsets.only(top: 6),
                                child: Text(
                                  '🛡️ Armor destroyed: ${widget.armorDestroyed.join(', ')}',
                                  style: const TextStyle(
                                    fontSize: 17,
                                    color: Colors.redAccent,
                                    fontWeight: FontWeight.w600,
                                  ),
                                  textAlign: TextAlign.center,
                                ),
                              ),
                            if (widget.brokenBones.isNotEmpty)
                              Padding(
                                padding: const EdgeInsets.only(top: 6),
                                child: Text(
                                  '🦴 Broke a bone: ${widget.brokenBones.join(', ')}',
                                  style: const TextStyle(
                                    fontSize: 17,
                                    color: Colors.redAccent,
                                    fontWeight: FontWeight.w600,
                                  ),
                                  textAlign: TextAlign.center,
                                ),
                              ),
                            const SizedBox(height: 20),
                            _buildLootSection(),
                          ],
                        ),
                      ),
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
                    'Tap outside to continue',
                    style: TextStyle(
                      fontSize: 16,
                      color: Colors.white.withOpacity(0.7),
                      fontStyle: FontStyle.italic,
                    ),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}
