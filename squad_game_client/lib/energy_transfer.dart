import 'dart:math';
import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';

// ==================== SETTINGS (adjust these) ====================
/// How one kind of energy effect looks. All times except [duration] are parts
/// of the whole effect (0 = start, 1 = end).
class _EnergyStyle {
  final Duration duration;
  final int orbs;
  final double orbSize; // 1 = normal
  final double lastStart; // when the last orb leaves the button
  final double flight; // how long one orb flies
  final double impact; // when the image starts to glow
  final double glow; // size of the glow, 1 = normal
  final int rings;
  final int sparks; // fly out of the image on impact
  final double arc; // how far above a straight line the orbs fly

  const _EnergyStyle({
    required this.duration,
    required this.orbs,
    required this.orbSize,
    required this.lastStart,
    required this.flight,
    required this.impact,
    required this.glow,
    required this.rings,
    required this.sparks,
    this.arc = 0,
  });
}

/// Every training.
const _normalStyle = _EnergyStyle(
  duration: Duration(milliseconds: 1100),
  orbs: 26,
  orbSize: 1,
  lastStart: 0.35,
  flight: 0.5,
  impact: 0.5,
  glow: 1,
  rings: 1,
  sparks: 0,
);

/// Training that unlocks a bonus.
const _bonusStyle = _EnergyStyle(
  duration: Duration(milliseconds: 2400),
  orbs: 70,
  orbSize: 1.5,
  lastStart: 0.25,
  flight: 0.28,
  impact: 0.43,
  glow: 2.2,
  rings: 3,
  sparks: 44,
);

/// One ball, for adding an attribute point.
const _ballStyle = _EnergyStyle(
  duration: Duration(milliseconds: 850),
  orbs: 1,
  orbSize: 1.5,
  lastStart: 0,
  flight: 0.7,
  impact: 0.66,
  glow: 2.8,
  rings: 1,
  sparks: 0,
  arc: 90,
);

/// Mixed into the energy of a bonus.
const _bonusGold = Color(0xFFFFD740);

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
  static const _maxBursts = 5; // fast tapping: the oldest burst is dropped

  final _random = Random();
  final _bursts = <_Burst>[];
  final _repaint = ValueNotifier<int>(0);
  late final Ticker _ticker;
  Duration _now = Duration.zero;

  bool get isActive => _ticker.isActive;

  /// Sends energy from the widget at [from] to the widget at [to]. With [bonus]
  /// it is bigger and longer; with [ball] it is one ball. [onImpact] runs when it
  /// hits the target. Returns false if nothing was sent (then it never runs).
  bool send({
    required BuildContext from,
    required BuildContext to,
    required Color color,
    bool bonus = false,
    bool ball = false,
    VoidCallback? onImpact,
  }) {
    if (MediaQuery.disableAnimationsOf(context)) return false; // phone set to reduce motion

    final start = _rectOf(from);
    final end = _rectOf(to);
    if (start == null || end == null) return false;

    if (!_ticker.isActive) {
      _now = Duration.zero;
      _ticker.start();
    }
    if (_bursts.length >= _maxBursts) {
      final oldest = _bursts.indexWhere((b) => b.style != _bonusStyle);
      final dropped = _bursts.removeAt(oldest < 0 ? 0 : oldest);
      if (!dropped.hasHit) dropped.onImpact?.call();
    }
    final style = ball ? _ballStyle : (bonus ? _bonusStyle : _normalStyle);
    _bursts.add(_Burst(
      startedAt: _now,
      button: start,
      target: end,
      color: color,
      style: style,
      onImpact: onImpact,
      orbs: List.generate(style.orbs, (_) => _Orb.random(_random, start, end, style)),
      sparks: List.generate(style.sparks, (_) => _Spark.random(_random, end)),
    ));
    return true;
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
    for (final burst in _bursts.toList()) {
      if (!burst.hasHit && burst.progressAt(elapsed) >= burst.style.impact) {
        burst.hasHit = true;
        burst.onImpact?.call();
      }
    }
    _bursts.removeWhere((b) => b.progressAt(elapsed) >= 1);
    if (_bursts.isEmpty) _ticker.stop();
    _repaint.value++;
  }

  @override
  void initState() {
    super.initState();
    // Not created on first use: that could be in dispose, which is too late
    _ticker = createTicker(_tick);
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
  final _EnergyStyle style;
  final VoidCallback? onImpact;
  final List<_Orb> orbs;
  final List<_Spark> sparks;
  bool hasHit = false;

  _Burst({
    required this.startedAt,
    required this.button,
    required this.target,
    required this.color,
    required this.style,
    required this.onImpact,
    required this.orbs,
    required this.sparks,
  });

  double progressAt(Duration now) =>
      ((now - startedAt).inMicroseconds / style.duration.inMicroseconds).clamp(0.0, 1.0);
}

/// One ball of energy. It follows a curve from the button to the image.
class _Orb {
  final Offset from;
  final Offset bend;
  final Offset to;
  final double delay;
  final double size;
  final bool gold;

  _Orb(this.from, this.bend, this.to, this.delay, this.size, this.gold);

  factory _Orb.random(Random r, Rect button, Rect target, _EnergyStyle style) {
    if (style == _ballStyle) {
      final from = button.center, to = target.center;
      return _Orb(from, Offset.lerp(from, to, 0.5)! - Offset(0, style.arc), to, 0, 5.5 * style.orbSize, false);
    }
    double spread(double amount) => (r.nextDouble() - 0.5) * 2 * amount;
    final from = button.center + Offset(spread(button.width * 0.38), spread(button.height * 0.3));
    final to = target.center + Offset(spread(target.width * 0.12), spread(target.height * 0.12));
    final bend = Offset.lerp(from, to, 0.45)! + Offset(spread(button.width * 0.5), 0);
    return _Orb(
      from,
      bend,
      to,
      r.nextDouble() * style.lastStart,
      (2.5 + r.nextDouble() * 3.5) * style.orbSize,
      style == _bonusStyle && r.nextDouble() < 0.4,
    );
  }

