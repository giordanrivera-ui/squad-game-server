import 'package:flutter/material.dart';
import 'dart:async';

// The small notification boxes at the bottom right: Peter the Beggar and Big winner.
//
// - A box shrinks and turns translucent after 17 seconds and disappears after 25.
// - Tapping a box shows it in full for 3 seconds.
// - Swiping it to the right removes it, with 4 seconds to undo.
// - A new box pushes the one already there up and makes it small. That box keeps
//   its own times.

// One notification.
class Sighting {
  final String kind; // a new one replaces an older one of the same kind
  final String title;
  final IconData icon;
  final String message;
  final String? footer;

  const Sighting({
    required this.kind,
    required this.title,
    required this.icon,
    required this.message,
    this.footer,
  });
}

// Shows all current notifications, the newest at the bottom.
class SightingStack extends StatefulWidget {
  final ValueNotifier<List<Sighting>> sightings; // oldest first

  const SightingStack({super.key, required this.sightings});

  @override
  State<SightingStack> createState() => _SightingStackState();
}

class _SightingStackState extends State<SightingStack> {
  static const _moveTime = Duration(milliseconds: 350);

  // Already gone for the player; their space is closing so the others slide down.
  final Set<Sighting> _leaving = {};

  void _remove(Sighting sighting) {
    _leaving.remove(sighting);
    widget.sightings.value = widget.sightings.value.where((s) => s != sighting).toList();
  }

  @override
  Widget build(BuildContext context) {
    return Positioned(
      bottom: MediaQuery.of(context).padding.bottom + 10,
      right: 20,
      child: ValueListenableBuilder<List<Sighting>>(
        valueListenable: widget.sightings,
        builder: (context, sightings, _) {
          final showing = sightings.where((s) => !_leaving.contains(s)).toList();
          return Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              for (final sighting in sightings)
                // Its space opens and closes gradually, which moves the box above it
                TweenAnimationBuilder<double>(
                  key: ObjectKey(sighting),
                  tween: Tween(begin: 0, end: _leaving.contains(sighting) ? 0 : 1),
                  duration: _moveTime,
                  curve: Curves.easeInOut,
                  onEnd: () {
                    if (_leaving.contains(sighting)) _remove(sighting);
                  },
                  builder: (context, space, child) => Align(
                    alignment: Alignment.bottomRight,
                    widthFactor: 1,
                    heightFactor: space,
                    child: child,
                  ),
                  child: Padding(
                    padding: EdgeInsets.only(top: sighting == sightings.first ? 0 : 10),
                    child: _SightingBox(
                      sighting: sighting,
                      hidden: _leaving.contains(sighting),
                      pushedUp: showing.isNotEmpty && sighting != showing.last,
                      onDismiss: () => setState(() => _leaving.add(sighting)),
                    ),
                  ),
                ),
            ],
          );
        },
      ),
    );
  }
}

class _SightingBox extends StatefulWidget {
  final Sighting sighting;
  final bool hidden;
  final bool pushedUp; // a newer box is below this one
  final VoidCallback onDismiss;

  const _SightingBox({
    required this.sighting,
    required this.hidden,
    required this.pushedUp,
    required this.onDismiss,
  });

  @override
  State<_SightingBox> createState() => _SightingBoxState();
}

class _SightingBoxState extends State<_SightingBox> with SingleTickerProviderStateMixin {
  Timer? _timer;
  Timer? _diminishTimer;
  Timer? _restoreTimer;
  Timer? _undoTimer;

  late AnimationController _controller;
  late Animation<double> _scaleAnimation;
  late Animation<double> _fadeAnimation;

  bool _isDiminished = false;
  bool _isUserExpanded = false;
  bool _isSwipedAway = false;

  // Diminished state values
  static const double _diminishedScale = 0.85;
  static const double _diminishedOpacity = 0.78;

  static const double _undoSize = 48;

  @override
  void initState() {
    super.initState();

    _controller = AnimationController(
      duration: const Duration(milliseconds: 550),
      vsync: this,
    );

    _scaleAnimation = CurvedAnimation(
      parent: _controller,
      curve: Curves.elasticOut,
    );

    _fadeAnimation = CurvedAnimation(
      parent: _controller,
      curve: Curves.easeOut,
    );

    _controller.forward();

    // 25-second auto-dismiss
    _timer = Timer(const Duration(seconds: 25), widget.onDismiss);

    // 17-second diminish trigger
    _diminishTimer = Timer(const Duration(seconds: 17), () => setState(() => _isDiminished = true));
  }

  void _handleTap() {
    if (_isUserExpanded || _isSwipedAway) return;

    setState(() => _isUserExpanded = true);

    _restoreTimer?.cancel();
    _restoreTimer = Timer(const Duration(seconds: 3), () => setState(() => _isUserExpanded = false));
  }

