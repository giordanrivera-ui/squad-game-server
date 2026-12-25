import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';
import 'constants.dart';

/// Opens the terms of use and the privacy policy in the browser. The texts are on
/// the server (termsOfUse.js and privacyPolicyPage.js). Google Play requires these
/// links inside the app.
class LegalLinks extends StatelessWidget {
  const LegalLinks({super.key});

  @override
  Widget build(BuildContext context) {
    return const Wrap(
      alignment: WrapAlignment.center,
      children: [
        _LegalLink('Terms of Use', '${GameConstants.serverUrl}/terms'),
        _LegalLink('Privacy Policy', '${GameConstants.serverUrl}/privacy-policy'),
      ],
    );
  }
}

class _LegalLink extends StatelessWidget {
  final String label;
  final String url;

  const _LegalLink(this.label, this.url);

  Future<void> _open(BuildContext context) async {
    final messenger = ScaffoldMessenger.of(context);
    bool opened = false;
    try {
      opened = await launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication);
    } catch (e) {
      debugPrint('Could not open $url: $e');
    }
    if (!opened) {
      messenger.showSnackBar(SnackBar(content: Text('Could not open your browser. Visit $url')));
    }
  }

  @override
  Widget build(BuildContext context) {
    return Semantics(
      link: true,
      child: TextButton(
        onPressed: () => _open(context),
        style: TextButton.styleFrom(foregroundColor: Colors.white70, minimumSize: const Size(0, 48)),
        child: Text(label, style: const TextStyle(decoration: TextDecoration.underline)),
      ),
    );
  }
}
