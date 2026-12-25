import 'package:flutter/material.dart';
import 'auth_screen.dart';
import 'legal_links.dart';
import 'socket_service.dart';

/// Shown when the server says the player has to agree to the terms of use first:
/// a new account, or new terms. The server sends the main rules (termsOfUse.js).
class TermsScreen extends StatelessWidget {
  final VoidCallback onLogOut;

  const TermsScreen({super.key, required this.onLogOut});

  @override
  Widget build(BuildContext context) {
    final service = SocketService();
    final terms = service.termsToAccept;
    final summary = terms['summary'];

    return AuthLayout(
      subtitle: terms['changed'] == true ? 'Our Terms of Use have changed' : 'Before you play',
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const Text(
            'The main rules',
            style: TextStyle(color: Colors.white, fontSize: 20, fontWeight: FontWeight.bold),
          ),
          const SizedBox(height: 12),
          if (summary is List)
            for (final rule in summary)
              Padding(
                padding: const EdgeInsets.only(bottom: 10),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Icon(Icons.check, color: Colors.orange, size: 20),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Text('$rule', style: const TextStyle(color: Colors.white, fontSize: 15, height: 1.35)),
                    ),
                  ],
                ),
              ),
          const LegalLinks(),
          const SizedBox(height: 8),
          const Text(
            'By tapping "I agree", you accept the Terms of Use.',
            textAlign: TextAlign.center,
            style: TextStyle(color: Colors.white70, fontSize: 14, height: 1.4),
          ),
          const SizedBox(height: 12),
          AuthButton(label: 'I agree', loading: false, onPressed: service.acceptTerms),
          const SizedBox(height: 4),
          TextButton(
            onPressed: onLogOut,
            style: TextButton.styleFrom(foregroundColor: Colors.white70, minimumSize: const Size(0, 48)),
            child: const Text('Log out'),
          ),
        ],
      ),
    );
  }
}
