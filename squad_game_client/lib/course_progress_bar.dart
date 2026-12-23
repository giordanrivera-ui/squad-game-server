import 'package:flutter/material.dart';
import 'socket_service.dart';

// ==================== SETTINGS (adjust these) ====================
/// How long the bar takes to fill up from empty when it first appears.
const Duration _fillDuration = Duration(milliseconds: 700);

/// Time between two passes of the light that moves along the bar.
const Duration _shineDuration = Duration(milliseconds: 2200);

/// How bright that light is (0 = off, 1 = white).
const double _shineStrength = 0.45;

/// Progress of a course the player is taking. Fills up from empty when it
/// appears, then moves smoothly with the time left while a light passes over
/// the filled part. Without the animations if the phone reduces motion.
class CourseProgressBar extends StatefulWidget {
  /// Server time at which the course finishes.
  final int completionTime;
  final double totalMs;

  /// False if this bar was already shown, e.g. before it was scrolled away.
  final bool fillFromEmpty;
  final VoidCallback? onShown;

  const CourseProgressBar({
    super.key,
    required this.completionTime,
    required this.totalMs,
    this.fillFromEmpty = true,
    this.onShown,
  });

  @override
  State<CourseProgressBar> createState() => _CourseProgressBarState();
}

class _CourseProgressBarState extends State<CourseProgressBar> with TickerProviderStateMixin {
  late final AnimationController _fill = AnimationController(
    vsync: this,
    duration: _fillDuration,
    value: widget.fillFromEmpty ? 0 : 1,
  );
  late final AnimationController _shine = AnimationController(
    vsync: this,
    duration: _shineDuration,
  );

  @override
  void initState() {
    super.initState();
    widget.onShown?.call();
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (MediaQuery.disableAnimationsOf(context)) {
      _fill.value = 1;
      _shine.reset();
    } else {
      if (!_fill.isCompleted) _fill.forward();
      if (!_shine.isAnimating) _shine.repeat();
    }
  }

  @override
  void dispose() {
    _fill.dispose();
    _shine.dispose();
    super.dispose();
  }

  double get _progress {
    if (widget.totalMs <= 0) return 0;
    final remainingMs = widget.completionTime - SocketService().currentServerTime;
    return (1 - remainingMs / widget.totalMs).clamp(0.0, 1.0);
  }

  @override
  Widget build(BuildContext context) {
    return RepaintBoundary(
      child: AnimatedBuilder(
        animation: Listenable.merge([_fill, _shine]),
        builder: (context, _) {
          final double value = _progress * Curves.easeOutCubic.transform(_fill.value);
          return CustomPaint(
            foregroundPainter: _ShinePainter(value, _shine.value),
            child: LinearProgressIndicator(
              value: value,
              color: Colors.amber,
              backgroundColor: Colors.grey[700],
              minHeight: 12,
            ),
          );
        },
      ),
    );
  }
}

/// A soft light that passes over the filled part of the bar, left to right.
class _ShinePainter extends CustomPainter {
  final double progress;
  final double position;

  const _ShinePainter(this.progress, this.position);

  @override
  void paint(Canvas canvas, Size size) {
    if (progress <= 0 || position <= 0) return;

    const double lightWidth = 80;
    final filled = Rect.fromLTWH(0, 0, size.width * progress, size.height);
    // Starts just off the left end and leaves just past the right end
    final double left = -lightWidth + (filled.width + lightWidth) * position;
    final light = Rect.fromLTWH(left, 0, lightWidth, size.height);

    canvas.clipRect(filled);
    canvas.drawRect(
      light,
      Paint()
        ..shader = LinearGradient(
          colors: [
            Colors.white.withValues(alpha: 0),
            Colors.white.withValues(alpha: _shineStrength),
            Colors.white.withValues(alpha: 0),
          ],
        ).createShader(light),
    );
  }

  @override
  bool shouldRepaint(_ShinePainter old) =>
      old.progress != progress || old.position != position;
}
