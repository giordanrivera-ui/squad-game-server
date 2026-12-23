import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:intl/intl.dart';
import 'socket_service.dart';

// ==================== SETTINGS (adjust these) ====================
/// The right end of every cash bar. Rewards above it fill the bar to the end.
const int _cashBarMax = 1000;
const Color _cashColor = Color(0xFF4CAF50);
const Color _cashTextColor = Color(0xFF81C784);

/// The right end of every exp bar. More exp than this fills the whole bar.
const int _expBarMax = 50;
const Color _expColor = Color(0xFF2196F3);
const Color _expTextColor = Color(0xFF64B5F6);

/// The right end of every danger bar: health lost, out of 100.
const int _dangerBarMax = 100;
const Color _dangerColor = Color(0xFFE53935);

/// The difficulty bar is the chance of getting caught: empty = never caught,
/// full = always caught.
const Color _difficultyColor = Color(0xFFAB47BC);

/// What can be stolen (by chance) when an op succeeds, shown beside its bars.
/// Ops not listed show "None". This is only the text: the real loot is decided
/// by operations_success_loot.js and operations_bullets.js on the server.
const Color _lootColor = Color(0xFFFFCA28);
const Map<String, List<String>> _opLoot = {
  "Loot weapons store": ['Weapons'],
  "Attack military barracks": ['Weapons', 'Bullets'],
  "Storm a laboratory": ['Medicine', 'Bullets'],
  "Attack central issue facility": ['Weapons', 'Bullets'],
  "Strike an armory": ['Weapons', 'Bullets'],
  "Raid a vehicle depot": ['Bullets'],
  "Assault an aircraft hangar": ['Bullets'],
  "Invade country": ['Bullets'],
};

/// Laboratories only have medicine in these cities.
const Set<String> _medicineLocations = {
  'Lónghǎi',
  'Thornbury',
  'Riverstone',
  'Valleora',
  'Sakuragawa',
};

List<String> _lootFor(String operation) {
  final loot = _opLoot[operation] ?? const <String>[];
  if (_medicineLocations.contains(SocketService().statsNotifier.value['location'])) return loot;
  return loot.where((kind) => kind != 'Medicine').toList();
}

const List<String> _lowLevelOps = [
  "Mug a passerby",
  "Loot a grocery store",
  "Rob a bank",
  "Loot weapons store",
];
const List<String> _midLevelOps = [
  "Attack military barracks",
  "Storm a laboratory",
  "Attack central issue facility",
];
const List<String> _highLevelOps = [
  "Strike an armory",
  "Raid a vehicle depot",
  "Assault an aircraft hangar",
  "Invade country",
];

final NumberFormat _cashFormat = NumberFormat('#,###');

/// Every regular op as a list, grouped by level. Tapping one selects it. Each
/// group's heading stays at the top while scrolling and shows its cooldown and
/// the extra time from a broken bone.
class RegularOpsList extends StatefulWidget {
  final int lastLowLevelOp;
  final int lastMidLevelOp;
  final int lastHighLevelOp;
  final int skill;
  final bool hasEnhancedStamina;
  final String? selected;
  final ValueChanged<String> onSelected;
  final VoidCallback onExecute;

  const RegularOpsList({
    super.key,
    required this.lastLowLevelOp,
    required this.lastMidLevelOp,
    required this.lastHighLevelOp,
    required this.skill,
    this.hasEnhancedStamina = false,
    required this.selected,
    required this.onSelected,
    required this.onExecute,
  });

  @override
  State<RegularOpsList> createState() => _RegularOpsListState();
}

class _RegularOpsListState extends State<RegularOpsList> {
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    _timer = Timer.periodic(const Duration(milliseconds: 100), (_) {
      if (mounted) setState(() {});
    });
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  /// Seconds left before this level can be used again, and the extra seconds
  /// from a broken bone. The cooldown only starts once the bone time is over.
  ({double cooldown, double bone}) _timeLeft(int lastOp, int seconds, String boneKey) {
    final now = SocketService().currentServerTime;
    final double reduction = widget.skill * 0.5 + (widget.hasEnhancedStamina ? 3.0 : 0.0);
    final double full = seconds.toDouble();

    final boneEnd = (SocketService().statsNotifier.value[boneKey] as num?) ?? 0;
    final double bone = ((boneEnd - now) / 1000).clamp(0.0, 10.0).toDouble();

    final double cooldown = bone > 0.1
        ? full - reduction
        : full - (now - lastOp) / 1000 - reduction;
    return (cooldown: cooldown.clamp(0.0, full).toDouble(), bone: bone);
  }

