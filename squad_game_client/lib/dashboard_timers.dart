import 'dart:math' as math;
import 'package:flutter/material.dart';
import 'inventory_page.dart';
import 'socket_service.dart';

// The two squares on the dashboard: time left on the special op cooldown, and
// time left to find customers after a failed sale. The dashboard redraws every
// second, so they need no timer of their own.

// How long each wait lasts, so the ring knows how full to be. The countdowns
// themselves always come from the server.
const int _specialOpWaitMs = 6 * 60 * 60 * 1000; // SPECIAL_OP_COOLDOWN_MS in specialOperations.js
const int _longestSellWaitMs = 8 * 60 * 60 * 1000; // only used if the server sent no duration

class DashboardTimers extends StatelessWidget {
  final Map<String, dynamic> stats;
  final String time;
  final VoidCallback onOpenSpecialOps;

  const DashboardTimers({
    super.key,
    required this.stats,
    required this.time,
    required this.onOpenSpecialOps,
  });

  int _number(String field) => (stats[field] as num?)?.toInt() ?? 0;

  int _msLeft(String field) => math.max(0, _number(field) - SocketService().currentServerTime);

  @override
  Widget build(BuildContext context) {
    final sellWaitMs = _number('sellBanDurationMs');

    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 412), // keeps them small on wide screens
          child: Row(
            children: [
              Expanded(
                child: _TimerSquare(
                  title: 'Special Ops',
                  icon: Icons.groups,
                  waitingText: 'On cooldown',
                  readyText: 'Ready to go',
                  msLeft: _msLeft('specialOpCooldownUntil'),
                  totalMs: _specialOpWaitMs,
                  onTap: onOpenSpecialOps,
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: _TimerSquare(
                  title: 'Selling',
                  icon: Icons.sell,
                  waitingText: 'Finding customers',
                  readyText: 'Ready to sell',
                  msLeft: _msLeft('sellBanEndTime'),
                  totalMs: sellWaitMs > 0 ? sellWaitMs : _longestSellWaitMs,
                  onTap: () => _openInventory(context),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  void _openInventory(BuildContext context) {
    final currentStats = SocketService().statsNotifier.value;
    Navigator.push(
      context,
      MaterialPageRoute(
        builder: (_) => InventoryPage(
          initialInventory: currentStats['inventory'] ?? [],
          initialStats: currentStats,
          initialTime: time,
        ),
      ),
    );
  }
}

class _TimerSquare extends StatelessWidget {
  final String title;
  final IconData icon;
  final String waitingText;
  final String readyText;
  final int msLeft;
  final int totalMs;
  final VoidCallback onTap;

  const _TimerSquare({
    required this.title,
    required this.icon,
    required this.waitingText,
    required this.readyText,
    required this.msLeft,
    required this.totalMs,
    required this.onTap,
  });

  String get _timeLeft {
    final total = (msLeft / 1000).ceil();
    String two(int n) => n.toString().padLeft(2, '0');
    return '${two(total ~/ 3600)}:${two((total % 3600) ~/ 60)}:${two(total % 60)}';
  }

  @override
  Widget build(BuildContext context) {
    final ready = msLeft <= 0;
    final color = ready ? Colors.greenAccent : Colors.orangeAccent;
    final status = ready ? readyText : waitingText;

    return Semantics(
      button: true,
      label: ready ? '$title, $status' : '$title, $status, $_timeLeft left',
      onTap: onTap,
      excludeSemantics: true,
      child: AspectRatio(
        aspectRatio: 1,
        child: Material(
          color: Colors.grey[900],
          borderRadius: BorderRadius.circular(12),
          clipBehavior: Clip.antiAlias,
          child: InkWell(
            onTap: onTap,
            child: Container(
              foregroundDecoration: BoxDecoration(
                borderRadius: BorderRadius.circular(12),
                border: Border.all(color: ready ? color : Colors.white12, width: ready ? 3 : 1),
              ),
              padding: const EdgeInsets.fromLTRB(10, 14, 10, 10),
              child: Column(
                children: [
                  Expanded(
                    child: AspectRatio(
                      aspectRatio: 1,
                      child: Stack(
                        fit: StackFit.expand,
                        children: [
                          Padding(
                            padding: const EdgeInsets.all(3),
                            child: CircularProgressIndicator(
                              // Empties as the time runs out; full once ready
                              value: ready ? 1 : (msLeft / totalMs).clamp(0.0, 1.0),
                              strokeWidth: 6,
                              color: color,
                              backgroundColor: Colors.white12,
                            ),
                          ),
                          Padding(
                            padding: const EdgeInsets.all(14),
                            child: FittedBox(
                              fit: BoxFit.scaleDown,
                              child: Column(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  Icon(icon, color: color, size: 24),
                                  const SizedBox(height: 2),
                                  Text(
                                    ready ? 'Ready' : _timeLeft,
                                    style: const TextStyle(
                                      color: Colors.white,
                                      fontSize: 16,
                                      fontWeight: FontWeight.bold,
                                      fontFeatures: [FontFeature.tabularFigures()],
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                  const SizedBox(height: 8),
                  FittedBox(
                    fit: BoxFit.scaleDown,
                    child: Column(
                      children: [
                        Text(title,
                            style: const TextStyle(color: Colors.white, fontSize: 13, fontWeight: FontWeight.w600)),
                        Text(status, style: TextStyle(color: ready ? color : Colors.white70, fontSize: 12)),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
