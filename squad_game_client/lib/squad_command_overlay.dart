import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

/// Shown to the Assistant Squad Leader when their Squad Leader has died. There is
/// only one way out: taking over. If the app is closed first, the server
/// (squads.js) sends it again at the next login.
class SquadCommandOverlay extends StatelessWidget {
  final String squadName;
  final String? fallenLeaderName;
  final VoidCallback onAssumeCommand;

  const SquadCommandOverlay({
    super.key,
    required this.squadName,
    required this.fallenLeaderName,
    required this.onAssumeCommand,
  });

  @override
  Widget build(BuildContext context) {
    final leader = fallenLeaderName == null ? 'Your Squad Leader' : 'Your Squad Leader, $fallenLeaderName,';
    return Material(
      color: Colors.black.withValues(alpha: 0.85),
      child: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(20),
            child: Container(
              constraints: const BoxConstraints(maxWidth: 420),
              padding: const EdgeInsets.all(24),
              decoration: BoxDecoration(
                color: Colors.grey[900],
                borderRadius: BorderRadius.circular(16),
                border: Border.all(color: Colors.red[700]!, width: 2),
              ),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(Icons.military_tech, color: Colors.amber[700], size: 56),
                  const SizedBox(height: 8),
                  Text(
                    'Your leader has fallen',
                    textAlign: TextAlign.center,
                    style: GoogleFonts.bebasNeue(fontSize: 34, height: 1, letterSpacing: 1.4, color: Colors.white),
                  ),
                  const SizedBox(height: 14),
                  Text(
                    '$leader has died. Out of necessity, you must assume command of $squadName.',
                    textAlign: TextAlign.center,
                    style: const TextStyle(fontSize: 16, color: Colors.white70),
                  ),
                  const SizedBox(height: 22),
                  SizedBox(
                    width: double.infinity,
                    child: ElevatedButton(
                      onPressed: onAssumeCommand,
                      style: ElevatedButton.styleFrom(
                        backgroundColor: Colors.red[700],
                        foregroundColor: Colors.white,
                        padding: const EdgeInsets.symmetric(vertical: 14),
                      ),
                      child: const Text('Assume Command', style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold)),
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
