import 'package:flutter/material.dart';
import 'dart:math';
import 'socket_service.dart';
import 'vehicle_image.dart';

class OperationResultOverlay extends StatefulWidget {
  final String operation;
  final int money;
  final String message;

  // Which worn armor was destroyed (already part of [message]).
  final String armorNotice;
  final int actualDamage;
  final int totalDefense;
  final Map<String, dynamic>? stolenWeapon;
  final Map<String, dynamic>? stolenVehicle;
  final Map<String, dynamic>? epinephrine;
  // 'epinephrine', 'weapon' or 'fight' if it would have failed without marksmanship
  final String? thanksToMarksmanship;
  final Map<String, dynamic>? bpc157;
  final int bulletsStolen;
  final bool failed; // lost a fight or failed to steal the motorbike: red, and no cash line
  final VoidCallback onDismiss;

  const OperationResultOverlay({
    super.key,
    required this.operation,
    required this.money,
    required this.message,
    this.armorNotice = '',
    required this.actualDamage,
    required this.totalDefense,
    this.stolenWeapon,
    this.stolenVehicle,
    this.epinephrine,
    this.thanksToMarksmanship,
    this.bpc157,
    this.bulletsStolen = 0,
    this.failed = false,
    required this.onDismiss,
  });

  @override
  State<OperationResultOverlay> createState() => _OperationResultOverlayState();
}

