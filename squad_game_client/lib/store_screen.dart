import 'package:flutter/material.dart';
import 'armor_page.dart';
import 'vehicles_page.dart';
import 'weapons_page.dart';
import 'courses_page.dart';
import 'game_header.dart';
import 'socket_service.dart';
import 'package:google_fonts/google_fonts.dart';

class StoreScreen extends StatelessWidget {
  final int currentBalance;
  final int currentHealth;
  final String currentTime;
  final String currentLocation;

  // ==================== NEW PARAMETERS ====================
  final String time;
  final VoidCallback onMenuPressed;

  const StoreScreen({
    super.key,
    required this.currentBalance,
    required this.currentHealth,
    required this.currentTime,
    required this.currentLocation,
    required this.time,
    required this.onMenuPressed,
  });

  @override
  Widget build(BuildContext context) {
    final List<Map<String, Object>> categories = [
      {
        'title': 'Weapons',
        'image': 'assets/store_weapons.jpg',
        'onTap': () {
          Navigator.push(
            context,
            MaterialPageRoute(
              builder: (_) => WeaponsPage(
                currentBalance: currentBalance,
                currentHealth: currentHealth,
                currentTime: currentTime,
                currentLocation: currentLocation,
                time: time,
              ),
            ),
          );
        },
      },
      {
        'title': 'Armor',
        'image': 'assets/store_armor.jpg',
        'onTap': () {
          Navigator.push(
            context,
            MaterialPageRoute(
              builder: (_) => ArmorPage(
                currentBalance: currentBalance,
                currentHealth: currentHealth,
                currentTime: currentTime,
                currentLocation: currentLocation,
              ),
            ),
          );
        },
      },
      {
        'title': 'Vehicles, aircrafts and artillery',
        'image': 'assets/store_vehicles.jpg',
        'onTap': () {
          Navigator.push(
            context,
            MaterialPageRoute(
              builder: (_) => VehiclesPage(
                currentBalance: currentBalance,
                currentHealth: currentHealth,
                currentTime: currentTime,
                currentLocation: currentLocation,
              ),
            ),
          );
        },
      },
      {
        'title': 'Courses',
        'image': 'assets/store_courses.jpg',
        'onTap': () {
          Navigator.push(
            context,
            MaterialPageRoute(builder: (_) => const CoursesPage()),
          );
        },
      },
    ];

    return Scaffold(
      body: Container(
        decoration: const BoxDecoration(
          image: DecorationImage(
            image: AssetImage('assets/background.jpg'),
            fit: BoxFit.cover,
          ),
        ),
        child: Column(
          children: [
            // ==================== GAME HEADER ====================
            GameHeader(
              statsNotifier: SocketService().statsNotifier,
              time: time,
              onMenuPressed: onMenuPressed,
            ),

            Padding(
  padding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
  child: Center(
    child: Text(
      'GENERAL STORE',
      style: GoogleFonts.bebasNeue(
        fontSize: 40,
        fontWeight: FontWeight.bold,
        color: Colors.white,
        letterSpacing: 2.2,
      ),
    ),
  ),
),

            // ==================== CONTENT ====================
            Expanded(
              child: SafeArea(
                top: false,
                child: Container(
                  color: Colors.black.withOpacity(0.2),
                  // The grid always fills the space below the heading, on any screen size:
                  // the tiles stretch to fit instead of scrolling or leaving empty space.
                  child: LayoutBuilder(
                    builder: (context, constraints) {
                      const double gap = 24;
                      final double w = constraints.maxWidth - gap * 2;
                      final double h = constraints.maxHeight - gap * 2;

                      // Pick the column count (2 or 4) whose tiles come closest to a 4:3 shape:
                      // a 2 x 2 grid on phones and tablets, one row of 4 on very wide screens.
                      int columns = 2;
                      double bestScore = double.infinity;
                      for (final c in [2, 4]) {
                        if (categories.length % c != 0) continue;
                        final rows = categories.length ~/ c;
                        final tileW = (w - gap * (c - 1)) / c;
                        final tileH = (h - gap * (rows - 1)) / rows;
                        if (tileW <= 0 || tileH <= 0) continue;
                        final score = ((tileW / tileH) / (4 / 3)).abs();
                        final distance = score >= 1 ? score : 1 / score;
                        if (distance < bestScore) {
                          bestScore = distance;
                          columns = c;
                        }
                      }
                      final rows = (categories.length / columns).ceil();
                      final tileW = (w - gap * (columns - 1)) / columns;
                      final tileH = (h - gap * (rows - 1)) / rows;
                      final double fontSize = (tileW < tileH ? tileW : tileH).clamp(80.0, 400.0) * 0.12;

                      return Padding(
                        padding: const EdgeInsets.all(gap),
                        child: Column(
                          children: [
                            for (int r = 0; r < rows; r++) ...[
                              if (r > 0) const SizedBox(height: gap),
                              Expanded(
                                child: Row(
                                  children: [
                                    for (int c = 0; c < columns; c++) ...[
                                      if (c > 0) const SizedBox(width: gap),
                                      Expanded(
                                        child: r * columns + c < categories.length
                                            ? _buildCategoryTile(categories[r * columns + c], fontSize)
                                            : const SizedBox.shrink(),
                                      ),
                                    ],
                                  ],
                                ),
                              ),
                            ],
                          ],
                        ),
                      );
                    },
                  ),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildCategoryTile(Map<String, Object> category, double fontSize) {
    return GestureDetector(
      onTap: category['onTap'] as VoidCallback,
      child: Container(
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(16),
          image: DecorationImage(
            image: AssetImage(category['image'] as String),
            fit: BoxFit.cover,
            colorFilter: ColorFilter.mode(
              Colors.black.withOpacity(0.45),
              BlendMode.darken,
            ),
          ),
          boxShadow: [
            BoxShadow(
              color: Colors.black.withOpacity(0.3),
              blurRadius: 8,
              offset: const Offset(0, 4),
            ),
          ],
        ),
        child: Center(
          child: Padding(
            padding: const EdgeInsets.all(12.0),
            child: Text(
              category['title'] as String,
              style: TextStyle(
                color: Colors.white,
                fontSize: fontSize,
                fontWeight: FontWeight.bold,
                shadows: const [
                  Shadow(
                    blurRadius: 4,
                    color: Colors.black,
                    offset: Offset(1, 1),
                  ),
                ],
              ),
              textAlign: TextAlign.center,
            ),
          ),
        ),
      ),
    );
  }
}