  @override
  Widget build(BuildContext context) {
    final groups = [
      (
        title: 'LOW LEVEL',
        level: 'low',
        ops: _lowLevelOps,
        time: _timeLeft(widget.lastLowLevelOp, 60, 'bonePenaltyEndTimeLow'),
      ),
      (
        title: 'MEDIUM LEVEL',
        level: 'mid',
        ops: _midLevelOps,
        time: _timeLeft(widget.lastMidLevelOp, 72, 'bonePenaltyEndTimeMid'),
      ),
      (
        title: 'HIGH LEVEL',
        level: 'high',
        ops: _highLevelOps,
        time: _timeLeft(widget.lastHighLevelOp, 80, 'bonePenaltyEndTimeHigh'),
      ),
    ];

    final bool canExecute = groups.any(
      (g) => g.time.cooldown <= 0.1 && g.ops.contains(widget.selected),
    );

    return Column(
      children: [
        Expanded(
          child: Material(
            type: MaterialType.transparency,
            child: CustomScrollView(
              key: const PageStorageKey('regular-ops-list'),
              slivers: [
                for (final group in groups)
                  SliverMainAxisGroup(
                    slivers: [
                      PinnedHeaderSliver(
                        child: _GroupHeading(
                          title: group.title,
                          cooldown: group.time.cooldown,
                          bone: group.time.bone,
                        ),
                      ),
                      SliverList.list(
                        children: [
                          for (final op in group.ops)
                            _OpRow(
                              operation: op,
                              level: group.level,
                              selected: op == widget.selected,
                              enabled: group.time.cooldown <= 0.1,
                              onTap: () {
                                HapticFeedback.selectionClick();
                                widget.onSelected(op);
                              },
                            ),
                        ],
                      ),
                    ],
                  ),
              ],
            ),
          ),
        ),
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 10, 16, 12),
          child: SizedBox(
            width: double.infinity,
            child: ElevatedButton(
              onPressed: canExecute ? widget.onExecute : null,
              style: ElevatedButton.styleFrom(
                backgroundColor: Colors.orange,
                foregroundColor: Colors.black87,
                disabledBackgroundColor: Colors.grey[800],
                disabledForegroundColor: Colors.white38,
                padding: const EdgeInsets.symmetric(vertical: 14),
              ),
              child: const Text(
                'Execute Operation',
                style: TextStyle(fontSize: 22, fontWeight: FontWeight.bold),
              ),
            ),
          ),
        ),
      ],
    );
  }
}

class _GroupHeading extends StatelessWidget {
  final String title;
  final double cooldown;
  final double bone;

  const _GroupHeading({required this.title, required this.cooldown, required this.bone});

  @override
  Widget build(BuildContext context) {
    const digits = [FontFeature.tabularFigures()];
    return Container(
      color: const Color(0xFF1C1C1C),
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
      child: Row(
        children: [
          Expanded(
            child: Text(
              title,
              style: const TextStyle(
                color: Colors.white60,
                fontSize: 13,
                fontWeight: FontWeight.bold,
                letterSpacing: 1.2,
              ),
            ),
          ),
          if (bone > 0.1)
            Padding(
              padding: const EdgeInsets.only(right: 12),
              child: Text(
                '🦴 +${bone.toStringAsFixed(1)} s',
                style: const TextStyle(
                  color: Colors.redAccent,
                  fontSize: 14,
                  fontWeight: FontWeight.bold,
                  fontFeatures: digits,
                ),
              ),
            ),
          if (cooldown > 0.1) ...[
            const Icon(Icons.timer_outlined, size: 16, color: Colors.orange),
            const SizedBox(width: 4),
            Text(
              '${cooldown.toStringAsFixed(1)} s',
              style: const TextStyle(
                color: Colors.orange,
                fontSize: 14,
                fontWeight: FontWeight.bold,
                fontFeatures: digits,
              ),
            ),
          ] else
            const Text(
              'Ready',
              style: TextStyle(color: _cashTextColor, fontSize: 14, fontWeight: FontWeight.bold),
            ),
        ],
      ),
    );
  }
}

class _OpRow extends StatelessWidget {
  final String operation;
  final String level;
  final bool selected;
  final bool enabled;
  final VoidCallback onTap;