  void _onSwipedAway(DismissDirection direction) {
    _restoreTimer?.cancel();
    setState(() {
      _isSwipedAway = true;
      _isUserExpanded = false;
    });

    // Permanently dismiss after 4 seconds
    _undoTimer?.cancel();
    _undoTimer = Timer(const Duration(seconds: 4), widget.onDismiss);
  }

  void _undoSwipe() {
    _undoTimer?.cancel();
    setState(() => _isSwipedAway = false);
  }

  @override
  void didUpdateWidget(_SightingBox oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.hidden) _cancelTimers();
  }

  void _cancelTimers() {
    _timer?.cancel();
    _diminishTimer?.cancel();
    _restoreTimer?.cancel();
    _undoTimer?.cancel();
  }

  @override
  void dispose() {
    _cancelTimers();
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Visibility(
      visible: !widget.hidden,
      maintainSize: true,
      maintainAnimation: true,
      maintainState: true,
      // Moves the box above smoothly when this one is swiped away or brought back
      child: AnimatedSize(
        duration: const Duration(milliseconds: 250),
        alignment: Alignment.bottomRight,
        clipBehavior: Clip.none,
        child: _isSwipedAway ? _buildUndo() : _buildBox(context),
      ),
    );
  }

  Widget _buildUndo() {
    return GestureDetector(
      onTap: _undoSwipe,
      child: Container(
        width: _undoSize,
        height: _undoSize,
        decoration: BoxDecoration(
          color: Colors.black87,
          shape: BoxShape.circle,
          border: Border.all(color: Colors.orangeAccent, width: 1.5),
        ),
        child: const Icon(
          Icons.undo_rounded,
          color: Colors.orangeAccent,
          size: 24,
        ),
      ),
    );
  }

  Widget _buildBox(BuildContext context) {
    final screenWidth = MediaQuery.of(context).size.width;
    final cardWidth = screenWidth > 400 ? 250.0 : screenWidth * 0.50;
    final sighting = widget.sighting;

    final bool small = !_isUserExpanded && (_isDiminished || widget.pushedUp);
    final bool translucent = !_isUserExpanded && _isDiminished;

    return ScaleTransition(
      scale: _scaleAnimation,
      alignment: Alignment.bottomRight,
      child: FadeTransition(
        opacity: _fadeAnimation,
        child: Dismissible(
          key: ObjectKey(sighting),
          direction: DismissDirection.startToEnd, // Swipe right to dismiss
          resizeDuration: null, // AnimatedSize closes the space instead
          onDismissed: _onSwipedAway,
          child: GestureDetector(
            onTap: _handleTap,
            child: AnimatedScale(
              scale: small ? _diminishedScale : 1.0,
              alignment: Alignment.centerRight,
              duration: const Duration(milliseconds: 400),
              curve: Curves.easeInOut,
              child: AnimatedOpacity(
                opacity: translucent ? _diminishedOpacity : 1.0,
                duration: const Duration(milliseconds: 400),
                curve: Curves.easeInOut,
                child: Material(
                  color: Colors.transparent,
                  elevation: 12,
                  child: Container(
                    width: cardWidth,
                    padding: const EdgeInsets.all(12),
                    decoration: BoxDecoration(
                      color: const Color(0xFF2C2416),
                      borderRadius: BorderRadius.circular(18),
                      border: Border.all(
                        color: Colors.orangeAccent.withValues(alpha: 0.65),
                        width: 1.8,
                      ),
                      boxShadow: [
                        BoxShadow(
                          color: Colors.black.withValues(alpha: 0.55),
                          blurRadius: 20,
                          offset: const Offset(0, 8),
                          spreadRadius: 2,
                        ),
                      ],
                    ),
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        // Header
                        Row(
                          children: [
                            Container(
                              padding: const EdgeInsets.all(6),
                              decoration: BoxDecoration(
                                color: Colors.orangeAccent.withValues(alpha: 0.15),
                                borderRadius: BorderRadius.circular(10),
                              ),
                              child: Icon(
                                sighting.icon,
                                color: Colors.orangeAccent,
                                size: 20,
                              ),
                            ),
                            const SizedBox(width: 12),
                            Expanded(
                              child: Text(
                                sighting.title,
                                style: const TextStyle(
                                  color: Colors.orangeAccent,
                                  fontSize: 16,
                                  fontWeight: FontWeight.w700,
                                  letterSpacing: 0.3,
                                ),
                              ),
                            ),
                          ],
                        ),

                        const SizedBox(height: 12),

                        // Message
                        Text(
                          sighting.message,
                          style: const TextStyle(
                            color: Colors.white70,
                            fontSize: 12,
                            fontWeight: FontWeight.w400,
                          ),
                        ),

                        if (sighting.footer != null)
                          Align(
                            alignment: Alignment.centerRight,
                            child: Text(
                              sighting.footer!,
                              style: const TextStyle(
                                color: Colors.white24,
                                fontSize: 12,
                                fontStyle: FontStyle.italic,
                              ),
                            ),
                          ),
                      ],
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
