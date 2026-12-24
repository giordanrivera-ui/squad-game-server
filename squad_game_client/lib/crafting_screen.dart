import 'package:flutter/material.dart';
import 'game_header.dart';
import 'socket_service.dart';

/// Skill needed before Crafting appears in the side menu.
const int craftingSkillRequired = 12;

/// From this much Skill, the profile's Skill bar shows where Crafting unlocks.
const int craftingHintFromSkill = 9;

// Crafting screen (side menu → Crafting). Empty for now.
class CraftingScreen extends StatelessWidget {
  final String time;
  final VoidCallback onMenuPressed;

  const CraftingScreen({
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
            const Expanded(child: SizedBox.expand()),
          ],
        ),
      ),
    );
  }
}
