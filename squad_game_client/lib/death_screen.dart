import 'package:flutter/material.dart';

/// Covers the game while the player is dead, and stays until the login screen
/// opens for the new life.
class DeathScreen extends StatelessWidget {
  final bool starting; // the new life is being prepared
  final VoidCallback onStartNewLife;

  const DeathScreen({super.key, required this.starting, required this.onStartNewLife});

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
