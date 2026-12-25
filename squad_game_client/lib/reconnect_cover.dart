import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';
import 'socket_service.dart';
import 'terms_screen.dart';

/// Covers the whole game (every screen and pop-up) while the connection to the
/// server is lost, until the player is logged in again. The game stays open
/// underneath, so the player continues where they left off.
class ReconnectCover extends StatefulWidget {
  final Widget child;
  final VoidCallback onLoginAgain;

  const ReconnectCover({super.key, required this.child, required this.onLoginAgain});

  @override
  State<ReconnectCover> createState() => _ReconnectCoverState();
}

class _ReconnectCoverState extends State<ReconnectCover> with WidgetsBindingObserver {
  // ==================== SETTINGS (adjust these) ====================
  static const _showAfter = Duration(seconds: 2);   // quick reconnects show nothing
  static const _slowAfter = Duration(seconds: 10);  // "This can take about a minute"
  static const _giveUpAfter = Duration(minutes: 2); // "Try again" button
  static const _retryAfter = Duration(seconds: 3);  // wait before the next round of attempts

  final _service = SocketService();
  Timer? _showTimer;
  Timer? _slowTimer;
  Timer? _giveUpTimer;
  Timer? _retryTimer;
  bool _lost = false;    // taps are blocked as soon as this is true
  bool _visible = false;
  bool _slow = false;
  bool _gaveUp = false;
  bool _showingTerms = false; // new terms of use came out while playing
  bool _inForeground = true;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _service.loginStatus.addListener(_onChange);
    _service.inGame.addListener(_onChange);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _service.loginStatus.removeListener(_onChange);
    _service.inGame.removeListener(_onChange);
    _cancelTimers();
    super.dispose();
  }

  void _cancelTimers() {
    _showTimer?.cancel();
    _slowTimer?.cancel();
    _giveUpTimer?.cancel();
    _retryTimer?.cancel();
  }

  void _startWaiting({bool showNow = false}) {
    _cancelTimers();
    _visible = showNow;
    _slow = false;
    _gaveUp = false;
    if (!_inForeground) return; // starts when the player comes back to the app
    _showTimer = Timer(_showAfter, () => setState(() => _visible = true));
    _slowTimer = Timer(_slowAfter, () => setState(() => _slow = true));
    _giveUpTimer = Timer(_giveUpAfter, () {
      _retryTimer?.cancel();
      setState(() => _gaveUp = true);
    });
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused) {
      _inForeground = false;
      _cancelTimers();
    } else if (state == AppLifecycleState.resumed && !_inForeground) {
      _inForeground = true;
      if (_lost && !_showingTerms) setState(_startWaiting); // the game screen starts reconnecting
    }
  }

  void _onChange() {
    // A screen being opened or closed can cause this; setState must wait then.
    if (SchedulerBinding.instance.schedulerPhase == SchedulerPhase.persistentCallbacks) {
      SchedulerBinding.instance.addPostFrameCallback((_) => _update());
    } else {
      _update();
    }
  }

  void _update() {
    if (!mounted) return;
    final status = _service.loginStatus.value;
    final lost = _service.inGame.value && status != LoginStatus.ready;

    if (!lost) {
      if (!_lost) return;
      _cancelTimers();
      setState(() => _lost = _visible = _showingTerms = false);
      return;
    }

    final needsTerms = status == LoginStatus.needsTerms;
    setState(() {
      if (needsTerms) {
        _cancelTimers(); // reading them can take as long as they want
      } else if (!_lost || _showingTerms) {
        _startWaiting(showNow: _showingTerms);
      }
      _lost = true;
      _showingTerms = needsTerms;
    });

    // The connection library stops after a few attempts, but a sleeping server
    // can need longer: start another round until it is time to give up.
    _retryTimer?.cancel();
    if (status == LoginStatus.unreachable && _inForeground && !_gaveUp) {
      _retryTimer = Timer(_retryAfter, _service.retryLogin);
    }
  }

  void _tryAgain() {
    setState(() => _startWaiting(showNow: true));
    _service.retryLogin();
  }

  @override
  Widget build(BuildContext context) {
    final refused = _service.loginStatus.value == LoginStatus.refused;
    return Stack(
      children: [
        // Also closes the keyboard and keeps it away from the game while covered
        ExcludeFocus(excluding: _lost, child: widget.child),
        if (_lost)
          Positioned.fill(
            child: BlockSemantics(
              child: AbsorbPointer(
                absorbing: !(_visible || refused || _showingTerms),
                child: _showingTerms
                    ? TermsScreen(onLogOut: widget.onLoginAgain)
                    : _visible || refused ? _cover(refused) : const ColoredBox(color: Colors.transparent),
              ),
            ),
          ),
      ],
    );
  }

  Widget _cover(bool refused) {
    final failed = refused || _gaveUp;
    final title = refused ? 'Login failed' : _gaveUp ? "Can't reach the server" : 'Reconnecting...';
    final message = refused
        ? "The server couldn't confirm your login."
        : _gaveUp
            ? 'Check your internet connection and try again.'
            : _slow
                ? 'Still trying. This can take about a minute.'
                : null;

    return Material(
      color: Colors.black.withValues(alpha: 0.8),
      child: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(32),
            child: Column(
              children: [
                if (failed)
                  const Icon(Icons.cloud_off, size: 48, color: Colors.orange)
                else
                  const CircularProgressIndicator(color: Colors.orange),
                const SizedBox(height: 24),
                Text(
                  title,
                  textAlign: TextAlign.center,
                  style: const TextStyle(color: Colors.white, fontSize: 20, fontWeight: FontWeight.bold),
                ),
                if (message != null) ...[
                  const SizedBox(height: 8),
                  Text(
                    message,
                    textAlign: TextAlign.center,
                    style: const TextStyle(color: Colors.white70, fontSize: 16),
                  ),
                ],
                if (failed) ...[
                  const SizedBox(height: 28),
                  ElevatedButton(
                    onPressed: _tryAgain,
                    style: ElevatedButton.styleFrom(
                      backgroundColor: Colors.orange,
                      foregroundColor: Colors.black87,
                      minimumSize: const Size(200, 48),
                    ),
                    child: const Text('Try again'),
                  ),
                ],
                if (refused)
                  TextButton(
                    onPressed: widget.onLoginAgain,
                    child: const Text('Log in again', style: TextStyle(color: Colors.white70)),
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
