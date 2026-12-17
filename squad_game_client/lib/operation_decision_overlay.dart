import 'package:flutter/material.dart';

/// Overlay that presents two large choice squares.
/// It can only be dismissed by tapping one of the squares.
/// For now both taps simply close the overlay; nothing triggers it yet.
class OperationDecisionOverlay extends StatefulWidget {
  final VoidCallback onDismiss;
  final VoidCallback? onLeftTap;
  final VoidCallback? onRightTap;
  final String? prompt;

  const OperationDecisionOverlay({
    super.key,
    required this.onDismiss,
    this.onLeftTap,
    this.onRightTap,
    this.prompt,
  });

  @override
  State<OperationDecisionOverlay> createState() => _OperationDecisionOverlayState();
}

class _OperationDecisionOverlayState extends State<OperationDecisionOverlay>
    with SingleTickerProviderStateMixin {
  late AnimationController _controller;
  late Animation<double> _scaleAnimation;
  late Animation<double> _fadeAnimation;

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
  }

  @override
  void dispose() {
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
                  margin: const EdgeInsets.symmetric(horizontal: 24),
                  padding: const EdgeInsets.all(28),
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
                      Row(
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
        ],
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
