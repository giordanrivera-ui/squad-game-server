import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

/// Covers the game while the player is dead, and stays until the login screen
/// opens for the new life.
class DeathScreen extends StatelessWidget {
  final bool starting; // the new life is being prepared
  final VoidCallback onStartNewLife;
  final dynamic bunker; // the player's bunker (see bunker.js), or null without one

  const DeathScreen({super.key, required this.starting, required this.onStartNewLife, this.bunker});

  // What the bunker saved for the next character, or null without a bunker.
  String? get _bunkerText {
    final saved = bunker;
    if (saved is! Map) return null;
    final num money = (saved['balance'] as num?) ?? 0;
    final int items = (saved['items'] as List?)?.length ?? 0;
    if (money <= 0 && items == 0) return 'Your bunker survived and is ready for your next character.';
    final contents = [
      if (money > 0) '\$${NumberFormat('#,###').format(money)}',
      if (items > 0) '$items item${items == 1 ? '' : 's'}',
    ].join(' and ');
    final verb = items > 1 || (money > 0 && items > 0) ? 'are' : 'is';
    return 'Your bunker is safe: $contents $verb waiting for your next character.';
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.black,
      body: SafeArea(
        child: Center(
          child: Column(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              const Text(
                'YOU ARE DEAD!',
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 48, color: Colors.red, fontWeight: FontWeight.bold),
              ),
              if (_bunkerText != null)
                Padding(
                  padding: const EdgeInsets.fromLTRB(24, 24, 24, 0),
                  child: Row(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      const Icon(Icons.security, color: Colors.green, size: 28),
                      const SizedBox(width: 12),
                      Flexible(
                        child: Text(_bunkerText!, style: const TextStyle(color: Colors.white, fontSize: 16)),
                      ),
                    ],
                  ),
                ),
              const SizedBox(height: 30),
              if (starting) ...[
                const CircularProgressIndicator(color: Colors.red),
                const SizedBox(height: 16),
                const Text('Preparing your new life...', style: TextStyle(color: Colors.white70, fontSize: 16)),
              ] else
                ElevatedButton(
                  onPressed: onStartNewLife,
                  child: const Text('Logout & Start New Life'),
                ),
            ],
          ),
        ),
      ),
    );
  }
}