  const _OpRow({
    required this.operation,
    required this.level,
    required this.selected,
    required this.enabled,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    final reward = SocketService().opRewardFor(operation);
    final int? exp = reward?.exp;
    final damage = SocketService().opDamageFor(operation);
    final double? caughtChance = SocketService().prisonChanceFor(level);
    final bool highlighted = selected && enabled;

    return Semantics(
      button: true,
      selected: highlighted,
      enabled: enabled,
      child: InkWell(
        onTap: enabled ? onTap : null,
        child: Container(
          decoration: BoxDecoration(
            color: highlighted ? Colors.orange.withValues(alpha: 0.16) : null,
            border: Border(
              left: BorderSide(
                color: highlighted ? Colors.orange : Colors.transparent,
                width: 4,
              ),
              bottom: const BorderSide(color: Colors.white12),
            ),
          ),
          padding: const EdgeInsets.fromLTRB(12, 12, 16, 12),
          child: Opacity(
            opacity: enabled ? 1 : 0.4,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        operation,
                        style: TextStyle(
                          color: highlighted ? Colors.orange : Colors.white,
                          fontSize: 16,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ),
                    if (reward != null) ...[
                      const SizedBox(width: 8),
                      Text(
                        '\$${_cashFormat.format(reward.min)}–${_cashFormat.format(reward.max)}',
                        style: const TextStyle(
                          color: _cashTextColor,
                          fontSize: 14,
                          fontWeight: FontWeight.bold,
                        ),
                      ),
                    ],
                    if (exp != null) ...[
                      const SizedBox(width: 10),
                      Text(
                        '$exp XP',
                        style: const TextStyle(
                          color: _expTextColor,
                          fontSize: 14,
                          fontWeight: FontWeight.bold,
                        ),
                      ),
                    ],
                  ],
                ),
                const SizedBox(height: 6),
                Row(
                  children: [
                    Expanded(
                      child: Column(
                        spacing: 4,
                        children: [
                          if (reward != null)
                            _OpBar(
                              label: 'Cash',
                              from: reward.min / _cashBarMax,
                              to: reward.max / _cashBarMax,
                              color: _cashColor,
                            ),
                          if (exp != null)
                            _OpBar(
                              label: 'Exp',
                              from: 0,
                              to: exp / _expBarMax,
                              color: _expColor,
                            ),
                          if (damage != null)
                            _OpBar(
                              label: 'Danger',
                              from: damage.min / _dangerBarMax,
                              to: damage.max / _dangerBarMax,
                              color: _dangerColor,
                            ),
                          if (caughtChance != null)
                            _OpBar(
                              label: 'Difficulty',
                              from: 0,
                              to: caughtChance,
                              color: _difficultyColor,
                            ),
                        ],
                      ),
                    ),
                    const SizedBox(width: 10),
                    _LootSection(loot: _lootFor(operation)),
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// Says what can be stolen in an op. Every row's section has the same size, so
/// the bars beside it line up.
class _LootSection extends StatelessWidget {
  final List<String> loot;

  const _LootSection({required this.loot});

  @override
  Widget build(BuildContext context) {
    final bool hasLoot = loot.isNotEmpty;
    return Container(
      width: 68,
      height: 48,
      padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 3),
      decoration: BoxDecoration(
        color: hasLoot ? _lootColor.withValues(alpha: 0.10) : null,
        border: Border.all(color: hasLoot ? _lootColor.withValues(alpha: 0.5) : Colors.white12),
        borderRadius: BorderRadius.circular(6),
      ),
      child: FittedBox(
        fit: BoxFit.scaleDown,
        child: Column(
          children: [
            const Text(
              'LOOT',
              style: TextStyle(
                color: Colors.white54,
                fontSize: 9,
                fontWeight: FontWeight.bold,
                letterSpacing: 1,
              ),
            ),
            for (final kind in hasLoot ? loot : const ['None'])
              Text(
                kind,
                style: TextStyle(
                  color: hasLoot ? _lootColor : Colors.white38,
                  fontSize: 12,
                  height: 1.2,
                  fontWeight: FontWeight.w600,
                ),
              ),
          ],
        ),
      ),
    );
  }
}

/// A bar with the part between [from] and [to] (0 = left end, 1 = right end)
/// filled in. The label has a fixed width so all bars line up.
class _OpBar extends StatelessWidget {
  final String label;
  final double from;
  final double to;
  final Color color;

  const _OpBar({
    required this.label,
    required this.from,
    required this.to,
    required this.color,
  });

  @override
  Widget build(BuildContext context) {
    return Row(
      children: [
        SizedBox(
          width: 54,
          child: FittedBox(
            fit: BoxFit.scaleDown,
            alignment: Alignment.centerLeft,
            child: Text(label, style: const TextStyle(color: Colors.white70, fontSize: 12)),
          ),
        ),
        const SizedBox(width: 6),
        Expanded(
          child: SizedBox(
            height: 10,
            child: CustomPaint(painter: _OpBarPainter(from, to, color)),
          ),
        ),
      ],
    );
  }
}

class _OpBarPainter extends CustomPainter {
  final double from;
  final double to;
  final Color color;

  const _OpBarPainter(this.from, this.to, this.color);

  @override
  void paint(Canvas canvas, Size size) {
    final track = RRect.fromRectAndRadius(
      Offset.zero & size,
      Radius.circular(size.height / 2),
    );
    canvas.drawRRect(track, Paint()..color = Colors.white24);

    final double left = from.clamp(0.0, 1.0) * size.width;
    final double right = to.clamp(0.0, 1.0) * size.width;
    canvas.clipRRect(track);
    canvas.drawRRect(
      RRect.fromLTRBR(left, 0, right, size.height, const Radius.circular(3)),
      Paint()..color = color,
    );
  }

  @override
  bool shouldRepaint(_OpBarPainter old) =>
      old.from != from || old.to != to || old.color != color;
}
