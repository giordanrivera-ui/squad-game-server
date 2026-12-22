import 'dart:async';
import 'package:flutter/material.dart';
import 'vehicle_image.dart';

/// Overlay that presents two large choice squares.
/// With [options] (Fight / Run, or Search / Steal) each square is labelled, a
/// countdown runs, and the overlay stays up until the server's result arrives.
/// With [vehicleImage] a big picture is shown and the choices are stacked.
/// Without [options] the squares are blank and either tap closes the overlay.
class OperationDecisionOverlay extends StatefulWidget {
  final VoidCallback onDismiss;
  final VoidCallback? onLeftTap;
  final VoidCallback? onRightTap;
  final String? prompt;

  /// Two choices from the server: {id, label, detail}.
  final List<Map<String, dynamic>>? options;
  final int decisionMs;

  /// Name of the vehicle to show a picture of (e.g. "Motorcycle").
  final String? vehicleImage;
  final ValueChanged<String>? onChoose;

  const OperationDecisionOverlay({
    super.key,
    required this.onDismiss,
    this.onLeftTap,
    this.onRightTap,
    this.prompt,
    this.options,
    this.decisionMs = 0,
    this.vehicleImage,
    this.onChoose,
  });

  @override
  State<OperationDecisionOverlay> createState() => _OperationDecisionOverlayState();
}

