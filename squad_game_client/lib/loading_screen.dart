import 'dart:async';
import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';
import 'socket_service.dart';
import 'terms_screen.dart';

/// Shown when the app starts, until the server has sent the player's data.
class LoadingScreen extends StatefulWidget {
  final VoidCallback onLoginAgain;

  const LoadingScreen({super.key, required this.onLoginAgain});

  @override
  State<LoadingScreen> createState() => _LoadingScreenState();
}

class _LoadingScreenState extends State<LoadingScreen> {
  // ==================== SETTINGS (adjust these) ====================
  static const _slowAfter = Duration(seconds: 10); // "Still connecting..."
  static const _giveUpAfter = Duration(seconds: 45); // error with Try again

  final _service = SocketService();
  Timer? _slowTimer;
  Timer? _giveUpTimer;
  bool _slow = false;
  bool _gaveUp = false;

  @override
  void initState() {
    super.initState();
    _startTimers();
    _service.loginAttempt.addListener(_onNewAttempt);
  }

  @override
  void dispose() {
    _service.loginAttempt.removeListener(_onNewAttempt);
    _slowTimer?.cancel();
    _giveUpTimer?.cancel();
    super.dispose();
  }

  void _onNewAttempt() => setState(_startTimers);

  void _startTimers() {
    _slow = false;
    _gaveUp = false;
    _slowTimer?.cancel();
    _giveUpTimer?.cancel();
    _slowTimer = Timer(_slowAfter, () => setState(() => _slow = true));
    _giveUpTimer = Timer(_giveUpAfter, () => setState(() => _gaveUp = true));
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: Listenable.merge([_service.loginStatus, _service.isConnected]),
      builder: (context, _) {
        final status = _service.loginStatus.value;
        if (status == LoginStatus.needsTerms) return TermsScreen(onLogOut: widget.onLoginAgain);
        if (status == LoginStatus.refused) {
          return LoadingView(
            title: 'Login failed',
            message: "The server couldn't confirm your login.",
            onTryAgain: _service.retryLogin,
            onLoginAgain: widget.onLoginAgain,
          );
        }
        if (status == LoginStatus.unreachable || _gaveUp) {
          return LoadingView(
            title: "Can't reach the server",
            message: 'Check your internet connection. The server may also be restarting.',
            onTryAgain: _service.retryLogin,
          );
        }
        return LoadingView(
          message: _slow
              ? 'Still connecting. This can take a little longer than usual...'
              : _service.isConnected.value
                  ? 'Loading your player...'
                  : 'Connecting to the server...',
        );
      },
    );
  }
}

/// How the loading screen looks. Shows a spinner, or the buttons when
/// [onTryAgain] is given.
class LoadingView extends StatelessWidget {
  final String? title;
  final String message;
  final VoidCallback? onTryAgain;
  final VoidCallback? onLoginAgain;

  const LoadingView({super.key, this.title, required this.message, this.onTryAgain, this.onLoginAgain});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.black,
      body: Container(
        width: double.infinity,
        height: double.infinity,
        decoration: const BoxDecoration(
          image: DecorationImage(image: AssetImage('assets/background.jpg'), fit: BoxFit.cover),
        ),
        child: ColoredBox(
          color: Colors.black.withValues(alpha: 0.45),
          child: SafeArea(
            child: Center(
              child: SingleChildScrollView(
                padding: const EdgeInsets.all(32),
                child: Column(
                  children: [
                    Text(
                      'SQUAD GAME',
                      textAlign: TextAlign.center,
                      style: GoogleFonts.bebasNeue(fontSize: 56, color: Colors.white, letterSpacing: 3),
                    ),
                    const SizedBox(height: 32),
                    if (onTryAgain == null)
                      const CircularProgressIndicator(color: Colors.orange)
                    else
                      const Icon(Icons.cloud_off, size: 48, color: Colors.orange),
                    const SizedBox(height: 24),
                    if (title != null) ...[
                      Text(
                        title!,
                        textAlign: TextAlign.center,
                        style: const TextStyle(color: Colors.white, fontSize: 20, fontWeight: FontWeight.bold),
                      ),
                      const SizedBox(height: 8),
                    ],
                    Text(
                      message,
                      textAlign: TextAlign.center,
                      style: const TextStyle(color: Colors.white70, fontSize: 16),
                    ),
                    if (onTryAgain != null) ...[
                      const SizedBox(height: 28),
                      ElevatedButton(
                        onPressed: onTryAgain,
                        style: ElevatedButton.styleFrom(
                          backgroundColor: Colors.orange,
                          foregroundColor: Colors.black87,
                          minimumSize: const Size(200, 48),
                        ),
                        child: const Text('Try again'),
                      ),
                    ],
                    if (onLoginAgain != null)
                      TextButton(
                        onPressed: onLoginAgain,
                        style: TextButton.styleFrom(foregroundColor: Colors.white, minimumSize: const Size(200, 48)),
                        child: const Text('Log in again'),
                      ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
