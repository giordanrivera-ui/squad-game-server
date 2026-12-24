import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'socket_service.dart';

// Achievements tab of the profile screen: a grid of squares, one per
// achievement, greyed out until it is achieved. Tapping one explains it.
//
// Progress comes from the player's stats: strength, stealth, and what the
// server keeps: specialOpsCompleted (specialOperations.js), locationVisits
// (travel.js) and biggestBlackjackWin (blackjackGame.js).

// ==================== TARGETS (change them here) ====================
const int _shinobiStealth = 40;
const int _titanStrength = 40;
const int _maraudersOps = 15;
const int _bigPlayerBet = 250000; // one winning bet, not a total
const int _travellerVisits = 2; // per location
const Set<String> _travellerExcluded = {'Cawayan Heights'};

class _Achievement {
  final String name;
  final String image;
  final String description;
  final int done;
  final int target;
  final Map<String, int> locations; // Traveller only: visits per location

  const _Achievement(this.name, this.image, this.description, this.done, this.target, {this.locations = const {}});

  bool get achieved => target > 0 && done >= target;
  double get progress => target > 0 ? (done / target).clamp(0.0, 1.0) : 0;
  String get progressText => '${done.clamp(0, target)}/$target';
}

List<_Achievement> _achievementsFor(Map<String, dynamic> stats) {
  int count(dynamic value) => value is num ? value.toInt() : 0;

  final visits = stats['locationVisits'] is Map ? stats['locationVisits'] as Map : const {};
  final locations = {
    for (final location in SocketService().normalLocations)
      if (!_travellerExcluded.contains(location))
        location: count(visits[location]).clamp(0, _travellerVisits),
  };

  return [
    _Achievement('Shinobi', 'assets/achievement_shinobi.jpeg', 'Reach $_shinobiStealth stealth.',
        count(stats['stealth']), _shinobiStealth),
    _Achievement('Titan', 'assets/achievement_titan.jpeg', 'Reach $_titanStrength strength.',
        count(stats['strength']), _titanStrength),
    _Achievement('Traveller', 'assets/achievement_traveller.jpeg',
        'Travel to each of these locations $_travellerVisits times.',
        locations.values.fold(0, (sum, n) => sum + n), locations.length * _travellerVisits,
        locations: locations),
    _Achievement('Marauders', 'assets/achievement_marauders.jpeg',
        'Successfully complete $_maraudersOps special operations.',
        count(stats['specialOpsCompleted']), _maraudersOps),
    _Achievement('Big Player', 'assets/achievement_bigplayer.jpg',
        'Win a single blackjack bet of \$${NumberFormat('#,###').format(_bigPlayerBet)} or more.',
        count(stats['biggestBlackjackWin']) >= _bigPlayerBet ? 1 : 0, 1),
  ];
}

class AchievementsTab extends StatelessWidget {
  const AchievementsTab({super.key});

  @override
  Widget build(BuildContext context) {
    return Container(
      color: Colors.black.withValues(alpha: 0.2),
      child: ValueListenableBuilder<Map<String, dynamic>>(
        valueListenable: SocketService().statsNotifier,
        builder: (context, stats, _) {
          final achievements = _achievementsFor(stats);
          return LayoutBuilder(
            builder: (context, constraints) => GridView.builder(
              padding: const EdgeInsets.all(12),
              gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
                crossAxisCount: constraints.maxWidth >= 600 ? 3 : 2,
                mainAxisSpacing: 12,
                crossAxisSpacing: 12,
              ),
              itemCount: achievements.length,
              itemBuilder: (context, index) => _AchievementTile(achievements[index]),
            ),
          );
        },
      ),
    );
  }
}

// Turns the picture grey and darker.
const ColorFilter _greyedOut = ColorFilter.matrix(<double>[
  0.12, 0.40, 0.04, 0, 0, //
  0.12, 0.40, 0.04, 0, 0, //
  0.12, 0.40, 0.04, 0, 0, //
  0, 0, 0, 1, 0, //
]);

class _AchievementTile extends StatelessWidget {
  final _Achievement achievement;

  const _AchievementTile(this.achievement);

  @override
  Widget build(BuildContext context) {
    final achieved = achievement.achieved;
    // The pictures are 1024x1024: decode them no bigger than they are shown.
    // The colour behind them matches the pictures' own background.
    final picture = ColoredBox(
      color: const Color(0xFF26313A),
      child: Image.asset(achievement.image, fit: BoxFit.contain, cacheWidth: 600),
    );

    return Semantics(
      button: true,
      label: '${achievement.name}, ${achieved ? 'achieved' : 'locked'}, ${achievement.progressText}',
      excludeSemantics: true,
      child: Material(
        color: Colors.grey[900],
        borderRadius: BorderRadius.circular(12),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: () => _showInfo(context),
          child: Container(
            foregroundDecoration: BoxDecoration(
              borderRadius: BorderRadius.circular(12),
              border: Border.all(
                color: achieved ? Colors.orangeAccent : Colors.white12,
                width: achieved ? 3 : 1,
              ),
            ),
            child: Column(
              children: [
                Expanded(
                  child: Stack(
                    fit: StackFit.expand,
                    children: [
                      achieved ? picture : ColorFiltered(colorFilter: _greyedOut, child: picture),
                      if (!achieved)
                        const Positioned(
                          top: 8,
                          right: 8,
                          child: Icon(Icons.lock, size: 18, color: Colors.white54),
                        ),
                    ],
                  ),
                ),
                Padding(
                  padding: const EdgeInsets.fromLTRB(10, 6, 10, 10),
                  child: Column(
                    children: [
                      Row(
                        children: [
                          Expanded(
                            child: Text(
                              achievement.name,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                color: achieved ? Colors.white : Colors.white70,
                                fontSize: 13,
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                          ),
                          const SizedBox(width: 6),
                          Text(
                            achievement.progressText,
                            style: TextStyle(
                              color: achieved ? Colors.orangeAccent : Colors.white70,
                              fontSize: 13,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 5),
                      ClipRRect(
                        borderRadius: BorderRadius.circular(4),
                        child: LinearProgressIndicator(
                          value: achievement.progress,
                          minHeight: 7,
                          backgroundColor: Colors.white12,
                          valueColor: const AlwaysStoppedAnimation(Colors.orangeAccent),
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  void _showInfo(BuildContext context) {
    showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(achievement.name),
        content: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(achievement.description),
              const SizedBox(height: 8),
              Text(
                achievement.achieved ? 'Achieved!' : 'Progress: ${achievement.progressText}',
                style: const TextStyle(fontWeight: FontWeight.bold),
              ),
              if (achievement.locations.isNotEmpty) const SizedBox(height: 12),
              for (final entry in achievement.locations.entries)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 3),
                  child: Row(
                    children: [
                      Expanded(child: Text(entry.key)),
                      Text('${entry.value}/$_travellerVisits'),
                    ],
                  ),
                ),
            ],
          ),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Close')),
        ],
      ),
    );
  }
}
