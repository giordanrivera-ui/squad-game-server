import 'package:flutter/material.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'crafting_screen.dart';
import 'socket_service.dart';

class Sidebar extends StatelessWidget {
  final int currentScreen;
  final Function(int) onScreenChanged;
  final Map<String, dynamic> stats;
  final ValueNotifier<bool> hasUnreadMessages;

  const Sidebar({
    super.key,
    required this.currentScreen,
    required this.onScreenChanged,
    required this.stats,
    required this.hasUnreadMessages,
  });

  @override
  Widget build(BuildContext context) {
    return Drawer(
      child: ListView(
        padding: EdgeInsets.zero,
        children: [
          // ==================== DRAWER HEADER ====================
          Container(
            height: 180,
            decoration: BoxDecoration(
              image: DecorationImage(
                image: AssetImage(_getRankBannerPath(stats['experience'] ?? 0)),
                fit: BoxFit.cover,
              ),
            ),
            child: Stack(
              fit: StackFit.expand,
              children: [
                // Semi-transparent overlay
                Container(
                  color: Colors.black.withOpacity(0.3),
                ),

                // Content
                Padding(
                  padding: const EdgeInsets.only(
                    left: 28,
                    top: 45,
                    right: 16,
                    bottom: 16,
                  ),
                  child: Row(
                    crossAxisAlignment: CrossAxisAlignment.center,
                    children: [
                      GestureDetector(
                        onTap: () {
                          onScreenChanged(6); // Profile
                          Navigator.pop(context);
                        },
                        child: Container(
                          decoration: BoxDecoration(
                            shape: BoxShape.circle,
                            boxShadow: [
                              BoxShadow(
                                color: Colors.black.withOpacity(0.4),
                                blurRadius: 8,
                                offset: const Offset(0, 4),
                              ),
                            ],
                          ),
                          child: Stack(
                            alignment: Alignment.center,
                            children: [
                              // Profile Picture
                              CircleAvatar(
                                radius: 40,
                                backgroundImage: NetworkImage(
                                  FirebaseAuth.instance.currentUser?.photoURL ?? 'https://via.placeholder.com/150',
                                ),
                              ),

                              // Border with transparency
                              Opacity(
                                opacity: 0.8,
                                child: Image.asset(
                                  'assets/profile_border.png',
                                  width: 104,
                                  height: 104,
                                  fit: BoxFit.cover,
                                ),
                              ),
                            ],
                          ),
                        ),
                      ),
                      const SizedBox(width: 14),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          mainAxisAlignment: MainAxisAlignment.center,
                          children: [
                            Text(
                              FirebaseAuth.instance.currentUser?.displayName ?? "Player",
                              style: const TextStyle(
                                color: Colors.white,
                                fontSize: 24,
                                fontWeight: FontWeight.bold,
                              ),
                            ),
                            Text(
                              _getRankTitle(stats['experience'] ?? 0),
                              style: const TextStyle(
                                color: Colors.orangeAccent,
                                fontSize: 16,
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                            Text(
                              stats['location'] ?? "Unknown",
                              style: const TextStyle(color: Colors.white70, fontSize: 16),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),

          // ==================== NAVIGATION ITEMS ====================
          SizedBox(
            height: 48,
            child: ListTile(
              leading: const Icon(Icons.home),
              title: const Text('Dashboard'),
              selected: currentScreen == 0,
              onTap: () {
                onScreenChanged(0);
                Navigator.pop(context);
              },
            ),
          ),

          ValueListenableBuilder<bool>(
            valueListenable: hasUnreadMessages,
            builder: (context, hasUnread, child) {
              return SizedBox(
                height: 48,
                child: ListTile(
                  leading: Stack(
                    children: [
                      const Icon(Icons.mail),
                      if (hasUnread)
                        Positioned(
                          right: 0,
                          top: 0,
                          child: Container(
                            padding: const EdgeInsets.all(2),
                            decoration: BoxDecoration(
                              color: Colors.red,
                              borderRadius: BorderRadius.circular(6),
                            ),
                            constraints: const BoxConstraints(minWidth: 12, minHeight: 12),
                          ),
                        ),
                    ],
                  ),
                  title: const Text('Messages'),
                  selected: currentScreen == 2,
                  onTap: () {
                    onScreenChanged(2);
                    Navigator.pop(context);
                  },
                ),
              );
            },
          ),

          SizedBox(
            height: 48,
            child: ListTile(
              leading: const Icon(Icons.people),
              title: const Text('Players Online'),
              selected: currentScreen == 1,
              onTap: () {
                onScreenChanged(1);
                Navigator.pop(context);
              },
            ),
          ),

          SizedBox(
            height: 48,
            child: ListTile(
              leading: const Icon(Icons.emoji_events),
              title: const Text('Hall of Fame'),
              selected: currentScreen == 11,
              onTap: () {
                onScreenChanged(11);
                Navigator.pop(context);
              },
            ),
          ),

          SizedBox(
            height: 48,
            child: ListTile(
              leading: const Icon(Icons.person_remove),
              title: const Text('Kill a Player'),
              selected: currentScreen == 10,
              onTap: () {
                onScreenChanged(10);
                Navigator.pop(context);
              },
            ),
          ),

          SizedBox(
            height: 48,
            child: ListTile(
              leading: const Icon(Icons.groups),
              title: const Text('Squads'),
              selected: currentScreen == 14,
              onTap: () {
                onScreenChanged(14);
                Navigator.pop(context);
              },
            ),
          ),

          const Divider(thickness: 1),

          SizedBox(
            height: 48,
            child: ListTile(
              leading: const Icon(Icons.flash_on),
              title: const Text('Operations'),
              selected: currentScreen == 5,
              onTap: () {
                onScreenChanged(5);
                Navigator.pop(context);
              },
            ),
          ),

          SizedBox(
            height: 48,
            child: ListTile(
              leading: const Icon(Icons.gavel),
              title: const Text('Prison'),
              selected: currentScreen == 9,
              onTap: () {
                SocketService().requestPrisonList();
                onScreenChanged(9);
                Navigator.pop(context);
              },
            ),
          ),

          SizedBox(
            height: 48,
            child: ListTile(
              leading: const Icon(Icons.local_hospital),
              title: const Text('Hospital'),
              selected: currentScreen == 4,
              onTap: () {
                onScreenChanged(4);
                Navigator.pop(context);
              },
            ),
          ),

          SizedBox(
            height: 48,
            child: ListTile(
              leading: const Icon(Icons.fitness_center),
              title: const Text('Fitness Center'),
              selected: currentScreen == 13,
              onTap: () {
                onScreenChanged(13);
                Navigator.pop(context);
              },
            ),
          ),

          SizedBox(
            height: 48,
            child: ListTile(
              leading: const Icon(Icons.store),
              title: const Text('Store'),
              selected: currentScreen == 7,
              onTap: () {
                onScreenChanged(7);
                Navigator.pop(context);
              },
            ),
          ),

          SizedBox(
            height: 48,
            child: ListTile(
              leading: const Icon(Icons.security),
              title: const Text('Bunker'),
              selected: currentScreen == 17,
              onTap: () {
                onScreenChanged(17);
                Navigator.pop(context);
              },
            ),
          ),

          // Unlocked with enough Skill
          if ((stats['skill'] ?? 0) >= craftingSkillRequired)
            SizedBox(
              height: 48,
              child: ListTile(
                leading: const Icon(Icons.handyman),
                title: const Text('Crafting'),
                selected: currentScreen == 16,
                onTap: () {
                  onScreenChanged(16);
                  Navigator.pop(context);
                },
              ),
            ),

          SizedBox(
            height: 48,
            child: ListTile(
              leading: const Icon(Icons.business_center),
              title: const Text('Businesses'),
              selected: currentScreen == 12,
              onTap: () {
                onScreenChanged(12);
                Navigator.pop(context);
              },
            ),
          ),

          SizedBox(
            height: 48,
            child: ListTile(
              leading: const Icon(Icons.airplanemode_active),
              title: const Text('Airport'),
              selected: currentScreen == 3,
              onTap: () {
                onScreenChanged(3);
                Navigator.pop(context);
              },
            ),
          ),

          SizedBox(
            height: 48,
            child: ListTile(
              leading: const Icon(Icons.style),
              title: const Text('Blackjack'),
              selected: currentScreen == 15,
              onTap: () {
                onScreenChanged(15);
                Navigator.pop(context);
              },
            ),
          ),
        ],
      ),
    );
  }

  // Rank boundaries come from the server (RANK_THRESHOLDS); until they
  // arrive, use the rank the server put in the player's stats.
  String _getRankTitle(int exp) {
    final socketService = SocketService();
    return socketService.rankTitleFor(
      exp,
      fallback: socketService.statsNotifier.value['rank']?.toString() ?? 'Beggar',
    );
  }

  String _getRankBannerPath(int exp) {
    String rank = _getRankTitle(exp).toLowerCase().replaceAll(' ', '-');
    switch (rank) {
      case 'beggar':
        return 'assets/Beggar-banner.jpg';
      case 'thug':
        return 'assets/Thug-banner.jpg';
      case 'recruit':
        return 'assets/Recruit-banner.jpg';
      case 'private':
        return 'assets/Private-banner.jpg';
      case 'private-first-class':
        return 'assets/Private First Class-banner.jpg';
      case 'corporal':
        return 'assets/Corporal-banner.jpg';
      case 'sergeant':
        return 'assets/Sergeant-banner.jpg';
      case 'sergeant-first-class':
        return 'assets/Sergeant First Class-banner.jpg';
      case 'general':
        return 'assets/General-banner.jpg';
      default:
        return 'assets/Thug-banner.jpg';
    }
  }
}