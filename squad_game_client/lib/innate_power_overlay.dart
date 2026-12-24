import 'dart:math';
import 'dart:ui' as ui;
import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';
import 'package:google_fonts/google_fonts.dart';

/// Shown once, when the player's innate power awakens. The player looks at their
/// own hands while energy flows into them, and then reads what they unlocked.
///
/// [rewards] is `innatePowerIntro` from the server (dna.js), so the numbers here
/// always match what was given.
class InnatePowerOverlay extends StatefulWidget {
  final Map<String, dynamic> rewards;
  final VoidCallback onDismiss;

  const InnatePowerOverlay({super.key, required this.rewards, required this.onDismiss});

  @override
  State<InnatePowerOverlay> createState() => _InnatePowerOverlayState();
}

// ==================== TIMELINE (seconds) ====================
const double _riseEnd = 1.4; //      the hands are up
const double _energyStart = 2.6; //  energy starts flowing in
const double _energyEnd = 5.0; //    fully charged, the fists close
const double _burstAt = 5.9; //      the fists open and the power bursts out
const double _textAt = 6.3; //       the text appears

const _energyColor = Color(0xFF4FD8FF);

/// 0 before [from], 1 after [to], smooth in between.
double _ramp(double t, double from, double to) =>
    Curves.easeInOut.transform(((t - from) / (to - from)).clamp(0.0, 1.0));

class _InnatePowerOverlayState extends State<InnatePowerOverlay> with SingleTickerProviderStateMixin {
  late final Ticker _ticker;
  final _time = ValueNotifier<double>(0);
  double _skipped = 0; // seconds jumped over by tapping
  bool _started = false;

