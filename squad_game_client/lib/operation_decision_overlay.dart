import 'dart:async';
import 'package:flutter/material.dart';

/// Overlay that presents two large choice squares.
/// With [options] (Fight / Run) each square is labelled, a countdown runs, and
/// the overlay stays up until the server's result arrives.
/// Without [options] the squares are blank and either tap closes the overlay.
class OperationDecisionOverlay extends StatefulWidget {
  final VoidCallback onDismiss;
  final VoidCallback? onLeftTap;
  final VoidCallback? onRightTap;
  final String? prompt;

  /// Two choices from the server: {id, label, detail}.
  final List<Map<String, dynamic>>? options;
  final int decisionMs;
  final ValueChanged<String>? onChoose;

  const OperationDecisionOverlay({
    super.key,
    required this.onDismiss,
    this.onLeftTap,
    this.onRightTap,
    this.prompt,
    this.options,
    this.decisionMs = 0,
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

  List<Widget> _buildOptions() {
    final String status;
    if (_chosen != null) {
      status = 'Waiting to see what happens...';
    } else if (_secondsLeft > 0) {
      status = 'You will run in $_secondsLeft';
    } else {
      status = 'Out of time. You run!';
    }

    Widget card(Map<String, dynamic> option) {
      final id = option['id'] as String;
      final isFight = id == 'fight';
      return Expanded(
        child: _OptionCard(
          label: option['label'] as String? ?? id,
          detail: option['detail'] as String? ?? '',
          icon: isFight ? Icons.sports_mma : Icons.directions_run,
          color: isFight ? const Color(0xFF8E2A2A) : const Color(0xFF2E7D32),
          borderColor: isFight ? const Color(0xFFE57373) : const Color(0xFF66BB6A),
          dimmed: _chosen != null ? _chosen != id : _secondsLeft == 0,
          onTap: _canChoose ? () => _choose(id) : null,
        ),
      );
    }

    return [
      IntrinsicHeight(
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            card(widget.options![0]),
            const SizedBox(width: 14),
            card(widget.options![1]),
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
                  margin: const EdgeInsets.symmetric(horizontal: 24, vertical: 24),
                  padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 28),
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
                        const Text(
                          'Choose',
                          style: TextStyle(
                            fontSize: 26,
                            fontWeight: FontWeight.bold,
                            color: Colors.white,
                          ),
                        ),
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
                        const SizedBox(height: 24),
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
  final bool dimmed;
  final VoidCallback? onTap;

  const _OptionCard({
    required this.label,
    required this.detail,
    required this.icon,
    required this.color,
    required this.borderColor,
    required this.dimmed,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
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
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 16),
            child: Column(
              children: [
                Icon(icon, size: 36, color: Colors.white),
                const SizedBox(height: 8),
                Text(
                  label,
                  style: const TextStyle(fontSize: 20, fontWeight: FontWeight.bold, color: Colors.white),
                  textAlign: TextAlign.center,
                ),
                const SizedBox(height: 6),
                Text(
                  detail,
                  style: const TextStyle(fontSize: 13, color: Colors.white70, height: 1.3),
                  textAlign: TextAlign.center,
                ),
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
