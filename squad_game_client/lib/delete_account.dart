import 'dart:async';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';
import 'auth_screen.dart';
import 'socket_service.dart';

// Permanently deleting the account. The server does the deleting (see
// accountDeletion.js); this asks for the password first, so nobody can do it
// with a phone that was left unlocked.

const Duration _answerTimeout = Duration(seconds: 60);

/// What the dialog asks of Firebase and the server, so tests can replace it.
class DeleteAccountService {
  const DeleteAccountService();

  /// Checks the password and returns a new login token. Throws if it is wrong.
  Future<String?> confirmPassword(String password) async {
    final user = FirebaseAuth.instance.currentUser!;
    await user.reauthenticateWithCredential(
      EmailAuthProvider.credential(email: user.email!, password: password),
    );
    return user.getIdToken(true);
  }

  /// Returns null once the account is deleted, otherwise what went wrong.
  Future<String?> deleteAccount(String idToken) async {
    final socket = SocketService().socket;
    if (socket == null || !socket.connected) return 'No connection. Check your internet and try again.';

    final answer = Completer<String?>();
    void onResult(dynamic data) {
      if (answer.isCompleted) return;
      final success = data is Map && data['success'] == true;
      answer.complete(success ? null : '${data is Map ? data['message'] : 'Something went wrong. Please try again.'}');
    }

    socket.on('delete-account-result', onResult);
    socket.emit('delete-account', {'idToken': idToken});
    try {
      return await answer.future.timeout(
        _answerTimeout,
        onTimeout: () => 'The server did not answer. Log in again to see if your account is gone.',
      );
    } finally {
      socket.off('delete-account-result', onResult);
    }
  }

  Future<void> leaveGame() async {
    SocketService().disconnect();
    await FirebaseAuth.instance.signOut();
  }
}

class DeleteAccountButton extends StatelessWidget {
  const DeleteAccountButton({super.key});

  @override
  Widget build(BuildContext context) {
    return TextButton.icon(
      onPressed: () => showDialog<void>(
        context: context,
        barrierDismissible: false,
        builder: (_) => const DeleteAccountDialog(),
      ),
      icon: const Icon(Icons.delete_forever, size: 20),
      label: const Text('Delete account'),
      style: TextButton.styleFrom(
        foregroundColor: const Color(0xFFEF9A9A),
        minimumSize: const Size(0, 48),
      ),
    );
  }
}

class DeleteAccountDialog extends StatefulWidget {
  final DeleteAccountService service;

  const DeleteAccountDialog({super.key, this.service = const DeleteAccountService()});

  @override
  State<DeleteAccountDialog> createState() => _DeleteAccountDialogState();
}

class _DeleteAccountDialogState extends State<DeleteAccountDialog> {
  final _password = TextEditingController();
  bool _deleting = false;
  String? _error;

  @override
  void dispose() {
    _password.dispose();
    super.dispose();
  }

  Future<void> _delete() async {
    if (_deleting) return;
    if (_password.text.isEmpty) {
      setState(() => _error = 'Enter your password.');
      return;
    }
    setState(() {
      _deleting = true;
      _error = null;
    });

    String? error;
    try {
      final idToken = await widget.service.confirmPassword(_password.text);
      error = idToken == null
          ? 'Something went wrong. Please try again.'
          : await widget.service.deleteAccount(idToken);
    } on FirebaseAuthException catch (e) {
      error = e.code == 'invalid-credential' || e.code == 'wrong-password' ? 'Wrong password.' : authErrorText(e);
    } catch (e) {
      error = authErrorText(e);
    }

    if (!mounted) return;
    if (error != null) {
      setState(() {
        _deleting = false;
        _error = error;
      });
      return;
    }

    final navigator = Navigator.of(context, rootNavigator: true);
    final messenger = ScaffoldMessenger.of(context);
    try {
      await widget.service.leaveGame();
    } catch (e) {
      debugPrint('Signing out after deleting the account failed: $e');
    }
    navigator.pushAndRemoveUntil(MaterialPageRoute(builder: (_) => const AuthScreen()), (_) => false);
    messenger.showSnackBar(
      const SnackBar(content: Text('Your account has been deleted.'), backgroundColor: Colors.green),
    );
  }

  @override
  Widget build(BuildContext context) {
    return PopScope(
      canPop: !_deleting,
      child: AlertDialog(
        scrollable: true,
        title: const Text('Delete your account?'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text(
              'This permanently deletes your login, character, money, items, businesses, messages and photo. '
              "It can't be undone.",
            ),
            const SizedBox(height: 12),
            const Text(
              'Your character names stay taken, and messages you sent stay in other players\' inboxes.',
              style: TextStyle(fontSize: 13),
            ),
            const SizedBox(height: 16),
            TextField(
              controller: _password,
              enabled: !_deleting,
              obscureText: true,
              autofillHints: const [AutofillHints.password],
              onSubmitted: (_) => _delete(),
              decoration: InputDecoration(
                labelText: 'Your password',
                errorText: _error,
                errorMaxLines: 3,
                border: const OutlineInputBorder(),
              ),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: _deleting ? null : () => Navigator.pop(context),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: _deleting ? null : _delete,
            style: FilledButton.styleFrom(backgroundColor: Colors.red[800], foregroundColor: Colors.white),
            child: _deleting
                ? const SizedBox(
                    width: 20,
                    height: 20,
                    child: CircularProgressIndicator(strokeWidth: 2.5, semanticsLabel: 'Deleting'),
                  )
                : const Text('Delete forever'),
          ),
        ],
      ),
    );
  }
}