  @override
  void initState() {
    super.initState();
    _ticker = createTicker((elapsed) => _time.value = elapsed.inMicroseconds / 1e6 + _skipped);
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_started) return;
    _started = true;
    if (MediaQuery.of(context).disableAnimations) {
      _time.value = _textAt + 3; // straight to the end, without movement
    } else {
      _ticker.start();
    }
  }

  @override
  void dispose() {
    _ticker.dispose();
    _time.dispose();
    super.dispose();
  }

  // The first tap skips to the burst, the next one closes.
  void _onTap() {
    if (_time.value >= _textAt + 0.8) {
      widget.onDismiss();
    } else if (_time.value < _burstAt) {
      _skipped += _burstAt - _time.value;
      _time.value = _burstAt;
    }
  }

  List<String> get _rewardLines {
    int n(String key) => (widget.rewards[key] as num?)?.toInt() ?? 0;
    return [
      if (n('attributePoints') > 0) '+${n('attributePoints')} attribute points to allocate',
      if (n('maxHealth') > 0) '+${n('maxHealth')} max health',
      if (n('strength') > 0) '+${n('strength')} Strength',
      if (n('stealth') > 0) '+${n('stealth')} Stealth',
      if (n('crewPowerPercent') > 0) '+${n('crewPowerPercent')}% crew power when you lead special ops',
      if (n('itemUsePercent') > 0) '${n('itemUsePercent')}% success when you use Epinephrine or BPC-157 on yourself',
    ];
  }

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: _onTap,
      child: Material(
        type: MaterialType.transparency,
        child: ValueListenableBuilder<double>(
          valueListenable: _time,
          child: _buildText(),
          builder: (context, t, text) => Opacity(
            opacity: (t / 0.6).clamp(0.0, 1.0),
            child: Stack(
              fit: StackFit.expand,
              children: [
                const ColoredBox(color: Color(0xF2050608)),
                RepaintBoundary(child: CustomPaint(painter: _HandsPainter(t))),
                SafeArea(
                  child: Align(
                    alignment: Alignment.topCenter,
                    child: FractionallySizedBox(
                      heightFactor: 1 - _HandsPainter.screenShare,
                      child: Opacity(
                        opacity: _ramp(t, _textAt, _textAt + 0.8),
                        child: Transform.translate(
                          offset: Offset(0, 16 * (1 - _ramp(t, _textAt, _textAt + 0.8))),
                          child: text,
                        ),
                      ),
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  // Shrinks as a whole if the screen is too small for it.
  Widget _buildText() {
    return LayoutBuilder(
      builder: (context, box) => Center(
        child: FittedBox(
          fit: BoxFit.scaleDown,
          child: SizedBox(
            width: min(box.maxWidth - 40, 440),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                const SizedBox(height: 12),
                Text(
                  'Innate power unlocked',
                  textAlign: TextAlign.center,
                  style: GoogleFonts.bebasNeue(
                    fontSize: 38,
                    height: 1,
                    letterSpacing: 1.5,
                    color: Colors.white,
                    shadows: const [Shadow(color: _energyColor, blurRadius: 18)],
                  ),
                ),
                const SizedBox(height: 10),
                const Text(
                  'You have unlocked the innate power within you.',
                  textAlign: TextAlign.center,
                  style: TextStyle(fontSize: 16, color: Colors.white70),
                ),
                const SizedBox(height: 16),
                for (final line in _rewardLines)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 6),
                    child: Text(
                      line,
                      textAlign: TextAlign.center,
                      style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w600, color: _energyColor),
                    ),
                  ),
                const SizedBox(height: 10),
                const Text('Tap anywhere to continue', style: TextStyle(fontSize: 13, color: Colors.white54)),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

// ==================== HANDS ====================
/// Draws both hands small and scales them up without smoothing, so they look like
/// the game's pixel art. All sizes below are in those big pixels.
class _HandsPainter extends CustomPainter {
  final double t;
  const _HandsPainter(this.t);

  /// Part of the screen's height, from the bottom, that belongs to the hands.
  static const screenShare = 0.58;

  static const _outline = Color(0xFF1C0D0A);
  static const _shadow = Color(0xFF8A5038);
  static const _skin = Color(0xFFC08A62);
  static const _light = Color(0xFFDDB088);
  static const _crease = Color(0xFF7A4430);

  // Index, middle, ring and little finger: where it starts, bone lengths,
  // half width and how far it leans outwards.
  static const _fingers = [
    (base: Offset(-12.5, -37), bones: [14.0, 9.5, 7.5], r: 4.3, lean: -0.15),
    (base: Offset(-3.8, -39.5), bones: [15.5, 10.5, 8.0], r: 4.5, lean: -0.03),
    (base: Offset(5.0, -38.5), bones: [14.5, 9.8, 7.5], r: 4.3, lean: 0.08),
    (base: Offset(13.0, -34), bones: [11.0, 7.5, 6.5], r: 3.7, lean: 0.22),
  ];

  double get _energy => t < _burstAt
      ? _ramp(t, _energyStart, _energyEnd)
      : 0.8 + 0.2 * sin((t - _burstAt) * 2.2);
  double get _fist => _ramp(t, _energyEnd, _energyEnd + 0.45) * (1 - _ramp(t, _burstAt, _burstAt + 0.3));
  // 1 at the burst, then fades away
  double get _burst => t < _burstAt ? 0 : pow(1 - ((t - _burstAt) / 0.9).clamp(0.0, 1.0), 2).toDouble();

  @override
  void paint(Canvas canvas, Size size) {
    if (size.isEmpty) return;
    final artHeight = size.height * screenShare;
    final pixel = max(1.0, min(artHeight / 135, size.width / 134));
    final w = (size.width / pixel).ceil(), h = (size.height / pixel).ceil();

    final recorder = ui.PictureRecorder();
    _paintArt(Canvas(recorder), w.toDouble(), h.toDouble());
    final picture = recorder.endRecording();
    final image = picture.toImageSync(w, h);
    // Lined up with the bottom of the screen, where the arms come in
    canvas.drawImageRect(
      image,
      Rect.fromLTWH(0, 0, w.toDouble(), h.toDouble()),
      Rect.fromLTWH(0, size.height - h * pixel, w * pixel, h * pixel),
      Paint()..filterQuality = FilterQuality.none,
    );
    image.dispose();
    picture.dispose();

    if (_burst > 0) {
      canvas.drawRect(Offset.zero & size, Paint()..color = _energyColor.withValues(alpha: 0.3 * _burst));
    }
  }

  void _paintArt(Canvas canvas, double w, double h) {
    final rise = Curves.easeOutCubic.transform((t / _riseEnd).clamp(0.0, 1.0));
    final breath = sin(t * 1.3) * 1.2;
    final shake = _fist > 0.6 ? sin(t * 70) * 0.7 : 0.0;
    final wrists = [
      for (final side in [-1.0, 1.0])
        Offset(w / 2 + side * (32 - 2 * _fist) + shake, h - 44 + (1 - rise) * 125 + breath * side + breath),
    ];
    final palms = [for (final wrist in wrists) wrist.translate(0, -24)];

    // Glow behind the hands
    for (final palm in palms) {
      final radius = 48 + 22 * _burst;
      canvas.drawCircle(
        palm,
        radius,
        Paint()
          ..shader = ui.Gradient.radial(palm, radius, [
            _energyColor.withValues(alpha: 0.42 * _energy),
            _energyColor.withValues(alpha: 0),
          ]),
      );
    }

    _paintHand(canvas, wrists[0], mirrored: false);
    _paintHand(canvas, wrists[1], mirrored: true);
    _paintParticles(canvas, palms, w, h);

    // Shockwave
    if (_burst > 0) {
      final p = ((t - _burstAt) / 0.9).clamp(0.0, 1.0);
      canvas.drawCircle(
        Offset(w / 2, palms[0].dy),
        10 + p * w * 0.6,
        Paint()
          ..isAntiAlias = false
          ..style = PaintingStyle.stroke
          ..strokeWidth = 3 * (1 - p) + 1
          ..color = Colors.white.withValues(alpha: 0.7 * _burst),
      );
    }
  }

  // The left hand, seen from the palm. The right hand is its mirror image.
  void _paintHand(Canvas canvas, Offset wrist, {required bool mirrored}) {
    // While they are examined, the hands turn a little, each in its own rhythm
    final own = mirrored ? 1.3 : 0.0;
    final examine = 1 - _ramp(t, _energyEnd - 0.4, _energyEnd);
    final calm = t > _burstAt ? 0.35 : examine;
    final turn = 0.13 + sin(t * 1.25 + own) * 0.10 * calm;
    final width = 1 - 0.16 * calm * (0.5 + 0.5 * sin(t * 1.7 + own * 2));

    canvas.save();
    canvas.translate(wrist.dx, wrist.dy);
    if (mirrored) canvas.scale(-1, 1);
    canvas.rotate(turn);
    canvas.scale(width, 1);

    // Arm and palm
    final arm = Path()
      ..moveTo(-10.5, -4)
      ..quadraticBezierTo(-12, 20, -19, 75)
      ..lineTo(17, 75)
      ..quadraticBezierTo(13, 20, 10.5, -4)
      ..close();
    final palm = Path()
      ..moveTo(-10.5, 1)
      ..quadraticBezierTo(-17, -10, -17.5, -22)
      ..lineTo(-17, -37)
      ..quadraticBezierTo(-12, -43, -3, -42.5)
      ..quadraticBezierTo(10, -43, 17, -35)
      ..quadraticBezierTo(18, -16, 10.5, 1)
      ..close();
    _shape(canvas, arm);
    _shape(canvas, palm);
    // Join them: no line across the wrist, only a small fold
    _line(canvas, const Offset(-9, 1), const Offset(9, 1), _skin, 5);
    _line(canvas, const Offset(-7, 0), const Offset(6, 1), _crease, 1);

    // Fingers, then the thumb in front of them when the fist is closed
    final paths = <List<Offset>>[];
    final curls = <double>[];
    for (var i = 0; i < _fingers.length; i++) {
      final f = _fingers[i];
      final ripple = max(0.0, sin(t * 2.3 - i * 0.75 + own)) * 0.26 * (t > _riseEnd * 0.6 ? calm : 0);
      curls.add(min(1.0, 0.08 + ripple + _fist));
      final joints = _curl(f.base, f.bones, f.lean, curls[i]);
      _digit(canvas, joints, f.r);
      paths.add(joints);
    }

    // The fingers grow out of the palm: skin over the outlines where they meet
    for (var i = 1; i < _fingers.length; i++) {
      _line(canvas, _fingers[i - 1].base.translate(0, 2.5), _fingers[i].base.translate(0, 2.5), _skin, 8.4);
    }

    // Muscles of the palm, and its lines
    final fill = Paint()..isAntiAlias = false;
    canvas.drawOval(Rect.fromCenter(center: const Offset(-8, -13), width: 13, height: 21), fill..color = _light);
    canvas.drawOval(Rect.fromCenter(center: const Offset(10, -15), width: 7, height: 20), fill..color = _light);
    canvas.drawOval(Rect.fromCenter(center: const Offset(0, -35), width: 26, height: 5), fill..color = _light);
    _curve(canvas, const Offset(-14, -27), const Offset(1, -25), const Offset(-1, -3));
    _curve(canvas, const Offset(-14, -28), const Offset(2, -27), const Offset(11, -18));
    _curve(canvas, const Offset(-5, -35), const Offset(4, -28), const Offset(15, -29));

    // Fingers folded into a fist lie over the palm
    for (var i = 0; i < _fingers.length; i++) {
      if (curls[i] > 0.5) _digit(canvas, paths[i].sublist(1), _fingers[i].r * 0.92);
    }
    final thumbCurl = _fist;
    final thumb = <Offset>[const Offset(-11, -12)];
    for (final (length, open, closed) in [(13.0, -0.95, -0.25), (10.5, -0.62, 0.95), (8.0, -0.45, 1.35)]) {
      final angle = ui.lerpDouble(open + 0.05 * sin(t * 1.9 + own) * calm, closed, thumbCurl)!;
      thumb.add(thumb.last + Offset(sin(angle), -cos(angle)) * length);
    }
    _digit(canvas, thumb, 4.9);
    // The thumb grows out of the palm: no outline where they meet
    _line(canvas, const Offset(-8.5, -8), const Offset(-9, -12), _light, 9);

    // Energy running up the arm and into every finger
    if (_energy > 0) {
      const middle = Offset(0, -22);
      for (final tip in [...paths, thumb]) {
        final vein = Path()..moveTo(tip.first.dx * 0.5, 75);
        vein.quadraticBezierTo(-tip.first.dx * 0.5, 35, tip.first.dx * 0.25, 2);
        vein.quadraticBezierTo(middle.dx, middle.dy, tip.first.dx, tip.first.dy);
        for (final joint in tip.skip(1)) {
          vein.lineTo(joint.dx, joint.dy);
        }
        _paintVein(canvas, vein, own + tip.first.dx);
      }
      canvas.drawCircle(
        middle,
        13,
        Paint()
          ..blendMode = BlendMode.plus
          ..shader = ui.Gradient.radial(middle, 13, [
            Colors.white.withValues(alpha: 0.75 * _energy),
            _energyColor.withValues(alpha: 0),
          ]),
      );
    }
    canvas.restore();
  }

  /// The joints of a finger bent by [curl] (0 = straight, 1 = fist). Bones that bend
  /// towards the player look shorter, and past 90 degrees they fold over the palm.
  List<Offset> _curl(Offset base, List<double> bones, double lean, double curl) {
    const bend = [1.25, 1.65, 0.75]; // how far each joint can bend
    final joints = [base];
    var angle = 0.0;
    for (var i = 0; i < bones.length; i++) {
      angle += bend[i] * curl;
      final seen = bones[i] * cos(angle);
      joints.add(joints.last + Offset(sin(lean) * seen, -cos(lean) * seen));
    }
    return joints;
  }

  void _digit(Canvas canvas, List<Offset> joints, double r) {
    void bones(Color color, double width, Offset shift) {
      for (var i = 1; i < joints.length; i++) {
        final thin = 1 - 0.09 * (i - 1); // narrower towards the tip
        _line(canvas, joints[i - 1] + shift, joints[i] + shift, color, width * thin);
      }
    }

    bones(_outline, r * 2 + 2.4, Offset.zero);
    bones(_shadow, r * 2, Offset.zero);
    bones(_skin, r * 2 - 1.8, const Offset(-0.9, 0));
    bones(_light, r * 0.75, Offset(-r * 0.35, 0));
    for (final joint in joints.sublist(1, joints.length - 1)) {
      _line(canvas, joint.translate(-r * 0.6, 0), joint.translate(r * 0.6, 0), _crease, 1);
    }
  }

  void _shape(Canvas canvas, Path path) {
    canvas.drawPath(
      path,
      Paint()
        ..isAntiAlias = false
        ..style = PaintingStyle.stroke
        ..strokeJoin = StrokeJoin.round
        ..strokeWidth = 2.6
        ..color = _outline,
    );
    canvas.drawPath(path, Paint()..isAntiAlias = false..color = _shadow);
    canvas.save();
    canvas.clipPath(path, doAntiAlias: false);
    canvas.drawPath(path.shift(const Offset(-3.5, 0)), Paint()..isAntiAlias = false..color = _skin);
    canvas.restore();
  }

  void _line(Canvas canvas, Offset a, Offset b, Color color, double width) {
    canvas.drawLine(
      a,
      b,
      Paint()
        ..isAntiAlias = false
        ..strokeCap = StrokeCap.round
        ..strokeWidth = width
        ..color = color,
    );
  }

  void _curve(Canvas canvas, Offset from, Offset bend, Offset to) {
    canvas.drawPath(
      Path()
        ..moveTo(from.dx, from.dy)
        ..quadraticBezierTo(bend.dx, bend.dy, to.dx, to.dy),
      Paint()
        ..isAntiAlias = false
        ..style = PaintingStyle.stroke
        ..strokeWidth = 1
        ..color = _crease,
    );
  }

  void _paintVein(Canvas canvas, Path vein, double seed) {
    final metric = vein.computeMetrics().first;
    // Fills from the arm to the fingertips while the energy flows in
    final filled = metric.length * (t < _burstAt ? _energy : 1);
    final part = metric.extractPath(0, filled);
    final flicker = 0.75 + 0.25 * sin(t * 9 + seed);
    final paint = Paint()
      ..isAntiAlias = false
      ..style = PaintingStyle.stroke
      ..strokeJoin = StrokeJoin.round;
    canvas.drawPath(part, paint..strokeWidth = 2.6..color = _energyColor.withValues(alpha: 0.45 * flicker));
    canvas.drawPath(part, paint..strokeWidth = 1..color = Colors.white.withValues(alpha: 0.85 * flicker));
    // A brighter pulse that keeps travelling up
    final head = ((t * 0.7 + seed * 0.07) % 1) * filled;
    canvas.drawPath(metric.extractPath(max(0, head - 7), head), paint..strokeWidth = 3..color = Colors.white);
  }

  void _paintParticles(Canvas canvas, List<Offset> palms, double w, double h) {
    if (_energy <= 0) return;
    final paint = Paint()..isAntiAlias = false;
    final random = Random(7); // the same particles in every frame
    for (var i = 0; i < 80; i++) {
      final angle = random.nextDouble() * 2 * pi;
      final distance = 45 + random.nextDouble() * 60;
      final speed = 0.45 + random.nextDouble() * 0.45;
      final phase = random.nextDouble();
      final big = random.nextDouble() < 0.3;
      final palm = palms[i % 2];
      final p = (t * speed + phase) % 1;

      final Offset at;
      final double alpha;
      if (t < _burstAt) {
        // Drawn into the hands along a curve
        final left = distance * (1 - p * p);
        at = palm + Offset(cos(angle + p * 1.6), sin(angle + p * 1.6)) * left;
        alpha = min(1, p * 4) * _energy;
      } else {
        // After the burst, sparks rise from the hands
        at = palm + Offset(cos(angle) * 24 + sin(t * 2 + i) * 3, 10 - p * distance);
        alpha = (1 - p) * 0.8;
        if (i > 44) continue;
      }
      paint.color = (big ? Colors.white : _energyColor).withValues(alpha: alpha.clamp(0.0, 1.0));
      canvas.drawRect(Rect.fromLTWH(at.dx.floorToDouble(), at.dy.floorToDouble(), big ? 2 : 1, big ? 2 : 1), paint);
    }
  }

  @override
  bool shouldRepaint(_HandsPainter old) => old.t != t;
}
