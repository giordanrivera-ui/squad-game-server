import 'dart:math';
import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';

/// Draws glowing energy that flies from one widget to another, on top of [child].
/// Both widgets must be inside [child]. Call [EnergyTransferState.send] through
/// a GlobalKey to start it.
class EnergyTransfer extends StatefulWidget {
  final Widget child;

  const EnergyTransfer({super.key, required this.child});

  @override
  State<EnergyTransfer> createState() => EnergyTransferState();
}

class EnergyTransferState extends State<EnergyTransfer> with SingleTickerProviderStateMixin {
  // ==================== SETTINGS (adjust these) ====================
  static const _duration = Duration(milliseconds: 1100);
  static const _orbCount = 26;
  static const _maxBursts = 5; // fast tapping: the oldest burst is dropped

  final _random = Random();
  final _bursts = <_Burst>[];
  final _repaint = ValueNotifier<int>(0);
  late final Ticker _ticker = createTicker(_tick);
  Duration _now = Duration.zero;

  bool get isActive => _ticker.isActive;

  /// Sends energy from the widget at [from] to the widget at [to].
  void send({required BuildContext from, required BuildContext to, required Color color}) {
    if (MediaQuery.disableAnimationsOf(context)) return; // phone set to reduce motion

    final start = _rectOf(from);
    final end = _rectOf(to);
    if (start == null || end == null) return;

    if (!_ticker.isActive) {
      _now = Duration.zero;
      _ticker.start();
    }
    if (_bursts.length >= _maxBursts) _bursts.removeAt(0);
    _bursts.add(_Burst(
      startedAt: _now,
      button: start,
      target: end,
      color: color,
      orbs: List.generate(_orbCount, (_) => _Orb.random(_random, start, end)),
    ));
  }

  // Position of a widget inside this one, so the effect scrolls with the page.
  Rect? _rectOf(BuildContext other) {
    final box = other.findRenderObject();
    final self = context.findRenderObject();
    if (box is! RenderBox || self is! RenderBox || !box.hasSize) return null;
    return box.localToGlobal(Offset.zero, ancestor: self) & box.size;
  }

  void _tick(Duration elapsed) {
    _now = elapsed;
    _bursts.removeWhere((b) => elapsed - b.startedAt >= _duration);
    if (_bursts.isEmpty) _ticker.stop();
    _repaint.value++;
  }

  @override
  void dispose() {
    _ticker.dispose();
    _repaint.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Stack(
      children: [
        widget.child,
        Positioned.fill(
          child: IgnorePointer(
            child: RepaintBoundary(child: CustomPaint(painter: _EnergyPainter(this))),
          ),
        ),
      ],
    );
  }
}

class _Burst {
  final Duration startedAt;
  final Rect button;
  final Rect target;
  final Color color;
  final List<_Orb> orbs;

  _Burst({
    required this.startedAt,
    required this.button,
    required this.target,
    required this.color,
    required this.orbs,
  });
}

/// One ball of energy. It follows a curve from the button to the image.
class _Orb {
  final Offset from;
  final Offset bend;
  final Offset to;
  final double delay; // 0..0.35 of the whole effect
  final double size;

  _Orb(this.from, this.bend, this.to, this.delay, this.size);

  factory _Orb.random(Random r, Rect button, Rect target) {
    double spread(double amount) => (r.nextDouble() - 0.5) * 2 * amount;
    final from = button.center + Offset(spread(button.width * 0.38), spread(button.height * 0.3));
    final to = target.center + Offset(spread(target.width * 0.12), spread(target.height * 0.12));
    final bend = Offset.lerp(from, to, 0.45)! + Offset(spread(button.width * 0.5), 0);
    return _Orb(from, bend, to, r.nextDouble() * 0.35, 2.5 + r.nextDouble() * 3.5);
  }

  Offset at(double t) {
    final u = 1 - t;
    return from * (u * u) + bend * (2 * u * t) + to * (t * t);
  }
}

class _EnergyPainter extends CustomPainter {
  final EnergyTransferState state;

  _EnergyPainter(this.state) : super(repaint: state._repaint);

  // Orbs land between these two points of the effect; the image glows meanwhile.
  static const _flight = 0.5;
  static const _firstLanding = 0.5;

  @override
  void paint(Canvas canvas, Size size) {
    for (final burst in state._bursts) {
      final t = ((state._now - burst.startedAt).inMicroseconds / EnergyTransferState._duration.inMicroseconds)
          .clamp(0.0, 1.0);
      _paintButtonFlash(canvas, burst, t);
      _paintImageGlow(canvas, burst, t);
      for (final orb in burst.orbs) {
        _paintOrb(canvas, orb, burst.color, (t - orb.delay) / _flight);
      }
    }
  }

  void _paintButtonFlash(Canvas canvas, _Burst burst, double t) {
    final fade = 1 - t / 0.35;
    if (fade <= 0) return;
    canvas.drawRRect(
      RRect.fromRectAndRadius(burst.button, const Radius.circular(16)),
      Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = 3
        ..color = burst.color.withValues(alpha: 0.9 * fade),
    );
  }

  void _paintImageGlow(Canvas canvas, _Burst burst, double t) {
    final p = (t - _firstLanding) / (1 - _firstLanding);
    if (p <= 0 || p >= 1) return;
    final center = burst.target.center;
    final radius = burst.target.longestSide * 0.62;

    // Soft glow that swells and fades
    canvas.drawCircle(
      center,
      radius,
      Paint()
        ..shader = RadialGradient(
          colors: [burst.color.withValues(alpha: 0.6 * sin(p * pi)), burst.color.withValues(alpha: 0)],
        ).createShader(Rect.fromCircle(center: center, radius: radius)),
    );
    // Ring that spreads outward
    canvas.drawCircle(
      center,
      radius * (0.4 + 0.6 * p),
      Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = 3 * (1 - p)
        ..color = burst.color.withValues(alpha: 0.8 * (1 - p)),
    );
  }

  void _paintOrb(Canvas canvas, _Orb orb, Color color, double raw) {
    if (raw <= 0 || raw >= 1) return;
    // Fades in at the button and out inside the image
    final alpha = min(1.0, min(raw / 0.15, (1 - raw) / 0.12));

    // Short tail behind the orb, then the orb itself with a bright middle
    for (var i = 5; i >= 0; i--) {
      final back = raw - i * 0.025;
      if (back <= 0) continue;
      final strength = alpha * (1 - i / 6);
      final point = orb.at(Curves.easeInCubic.transform(back));
      final radius = orb.size * (1 - i * 0.12);
      canvas.drawCircle(point, radius * 2.2, Paint()..color = color.withValues(alpha: 0.18 * strength));
      canvas.drawCircle(point, radius, Paint()..color = color.withValues(alpha: 0.75 * strength));
      if (i == 0) canvas.drawCircle(point, radius * 0.5, Paint()..color = Colors.white.withValues(alpha: strength));
    }
  }

  @override
  bool shouldRepaint(_EnergyPainter oldDelegate) => oldDelegate.state != state;
}
