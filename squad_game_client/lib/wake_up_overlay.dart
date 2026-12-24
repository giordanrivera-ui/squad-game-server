import 'dart:ui' as ui;
import 'package:flutter/material.dart';

/// Plays once over the dashboard after the loading screen, as if the player is
/// waking up: closed eyelids blink open while the blurry view gets sharp.
/// Tapping skips it, unless [canSkip] is false (a player's very first time).
/// Players who turned animations off on their device don't see it.
class WakeUpOverlay extends StatefulWidget {
  final VoidCallback onDone;
  final bool canSkip;

  const WakeUpOverlay({super.key, required this.onDone, this.canSkip = true});

  @override
  State<WakeUpOverlay> createState() => _WakeUpOverlayState();
}

class _WakeUpOverlayState extends State<WakeUpOverlay> with SingleTickerProviderStateMixin {
  // ==================== SETTINGS (adjust these) ====================
  static const _length = Duration(milliseconds: 3200);
  static const _startBlur = 12.0;
  static const _startDarkness = 0.5; // 0 = none, 1 = black

  // How far the eyes are open: 0 = closed, 1 = fully open.
  // The last number of each step is how much of the time it takes.
  static final _eyes = TweenSequence<double>([
    _step(0, 0, 10),
    _step(0, 0.2, 16), // first peek
    _step(0.2, 0, 10),
    _step(0, 0, 4),
    _step(0, 0.42, 18), // second try
    _step(0.42, 0.08, 9),
    _step(0.08, 1, 33), // fully awake
  ]);

  static TweenSequenceItem<double> _step(double from, double to, double weight) => TweenSequenceItem(
        tween: Tween(begin: from, end: to).chain(CurveTween(curve: Curves.easeInOut)),
        weight: weight,
      );

  late final AnimationController _controller;
  bool _started = false;
  bool _done = false;

  @override
  void initState() {
    super.initState();
    _controller = AnimationController(vsync: this, duration: _length);
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_started) return;
    _started = true;
    if (MediaQuery.disableAnimationsOf(context)) {
      WidgetsBinding.instance.addPostFrameCallback((_) => _finish());
    } else {
      _controller.forward().then((_) => _finish());
    }
  }

  void _finish() {
    if (_done || !mounted) return;
    _done = true;
    widget.onDone();
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (MediaQuery.disableAnimationsOf(context)) return const SizedBox.shrink();
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: () {
        if (widget.canSkip) _finish();
      },
      child: AnimatedBuilder(
        animation: _controller,
        builder: (context, _) {
          final unfocused = 1 - Curves.easeIn.transform(_controller.value);
          final blur = _startBlur * unfocused;
          return ClipRect(
            child: BackdropFilter(
              enabled: blur > 0.1,
              filter: ui.ImageFilter.blur(sigmaX: blur, sigmaY: blur),
              child: CustomPaint(
                size: Size.infinite,
                painter: _EyelidPainter(
                  open: _eyes.transform(_controller.value),
                  darkness: _startDarkness * unfocused,
                ),
              ),
            ),
          );
        },
      ),
    );
  }
}

class _EyelidPainter extends CustomPainter {
  final double open;
  final double darkness;

  const _EyelidPainter({required this.open, required this.darkness});

  static const _softness = 12.0; // blur of the eyelid edges
  static const _margin = 40.0; // hides the soft edge when fully closed or open

  @override
  void paint(Canvas canvas, Size size) {
    canvas.drawRect(Offset.zero & size, Paint()..color = Colors.black.withValues(alpha: darkness));

    final middle = size.height / 2;
    final curve = size.height * 0.16 * (open * 5).clamp(0.0, 1.0);
    // Where the upper eyelid ends at the sides of the screen
    final edge = ui.lerpDouble(middle + _margin, -_margin, open)!;

    final upperLid = Path()
      ..moveTo(-_margin, -size.height)
      ..lineTo(-_margin, edge)
      ..quadraticBezierTo(size.width / 2, edge - curve * 2, size.width + _margin, edge)
      ..lineTo(size.width + _margin, -size.height)
      ..close();
    final paint = Paint()
      ..color = Colors.black
      ..maskFilter = const MaskFilter.blur(BlurStyle.normal, _softness);

    canvas.drawPath(upperLid, paint);
    // The lower eyelid is the same shape, upside down
    canvas.translate(0, size.height);
    canvas.scale(1, -1);
    canvas.drawPath(upperLid, paint);
  }

  @override
  bool shouldRepaint(_EyelidPainter old) => old.open != open || old.darkness != darkness;
}