class _OperationDecisionOverlayState extends State<OperationDecisionOverlay>
    with SingleTickerProviderStateMixin {
  late AnimationController _controller;
  late Animation<double> _scaleAnimation;
  late Animation<double> _fadeAnimation;

  // Closes the overlay if no result arrives this long after time runs out
  // (e.g. the connection dropped), so the player is never stuck on it.
  static const _resultWait = Duration(seconds: 6);

  Timer? _countdown;
  late final DateTime _deadline;
  int _secondsLeft = 0;
  String? _chosen;

  bool get _hasOptions => widget.options != null && widget.options!.length == 2;
  bool get _canChoose => _chosen == null && _secondsLeft > 0;

  @override
  void initState() {
    super.initState();
    _controller = AnimationController(
      duration: const Duration(milliseconds: 700),
      vsync: this,
    );
    _scaleAnimation = CurvedAnimation(parent: _controller, curve: Curves.elasticOut);
    _fadeAnimation = CurvedAnimation(parent: _controller, curve: Curves.easeOut);
    _controller.forward();

    if (_hasOptions) {
      _deadline = DateTime.now().add(Duration(milliseconds: widget.decisionMs));
      _secondsLeft = (widget.decisionMs / 1000).ceil();
      _countdown = Timer.periodic(const Duration(milliseconds: 200), (_) => _tick());
    }
  }

  void _tick() {
    final now = DateTime.now();
    if (now.isAfter(_deadline.add(_resultWait))) {
      _countdown?.cancel();
      widget.onDismiss();
      return;
    }
    final left = (_deadline.difference(now).inMilliseconds / 1000).ceil();
    final seconds = left < 0 ? 0 : left;
    if (seconds != _secondsLeft) setState(() => _secondsLeft = seconds);
  }

  void _choose(String id) {
    if (!_canChoose) return;
    setState(() => _chosen = id);
    widget.onChoose?.call(id);
  }

  @override
  void dispose() {
    _countdown?.cancel();
    _controller.dispose();
    super.dispose();
  }

  void _handleLeft() {
    widget.onLeftTap?.call();
    widget.onDismiss();
  }

  void _handleRight() {
    widget.onRightTap?.call();
    widget.onDismiss();
  }

  // Icon, color and border color of each choice, by its id from the server
  static const _styles = <String, (IconData, Color, Color)>{
    'fight': (Icons.sports_mma, Color(0xFF8E2A2A), Color(0xFFE57373)),
    'run': (Icons.directions_run, Color(0xFF2E7D32), Color(0xFF66BB6A)),
    'search': (Icons.search, Color(0xFF2E7D32), Color(0xFF66BB6A)),
    'steal': (Icons.two_wheeler, Color(0xFF8E2A2A), Color(0xFFE57373)),
  };

  List<Widget> _buildOptions() {
    // What the server does if the player doesn't answer in time
    final searches = widget.options!.any((o) => o['id'] == 'search');
    final stacked = widget.vehicleImage != null;
    final String status;
    if (_chosen != null) {
      status = 'Waiting to see what happens...';
    } else if (_secondsLeft > 0) {
      status = searches ? 'You will search it in $_secondsLeft' : 'You will run in $_secondsLeft';
    } else {
      status = searches ? 'Out of time. You search it!' : 'Out of time. You run!';
    }

    Widget card(Map<String, dynamic> option) {
      final id = option['id'] as String;
      final (icon, color, borderColor) = _styles[id] ?? _styles['run']!;
      return _OptionCard(
        label: option['label'] as String? ?? id,
        detail: option['detail'] as String? ?? '',
        icon: icon,
        color: color,
        borderColor: borderColor,
        wide: stacked,
        dimmed: _chosen != null ? _chosen != id : _secondsLeft == 0,
        onTap: _canChoose ? () => _choose(id) : null,
      );
    }

    return [
      if (stacked) ...[
        card(widget.options![0]),
        const SizedBox(height: 12),
        card(widget.options![1]),
      ] else IntrinsicHeight(
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Expanded(child: card(widget.options![0])),
            const SizedBox(width: 14),
            Expanded(child: card(widget.options![1])),
          ],
        ),
      ),
      const SizedBox(height: 18),
      Text(
        status,
        style: const TextStyle(fontSize: 15, color: Colors.orangeAccent),
        textAlign: TextAlign.center,
      ),
    ];
  }

  @override
  Widget build(BuildContext context) {
    // Both buttons must be visible while the countdown runs, so the picture only
    // gets the height they leave over. Short screens also drop the title and spacing.
    final screenHeight = MediaQuery.sizeOf(context).height;
    final compact = widget.vehicleImage != null && screenHeight < 740;
    final imageHeight = (screenHeight - (compact ? 430 : 530)).clamp(100.0, 340.0);

    return Material(
      color: Colors.transparent,
      child: Stack(
        children: [
          // Dimmed backdrop — intentionally not tappable
          Container(color: Colors.black.withOpacity(0.88)),

          Center(
            child: ScaleTransition(
              scale: _scaleAnimation,
              child: FadeTransition(
                opacity: _fadeAnimation,
                child: Container(
                  margin: EdgeInsets.symmetric(horizontal: compact ? 14 : 24, vertical: compact ? 8 : 24),
                  padding: EdgeInsets.symmetric(horizontal: compact ? 14 : 20, vertical: compact ? 14 : 28),
                  decoration: BoxDecoration(
                    color: const Color(0xFF1A2E1F),
                    borderRadius: BorderRadius.circular(24),
                    border: Border.all(color: const Color(0xFF4CAF50), width: 4),
                    boxShadow: [
                      BoxShadow(
                        color: const Color(0xFF4CAF50).withOpacity(0.5),
                        blurRadius: 40,
                        spreadRadius: 10,
                      ),
                    ],
                  ),
                  child: SingleChildScrollView(
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        if (!compact) const Text(
                          'Choose',
                          style: TextStyle(
                            fontSize: 26,
                            fontWeight: FontWeight.bold,
                            color: Colors.white,
                          ),
                        ),
                        if (widget.vehicleImage != null) ...[
                          if (!compact) const SizedBox(height: 14),
                          VehicleImage(name: widget.vehicleImage!, maxHeight: imageHeight),
                        ],
                        if (widget.prompt != null && widget.prompt!.isNotEmpty) ...[
                          const SizedBox(height: 16),
                          Text(
                            widget.prompt!,
                            style: const TextStyle(
                              fontSize: 16,
                              color: Colors.white70,
                              height: 1.35,
                            ),
                            textAlign: TextAlign.center,
                          ),
                        ],
                        SizedBox(height: compact ? 14 : 24),
                        if (_hasOptions) ..._buildOptions() else Row(
                          mainAxisAlignment: MainAxisAlignment.center,
                          children: [
                            _ChoiceSquare(
                              color: const Color(0xFF2E7D32),
                              borderColor: const Color(0xFF66BB6A),
                              onTap: _handleLeft,
                            ),
                            const SizedBox(width: 28),
                            _ChoiceSquare(
                              color: const Color(0xFF1B5E20),
                              borderColor: const Color(0xFF81C784),
                              onTap: _handleRight,
                            ),
                          ],
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _OptionCard extends StatelessWidget {
  final String label;
  final String detail;
  final IconData icon;
  final Color color;
  final Color borderColor;
  final bool wide; // icon beside the text instead of above it
  final bool dimmed;
  final VoidCallback? onTap;

  const _OptionCard({
    required this.label,
    required this.detail,
    required this.icon,
    required this.color,
    required this.borderColor,
    this.wide = false,
    required this.dimmed,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    final align = wide ? TextAlign.left : TextAlign.center;
    final texts = [
      Text(
        label,
        style: TextStyle(fontSize: wide ? 17 : 20, fontWeight: FontWeight.bold, color: Colors.white),
        textAlign: align,
      ),
      SizedBox(height: wide ? 3 : 6),
      Text(
        detail,
        style: const TextStyle(fontSize: 13, color: Colors.white70, height: 1.3),
        textAlign: align,
      ),
    ];

    return Opacity(
      opacity: dimmed ? 0.35 : 1,
      child: Material(
        color: color,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(20),
          side: BorderSide(color: borderColor, width: 3),
        ),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: onTap,
          child: Padding(
            padding: EdgeInsets.symmetric(horizontal: wide ? 14 : 10, vertical: wide ? 12 : 16),
            child: wide
                ? Row(
                    children: [
                      Icon(icon, size: 34, color: Colors.white),
                      const SizedBox(width: 12),
                      Expanded(
                        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: texts),
                      ),
                    ],
                  )
                : Column(
                    children: [
                      Icon(icon, size: 36, color: Colors.white),
                      const SizedBox(height: 8),
                      ...texts,
                    ],
                  ),
          ),
        ),
      ),
    );
  }
}

class _ChoiceSquare extends StatelessWidget {
  final Color color;
  final Color borderColor;
  final VoidCallback onTap;

  const _ChoiceSquare({
    required this.color,
    required this.borderColor,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: onTap,
      child: Container(
        width: 130,
        height: 130,
        decoration: BoxDecoration(
          color: color,
          borderRadius: BorderRadius.circular(20),
          border: Border.all(color: borderColor, width: 4),
          boxShadow: [
            BoxShadow(
              color: borderColor.withOpacity(0.45),
              blurRadius: 18,
              spreadRadius: 2,
            ),
          ],
        ),
      ),
    );
  }
}
