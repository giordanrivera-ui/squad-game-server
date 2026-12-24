import 'dart:math';
import 'package:flutter/material.dart';
import 'armor_health.dart';
import 'crafting_screen.dart';
import 'energy_transfer.dart';
import 'socket_service.dart';

/// The Intelligence, Skill and Marksmanship bars on the profile page. Tapping a
/// + button sends a ball of energy into its bar, and the bar grows when it lands.
class AttributeBars extends StatefulWidget {
  final Map<String, dynamic> stats;

  const AttributeBars({super.key, required this.stats});

  @override
  State<AttributeBars> createState() => _AttributeBarsState();
}

class _AttributeBarsState extends State<AttributeBars> {
  static const _maxPoints = 48;

  // What the points do. The numbers come from the server; if they change there,
  // change them here too:
  //   intelligence: getEpinephrineQuality (operations_success_loot.js)
  //   skill:        the cooldown reduction in operations.js
  //   marksmanship: recalculateOverallPower (server.js) and
  //                 MARKSMANSHIP_BULLETS_PER_POINT (combat.js)
  static const _descriptions = {
    'intelligence': 'Better Epinephrine and BPC-157 loot at 3, 6 and 9 points, if Skill is as high',
    'skill': 'Each point: 0.5s shorter regular op cooldowns',
    'marksmanship': 'Each point: +1% weapon power, 0.6% fewer bullets to kill',
  };

  final _energyKey = GlobalKey<EnergyTransferState>();
  final _tipKeys = {for (final a in ['intelligence', 'skill', 'marksmanship']) a: GlobalKey()};

  // While balls fly to a bar, it keeps showing the value from before they left.
  final _balls = <String, int>{};
  final _held = <String, int>{};

  int _actual(String attribute) => (widget.stats[attribute] as num?)?.toInt() ?? 0;
  int _shown(String attribute) => min(_held[attribute] ?? _actual(attribute), _actual(attribute));

  void _add(String attribute, Color energy, BuildContext button) {
    final tip = _tipKeys[attribute]!.currentContext;
    final before = _shown(attribute);
    final flying = tip != null &&
        (_energyKey.currentState?.send(
              from: button,
              to: tip,
              color: energy,
              ball: true,
              onImpact: () => _landed(attribute),
            ) ??
            false);
    if (flying) {
      setState(() {
        _held.putIfAbsent(attribute, () => before);
        _balls[attribute] = (_balls[attribute] ?? 0) + 1;
      });
    }
    SocketService().allocateAttribute(attribute);
  }

  void _landed(String attribute) {
    if (!mounted) return;
    setState(() {
      final left = (_balls[attribute] ?? 1) - 1;
      if (left > 0) {
        _balls[attribute] = left;
        _held[attribute] = _shown(attribute) + 1;
      } else {
        _balls.remove(attribute);
        _held.remove(attribute);
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final skill = _shown('skill');
    // The next thing Skill unlocks, once the player is close to it
    final (int, IconData, String)? unlock = switch (skill) {
      >= armorRepairHintFromSkill && < armorRepairSkill => (armorRepairSkill, Icons.build, 'Unlocks Armor Repair at $armorRepairSkill'),
      >= craftingHintFromSkill && < craftingSkillRequired => (craftingSkillRequired, Icons.handyman, 'Unlocks Crafting at $craftingSkillRequired'),
      _ => null,
    };

    return EnergyTransfer(
      key: _energyKey,
      child: Column(
        children: [
          _buildRow('intelligence', 'Intelligence', const Color(0xFF40A9FF)),
          const SizedBox(height: 12),
          _buildRow(
            'skill',
            'Skill',
            const Color(0xFF4CD964),
            unlockAt: unlock?.$1,
            unlockIcon: unlock?.$2,
            unlockText: unlock?.$3 ?? '',
          ),
          const SizedBox(height: 12),
          _buildRow('marksmanship', 'Marksmanship', const Color(0xFFFF5252)),
        ],
      ),
    );
  }

  Widget _buildRow(
    String attribute,
    String label,
    Color energy, {
    int? unlockAt, // marks this value on the bar and shows what it unlocks
    IconData? unlockIcon,
    String unlockText = '',
  }) {
    final value = _shown(attribute);
    final unallocated = widget.stats['unallocatedAttributePoints'] ?? 0;
    // Where the next ball lands: the end of the bar once it has grown
    final nextTip = min(value + (_balls[attribute] ?? 0) + 1, _maxPoints) / _maxPoints;

    return Row(
      children: [
        Image.asset('assets/icon-$attribute.png', width: 40, height: 40),
        const SizedBox(width: 12),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(label, style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w600, color: Colors.white)),
              const SizedBox(height: 2),
              Text(_descriptions[attribute]!, style: const TextStyle(fontSize: 12, color: Colors.white70)),
              const SizedBox(height: 6),
              Stack(
                children: [
                  TweenAnimationBuilder<double>(
                    tween: Tween(end: (value / _maxPoints).clamp(0.0, 1.0)),
                    duration: const Duration(milliseconds: 300),
                    curve: Curves.easeOut,
                    builder: (_, progress, _) => LinearProgressIndicator(
                      value: progress,
                      backgroundColor: Colors.grey[700],
                      valueColor: const AlwaysStoppedAnimation<Color>(Colors.amberAccent),
                      minHeight: 12,
                    ),
                  ),
                  if (unlockAt != null)
                    Positioned.fill(
                      child: FractionallySizedBox(
                        alignment: Alignment.centerLeft,
                        widthFactor: unlockAt / _maxPoints,
                        child: Align(
                          alignment: Alignment.centerRight,
                          child: Container(width: 3, color: Colors.white),
                        ),
                      ),
                    ),
                  Positioned.fill(
                    child: Align(
                      alignment: Alignment(nextTip * 2 - 1, 0),
                      child: SizedBox(key: _tipKeys[attribute], width: 0, height: 12),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 2),
              Row(
                children: [
                  Text('$value / $_maxPoints', style: const TextStyle(fontSize: 12, color: Colors.white70)),
                  if (unlockAt != null) ...[
                    const SizedBox(width: 10),
                    Icon(unlockIcon, size: 14, color: Colors.white),
                    const SizedBox(width: 4),
                    Expanded(
                      child: Text(
                        unlockText,
                        style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: Colors.white),
                      ),
                    ),
                  ],
                ],
              ),
            ],
          ),
        ),
        // Stays until the last ball has landed, so the bars don't change width under it
        if (unallocated > 0 || _balls.isNotEmpty)
          Builder(
            builder: (button) => IconButton(
              icon: const Icon(Icons.add_circle, color: Colors.amberAccent, size: 32),
              onPressed: unallocated > 0 ? () => _add(attribute, energy, button) : null,
              tooltip: 'Add 1 point',
            ),
          ),
      ],
    );
  }
}
