import 'package:flutter/material.dart';
import 'game_header.dart';
import 'socket_service.dart';

class BlackjackScreen extends StatelessWidget {
  final String time;
  final VoidCallback onMenuPressed;

  const BlackjackScreen({super.key, required this.time, required this.onMenuPressed});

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
          ],
        ),
      ),
    );
  }
}