  Offset at(double t) {
    final u = 1 - t;
    return from * (u * u) + bend * (2 * u * t) + to * (t * t);
  }
}

/// One spark that shoots out of the image when a bonus hits it.
class _Spark {
  final Offset direction; // also holds how far it flies
  final double size;
  final bool gold;

  _Spark(this.direction, this.size, this.gold);

  factory _Spark.random(Random r, Rect target) {
    final distance = target.longestSide * (0.7 + r.nextDouble() * 0.9);
    return _Spark(
      Offset.fromDirection(r.nextDouble() * 2 * pi, distance),
      1.5 + r.nextDouble() * 2.5,
      r.nextBool(),
    );
  }
}

class _EnergyPainter extends CustomPainter {
  final EnergyTransferState state;

  _EnergyPainter(this.state) : super(repaint: state._repaint);

  @override
  void paint(Canvas canvas, Size size) {
    for (final burst in state._bursts) {
      final t = burst.progressAt(state._now);
      _paintButtonFlash(canvas, burst, t);
      _paintImageGlow(canvas, burst, t);
      for (final orb in burst.orbs) {
        _paintOrb(canvas, orb, orb.gold ? _bonusGold : burst.color, (t - orb.delay) / burst.style.flight);
      }
      _paintSparks(canvas, burst, t);
    }
  }

  void _paintButtonFlash(Canvas canvas, _Burst burst, double t) {
    final fade = 1 - t / 0.35;
    if (fade <= 0) return;
    canvas.drawRRect(
      RRect.fromRectAndRadius(burst.button, Radius.circular(burst.style == _ballStyle ? 24 : 16)),
      Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = 3 * burst.style.orbSize
        ..color = burst.color.withValues(alpha: 0.9 * fade),
    );
  }

  void _paintImageGlow(Canvas canvas, _Burst burst, double t) {
    final p = (t - burst.style.impact) / (1 - burst.style.impact);
    if (p <= 0 || p >= 1) return;
    final center = burst.target.center;
    final radius = burst.target.longestSide * 0.62 * burst.style.glow;

    // Soft glow that swells and fades
    canvas.drawCircle(
      center,
      radius,
      Paint()
        ..shader = RadialGradient(
          colors: [burst.color.withValues(alpha: 0.6 * sin(p * pi)), burst.color.withValues(alpha: 0)],
        ).createShader(Rect.fromCircle(center: center, radius: radius)),
    );
    // Rings that spread outward, one after the other
    for (var i = 0; i < burst.style.rings; i++) {
      final delay = i * 0.18;
      final q = (p - delay) / (1 - delay);
      if (q <= 0) continue;
      canvas.drawCircle(
        center,
        radius * (0.4 + 0.6 * q),
        Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = 3 * burst.style.orbSize * (1 - q)
          ..color = (i.isOdd ? _bonusGold : burst.color).withValues(alpha: 0.8 * (1 - q)),
      );
    }
  }

  void _paintSparks(Canvas canvas, _Burst burst, double t) {
    final p = (t - burst.style.impact) / (1 - burst.style.impact);
    if (burst.sparks.isEmpty || p <= 0 || p >= 1) return;
    final center = burst.target.center;

    // Short white flash at the moment of impact
    final flash = 1 - p / 0.25;
    if (flash > 0) {
      final radius = burst.target.longestSide * 0.9;
      canvas.drawCircle(
        center,
        radius,
        Paint()
          ..shader = RadialGradient(
            colors: [Colors.white.withValues(alpha: 0.85 * flash), Colors.white.withValues(alpha: 0)],
          ).createShader(Rect.fromCircle(center: center, radius: radius)),
      );
    }

    // Sparks shoot out fast, slow down and fade
    for (final spark in burst.sparks) {
      final color = spark.gold ? _bonusGold : burst.color;
      final head = center + spark.direction * Curves.easeOutCubic.transform(p);
      final tail = center + spark.direction * Curves.easeOutCubic.transform(max(0, p - 0.06));
      canvas.drawLine(
        tail,
        head,
        Paint()
          ..strokeWidth = spark.size
          ..strokeCap = StrokeCap.round
          ..color = color.withValues(alpha: 1 - p),
      );
      canvas.drawCircle(head, spark.size * 2.2, Paint()..color = color.withValues(alpha: 0.25 * (1 - p)));
    }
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

/// Makes [child] swell and settle again when [EnergyPulseState.pulse] is called.
class EnergyPulse extends StatefulWidget {
  final Widget child;

  const EnergyPulse({super.key, required this.child});

  @override
  State<EnergyPulse> createState() => EnergyPulseState();
}

class EnergyPulseState extends State<EnergyPulse> with SingleTickerProviderStateMixin {
  late final AnimationController _controller = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 900),
  );
  late final Animation<double> _scale = TweenSequence<double>([
    TweenSequenceItem(tween: Tween(begin: 1.0, end: 1.3).chain(CurveTween(curve: Curves.easeOut)), weight: 20),
    TweenSequenceItem(tween: Tween(begin: 1.3, end: 1.0).chain(CurveTween(curve: Curves.elasticOut)), weight: 80),
  ]).animate(_controller);

  void pulse() => _controller.forward(from: 0);

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => ScaleTransition(scale: _scale, child: widget.child);
}
