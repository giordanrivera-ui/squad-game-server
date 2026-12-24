import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';
import 'constants.dart';

const String privacyPolicyUrl = '${GameConstants.serverUrl}/privacy-policy';

/// Opens the privacy policy in the browser. The text is on the server, in
/// privacyPolicyPage.js. Google Play requires this link inside the app.
class PrivacyPolicyLink extends StatelessWidget {
  final Color color;

  const PrivacyPolicyLink({super.key, this.color = Colors.white70});

  Future<void> _open(BuildContext context) async {
    final messenger = ScaffoldMessenger.of(context);
    bool opened = false;
    try {
      opened = await launchUrl(Uri.parse(privacyPolicyUrl), mode: LaunchMode.externalApplication);
    } catch (e) {
      debugPrint('Could not open the privacy policy: $e');
    }
    if (!opened) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not open your browser. Visit $privacyPolicyUrl')));
    }
  }

  @override
  Widget build(BuildContext context) {
    return Semantics(
      link: true,
      child: TextButton(
        onPressed: () => _open(context),
        style: TextButton.styleFrom(foregroundColor: color, minimumSize: const Size(0, 48)),
        child: const Text('Privacy Policy', style: TextStyle(decoration: TextDecoration.underline)),
      ),
    );
  }
}