class _OperationResultOverlayState extends State<OperationResultOverlay>
    with SingleTickerProviderStateMixin {
  late AnimationController _controller;
  late Animation<double> _scaleAnimation;
  late Animation<double> _fadeAnimation;

  final List<Particle> _particles = [];
  bool _showTapHint = false;

  // ==================== Store the message once ====================
  String? _displayMessage;

  @override
  void initState() {
    super.initState();

    _controller = AnimationController(
      duration: const Duration(milliseconds: 850),
      vsync: this,
    );

    _scaleAnimation = CurvedAnimation(parent: _controller, curve: Curves.elasticOut);
    _fadeAnimation = CurvedAnimation(parent: _controller, curve: Curves.easeOut);

    _controller.forward();

    for (int i = 0; i < (widget.failed ? 0 : 40); i++) {
      _particles.add(Particle());
    }

    // ==================== Generate custom message ONLY ONCE ====================
    if (widget.operation == "Mug a passerby") {
      _displayMessage = _getCustomMugMessage(widget.money) + widget.armorNotice;
    } else {
      _displayMessage = widget.message;
    }

    Future.delayed(const Duration(milliseconds: 1600), () {
      if (mounted) setState(() => _showTapHint = true);
    });
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  // ==================== Check if player has Street Tactics ====================
  bool _hasStreetTactics() {
    final courses = SocketService().coursesNotifier.value;
    return courses.any((c) =>
        c['id'] == 'street-tactics' && c['status'] == 'completed');
  }

  // ==================== Custom messages for Mug a passerby ====================
  String _getCustomMugMessage(int money) {
    final hasStreetTactics = _hasStreetTactics();
    final random = Random();

    String baseMessage;

    if (!hasStreetTactics) {
      if (money >= 10 && money <= 30) {
        baseMessage = random.nextBool()
            ? "The passerby you mugged barely had any money. You didn't recognize this because of your lack of street tactics"
            : "While searching the passerby they made a run for it. You barely got anything from them";
      } else if (money >= 31 && money <= 70) {
        baseMessage = random.nextBool()
            ? "You mugged an office worker who sits down all day. Easy target. If only they carried more cash..."
            : "The target was giving you all the cash they had but a group of people were turning the corner and you were nearly seen. You got away ASAP.";
      } else if (money >= 71 && money <= 100) {
        baseMessage = random.nextBool()
            ? "You mugged quite a wealthy person, but if you had better street tactics you would've recognized the wealthier person you passed by."
            : "The person you mugged had too much to lose. They readily gave up their entire wallet.";
      } else {
        baseMessage = "You mugged a passerby.";
      }
    } else {
      if (money >= 20 && money <= 40) {
        baseMessage = random.nextBool()
            ? "You didn't realize that the target had spent most of their money before you got to them. Maybe you need more advanced street tactics?"
            : "The target was quite strong, while you were eyeing the cash, they resisted and got away.";
      } else if (money >= 41 && money <= 85) {
        baseMessage = random.nextBool()
            ? "Just as the target took out their wallet, the conditions were just right for a clean and quick robbery. You saw no need to milk them for more money."
            : "While the target was emptying their pockets, a barking dog startled you and you made a run for it.";
      } else if (money >= 86 && money <= 112) {
        baseMessage = random.nextBool()
            ? "You recognized the brand of the expensive looking suitcase. They looked completely oblivious to their surroundings. Easy target."
            : "You noticed the target give a fat tip to the waiter just before leaving the restaurant. They're full and they have cash. Easy target.";
      } else {
        baseMessage = "You mugged a passerby.";
      }
    }

    // ==================== Extract only bone-related messages ====================
    String boneInfo = "";

    if (widget.message.contains("broke a bone") || widget.message.contains("bone recovery")) {
      final sentences = widget.message.split(RegExp(r'[.!]'));

      final boneSentences = sentences.where((sentence) {
        final lower = sentence.toLowerCase();
        return lower.contains("broke a bone") ||
               lower.contains("bone recovery") ||
               sentence.contains("💥") ||
               sentence.contains("⏳");
      }).map((s) => s.trim()).toList();

      if (boneSentences.isNotEmpty) {
        boneInfo = "\n\n${boneSentences.join(". ")}.";
      }
    }

    return baseMessage + boneInfo;
  }

  @override
  Widget build(BuildContext context) {
    final Color accent = widget.failed ? const Color(0xFFE53935) : const Color(0xFF4CAF50);
    final bool hasStolenWeapon = widget.stolenWeapon != null;
    final bool hasEpinephrine = widget.epinephrine != null;
    final bool hasBpc157 = widget.bpc157 != null;
    final bool hasBullets = widget.bulletsStolen > 0;

    final String? marksmanshipText = switch (widget.thanksToMarksmanship) {
      'epinephrine' => 'That was close! You only got the epinephrine thanks to your Marksmanship.',
      'weapon' => 'That was close! You only got the weapon thanks to your Marksmanship.',
      'fight' => 'That was close! You only beat the guard thanks to your Marksmanship.',
      _ => null,
    };

    // Use the pre-computed message (no more random switching)
    final String displayMessage = _displayMessage ?? widget.message;

    return GestureDetector(
      onTap: widget.onDismiss,
      child: Material(
        color: Colors.transparent,
        child: Stack(
          children: [
            Container(color: Colors.black.withOpacity(0.88)),

            // Leaves room at the bottom for "Tap anywhere to continue"
            Container(
              alignment: Alignment.center,
              padding: MediaQuery.paddingOf(context) + const EdgeInsets.only(bottom: 44),
              child: ScaleTransition(
                scale: _scaleAnimation,
                child: FadeTransition(
                  opacity: _fadeAnimation,
                  child: Container(
                    margin: const EdgeInsets.symmetric(horizontal: 24),
                    padding: const EdgeInsets.all(28),
                    decoration: BoxDecoration(
                      color: widget.failed ? const Color(0xFF2E1A1A) : const Color(0xFF1A2E1F),
                      borderRadius: BorderRadius.circular(24),
                      border: Border.all(color: accent, width: 4),
                      boxShadow: [
                        BoxShadow(
                          color: accent.withOpacity(0.5),
                          blurRadius: 40,
                          spreadRadius: 10,
                        ),
                      ],
                    ),
                    child: SingleChildScrollView(child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        if (widget.stolenVehicle != null) ...[
                          VehicleImage(name: widget.stolenVehicle!['name'] as String),
                          const SizedBox(height: 12),
                          Text(
                            '${widget.stolenVehicle!['name']} Acquired',
                            style: const TextStyle(fontSize: 18, fontWeight: FontWeight.bold, color: Colors.amber),
                            textAlign: TextAlign.center,
                          ),
                        ] else
                          Icon(widget.failed ? Icons.cancel_rounded : Icons.check_circle_rounded, size: 90, color: accent),
                        const SizedBox(height: 16),
                        Text(
                          widget.operation,
                          style: const TextStyle(fontSize: 26, fontWeight: FontWeight.bold, color: Colors.white),
                          textAlign: TextAlign.center,
                        ),
                        if (!widget.failed) ...[
                          const SizedBox(height: 12),
                          Text(
                            '+ \$${widget.money}',
                            style: const TextStyle(fontSize: 42, fontWeight: FontWeight.bold, color: Color(0xFF4CAF50)),
                          ),
                        ],
                        const SizedBox(height: 20),

                        // Main message
                        Container(
                          padding: const EdgeInsets.all(16),
                          decoration: BoxDecoration(
                            color: Colors.black.withOpacity(0.3),
                            borderRadius: BorderRadius.circular(12),
                          ),
                          child: Text(
                            displayMessage,
                            style: const TextStyle(fontSize: 17, color: Colors.white70, height: 1.4),
                            textAlign: TextAlign.center,
                          ),
                        ),

                        if (widget.actualDamage > 0) ...[
                          const SizedBox(height: 16),
                          Text(
                            widget.totalDefense > 0
                                ? 'Your armor absorbed ${widget.totalDefense} damage!\nYou lost ${widget.actualDamage} health.'
                                : 'You lost ${widget.actualDamage} health.',
                            style: const TextStyle(
                              fontSize: 15,
                              color: Colors.orangeAccent,
                              height: 1.3,
                            ),
                            textAlign: TextAlign.center,
                          ),
                        ] else if (widget.totalDefense > 0) ...[
                          const SizedBox(height: 16),
                          Text(
                            'Your armor absorbed all damage!',
                            style: const TextStyle(
                              fontSize: 15,
                              color: Colors.greenAccent,
                            ),
                            textAlign: TextAlign.center,
                          ),
                        ],

                        // ==================== ADAPTIVE LOOT SECTION ====================
                        if (hasStolenWeapon || hasEpinephrine || hasBpc157 || hasBullets) ...[
                          const SizedBox(height: 24),
                          const Divider(color: Colors.white24, thickness: 1),
                          const SizedBox(height: 12),

                          // Dynamic Header
                          Builder(
                            builder: (context) {
                              String headerText;

                              if (hasStolenWeapon && hasBullets) {
                                final weaponName = widget.stolenWeapon!['name'] as String;
                                final bulletWord = widget.bulletsStolen > 1 ? 'Bullets' : 'Bullet';
                                headerText = '$weaponName and $bulletWord Acquired';
                              } else if (hasEpinephrine && hasBpc157) {
                                final bulletWord = widget.bulletsStolen > 1 ? 'Bullets' : 'Bullet';
                                headerText = hasBullets
                                    ? 'Epinephrine, BPC-157 and $bulletWord Acquired'
                                    : 'Epinephrine and BPC-157 Acquired';
                              } else if (hasEpinephrine && hasBullets) {
                                final quality = widget.epinephrine!['quality'];
                                final bulletWord = widget.bulletsStolen > 1 ? 'Bullets' : 'Bullet';
                                headerText = 'Epinephrine (Quality $quality) and $bulletWord Acquired';
                              } else if (hasBpc157 && hasBullets) {
                                final quality = widget.bpc157!['quality'];
                                final bulletWord = widget.bulletsStolen > 1 ? 'Bullets' : 'Bullet';
                                headerText = 'BPC-157 (Quality $quality) and $bulletWord Acquired';
                              } else if (hasStolenWeapon) {
                                headerText = 'Weapon Acquired';
                              } else if (hasEpinephrine) {
                                final quality = widget.epinephrine!['quality'];
                                headerText = 'Epinephrine Quality $quality Acquired';
                              } else if (hasBpc157) {
                                final quality = widget.bpc157!['quality'];
                                headerText = 'BPC-157 Quality $quality Acquired';
                              } else {
                                final bulletWord = widget.bulletsStolen > 1 ? 'Bullets' : 'Bullet';
                                headerText = '$bulletWord Acquired';
                              }

                              return Text(
                                headerText,
                                style: const TextStyle(
                                  fontSize: 18,
                                  fontWeight: FontWeight.bold,
                                  color: Colors.amber,
                                ),
                                textAlign: TextAlign.center,
                              );
                            },
                          ),

                          const SizedBox(height: 16),

                          // Images Layout (shrinks if it doesn't fit, so all loot is visible)
                          FittedBox(
                            fit: BoxFit.scaleDown,
                            child: Row(
                              mainAxisAlignment: MainAxisAlignment.center,
                              children: [
                              // Weapon
                              if (hasStolenWeapon) ...[
                                Column(
                                  children: [
                                    ClipRRect(
                                      borderRadius: BorderRadius.circular(12),
                                      child: Image.asset(
                                        'assets/${widget.stolenWeapon!['name']}.jpg',
                                        width: 165,
                                        height: 75,
                                        fit: BoxFit.cover,
                                        errorBuilder: (_, __, ___) => Container(
                                          width: 165,
                                          height: 75,
                                          color: Colors.grey[800],
                                          child: const Icon(Icons.image_not_supported, color: Colors.white54),
                                        ),
                                      ),
                                    ),
                                    const SizedBox(height: 8),
                                    if (!(hasStolenWeapon && hasBullets))
                                      Text(
                                        widget.stolenWeapon!['name'] as String,
                                        style: const TextStyle(fontSize: 15, color: Colors.white70),
                                      ),
                                  ],
                                ),
                              ],

                              if (hasStolenWeapon && hasBullets) const SizedBox(width: 0),
                              if (hasEpinephrine && hasBullets && !hasBpc157) const SizedBox(width: 32),

                              // Epinephrine
                              if (hasEpinephrine) ...[
                                Column(
                                  children: [
                                    Image.asset(
                                      'assets/epinephrine_${widget.epinephrine!['quality']}.png',
                                      width: 80,
                                      height: 80,
                                      fit: BoxFit.contain,
                                      errorBuilder: (_, __, ___) => const Icon(Icons.science, size: 70, color: Colors.purpleAccent),
                                    ),
                                    const SizedBox(height: 8),
                                    Text(
                                      'Quality ${widget.epinephrine!['quality']}',
                                      style: const TextStyle(fontSize: 15, color: Colors.white70),
                                    ),
                                  ],
                                ),
                              ],

                              // BPC-157
                              if (hasBpc157) ...[
                                if (hasStolenWeapon || hasEpinephrine) const SizedBox(width: 32),
                                Column(
                                  children: [
                                    Image.asset(
                                      'assets/bpc157_${widget.bpc157!['quality']}.png',
                                      width: 80,
                                      height: 80,
                                      fit: BoxFit.contain,
                                      errorBuilder: (_, __, ___) => const Icon(Icons.science, size: 70, color: Colors.cyanAccent),
                                    ),
                                    const SizedBox(height: 8),
                                    Text(
                                      'Quality ${widget.bpc157!['quality']}',
                                      style: const TextStyle(fontSize: 15, color: Colors.white70),
                                    ),
                                  ],
                                ),
                              ],

                              // Bullets
                              if (hasBullets) ...[
                                if (hasStolenWeapon || hasEpinephrine || hasBpc157) const SizedBox(width: 32),
                                Transform.translate(
                                  offset: Offset(0, -8),
                                  child: Stack(
                                    alignment: Alignment.center,
                                    children: [
                                      ClipRRect(
                                        borderRadius: BorderRadius.circular(12),
                                        child: Image.asset(
                                          'assets/bullet.jpg',
                                          width: 74,
                                          height: 74,
                                          fit: BoxFit.contain,
                                          errorBuilder: (_, __, ___) => const Icon(Icons.circle, size: 70, color: Colors.orange),
                                        ),
                                      ),
                                      Positioned(
                                        bottom: 6,
                                        right: 6,
                                        child: Container(
                                          padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 3),
                                          decoration: BoxDecoration(
                                            color: Colors.black.withOpacity(0.85),
                                            borderRadius: BorderRadius.circular(8),
                                          ),
                                          child: Text(
                                            'x${widget.bulletsStolen}',
                                            style: const TextStyle(
                                              color: Colors.white,
                                              fontSize: 15,
                                              fontWeight: FontWeight.bold,
                                            ),
                                          ),
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                              ],
                            ],
                            ),
                          ),

                          if (marksmanshipText != null) ...[
                            const SizedBox(height: 16),
                            Row(
                              children: [
                                Image.asset('assets/icon-marksmanship.png', width: 32, height: 32),
                                const SizedBox(width: 12),
                                Expanded(
                                  child: Text(
                                    marksmanshipText,
                                    style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: Colors.white, height: 1.3),
                                  ),
                                ),
                              ],
                            ),
                          ],
                        ],
                      ],
                    )),
                  ),
                ),
              ),
            ),

            // Particles
            ..._particles.map((p) => AnimatedBuilder(
                  animation: _controller,
                  builder: (context, child) {
                    return Positioned(
                      left: p.x,
                      top: p.y - (_controller.value * 380),
                      child: Opacity(
                        opacity: (1 - _controller.value * 1.1).clamp(0.0, 1.0),
                        child: Transform.rotate(
                          angle: _controller.value * p.rotation,
                          child: const Icon(Icons.stars_rounded, color: Color(0xFF4CAF50), size: 18),
                        ),
                      ),
                    );
                  },
                )),

            if (_showTapHint)
              Positioned(
                bottom: MediaQuery.paddingOf(context).bottom + 14,
                left: 0,
                right: 0,
                child: Center(
                  child: Text(
                    'Tap anywhere to continue',
                    style: TextStyle(
                      fontSize: 16,
                      color: Colors.white.withOpacity(0.7),
                      fontStyle: FontStyle.italic,
                    ),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

class Particle {
  final double x = Random().nextDouble() * 500 - 80;
  final double y = Random().nextDouble() * 650 + 120;
  final double rotation = Random().nextDouble() * 18 - 9;
}