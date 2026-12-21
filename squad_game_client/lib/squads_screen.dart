import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';
import 'socket_service.dart';
import 'game_header.dart';

// Squads screen (side menu → Squads). Placeholder until the feature is built.
class SquadsScreen extends StatelessWidget {
  final String time;
  final VoidCallback onMenuPressed;

  const SquadsScreen({
    super.key,
    required this.time,
    required this.onMenuPressed,
  });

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
            // ==================== GAME HEADER ====================
            GameHeader(
              statsNotifier: SocketService().statsNotifier,
              time: time,
              onMenuPressed: onMenuPressed,
            ),

            // ==================== HEADING ====================
            Container(
              width: double.infinity,
              padding: const EdgeInsets.fromLTRB(14, 20, 14, 10),
              child: Text(
                'Squads',
                textAlign: TextAlign.center,
                style: GoogleFonts.bebasNeue(
                  fontSize: 38,
                  fontWeight: FontWeight.bold,
                  color: const Color.fromARGB(211, 255, 255, 255),
                  letterSpacing: 1.8,
                ),
              ),
            ),

            // ==================== CONTENT ====================
            Expanded(
              child: Container(
                width: double.infinity,
                color: Colors.black.withValues(alpha: 0.25),
                child: const Center(
                  child: Padding(
                    padding: EdgeInsets.all(24),
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Icon(Icons.groups, size: 64, color: Colors.white54),
                        SizedBox(height: 16),
                        Text(
                          'Coming soon',
                          style: TextStyle(fontSize: 20, fontWeight: FontWeight.bold, color: Colors.white),
                        ),
                      ],
                    ),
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
