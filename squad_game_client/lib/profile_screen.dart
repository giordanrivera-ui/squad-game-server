import 'package:flutter/material.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:firebase_storage/firebase_storage.dart';
import 'package:image_picker/image_picker.dart';
import 'dart:io';
import 'socket_service.dart';
import 'inventory_page.dart';
import 'achievements_tab.dart';
import 'crafting_screen.dart';
import 'game_header.dart';

class ProfileScreen extends StatefulWidget {
  final Map<String, dynamic> stats;
  final String time;
  final VoidCallback onMenuPressed;

  const ProfileScreen({
    super.key, 
    required this.stats,
    required this.time,
    required this.onMenuPressed,
  });

  @override
  State<ProfileScreen> createState() => _ProfileScreenState();
}

class _ProfileScreenState extends State<ProfileScreen> {
  String? _photoURL;
  bool _showArmor = true;
  bool _showWeapon = true;

  @override
  void initState() {
    super.initState();
    
    // Prefer server-provided photoURL if available, otherwise fall back to Firebase Auth
    _photoURL = widget.stats['photoURL'] ?? FirebaseAuth.instance.currentUser?.photoURL;
    
    _showArmor = widget.stats['showArmor'] ?? true;
    _showWeapon = widget.stats['showWeapon'] ?? true;

    // Listen for updates
    SocketService().socket?.on('update-stats', (data) {
      if (data is Map<String, dynamic> && mounted) {
        setState(() {
          _photoURL = data['photoURL'] ?? _photoURL;
          _showArmor = data['showArmor'] ?? _showArmor;
          _showWeapon = data['showWeapon'] ?? _showWeapon;
        });
      }
    });
  }

  // ==================== RANK PROGRESS HELPER ====================
  // Rank boundaries come from the server (RANK_THRESHOLDS in utils.js).
  Map<String, dynamic> _getRankProgress(int currentExp) {
    final rankList = SocketService().ranks;

    for (int i = 0; i < rankList.length - 1; i++) {
      final currentRankExp = rankList[i]['minExp'] as int;
      final nextRankExp = rankList[i + 1]['minExp'] as int;

      if (currentExp < nextRankExp) {
        final progress = (currentExp - currentRankExp) / (nextRankExp - currentRankExp);
        return {
          'currentRank': rankList[i]['title'],
          'nextRank': rankList[i + 1]['title'],
          'currentExp': currentExp,
          'nextExp': nextRankExp,
          'progress': progress.clamp(0.0, 1.0),
        };
      }
    }

    // Top rank (or the rank table hasn't arrived yet).
    if (rankList.isEmpty) {
      final rank = SocketService().statsNotifier.value['rank']?.toString() ?? '';
      return {
        'currentRank': rank,
        'nextRank': '',
        'currentExp': currentExp,
        'nextExp': currentExp,
        'progress': 0.0,
      };
    }

    return {
      'currentRank': rankList.last['title'],
      'nextRank': 'Max Rank',
      'currentExp': currentExp,
      'nextExp': currentExp,
      'progress': 1.0,
    };
  }

  Future<void> _uploadPhoto() async {
  final user = FirebaseAuth.instance.currentUser;
  if (user == null) return;

  final picker = ImagePicker();
  final pickedFile = await picker.pickImage(source: ImageSource.gallery);

  if (pickedFile != null) {
    final file = File(pickedFile.path);
    final fileSizeInBytes = await file.length();
    final fileSizeInMB = fileSizeInBytes / (1024 * 1024);

    // ==================== 2MB SIZE CHECK ====================
    if (fileSizeInMB > 2) {
      showDialog(
        context: context,
        builder: (context) => AlertDialog(
          title: const Row(
            children: [
              Icon(Icons.error_outline, color: Colors.red),
              SizedBox(width: 8),
              Text('File Too Large'),
            ],
          ),
          content: const Text(
            'The selected image is larger than 2MB.\n\n'
            'Please choose a smaller photo (maximum 2MB).',
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(context),
              child: const Text('OK'),
            ),
          ],
        ),
      );
      return; // Stop upload
    }
    // ========================================================

    final storageRef = FirebaseStorage.instance
        .ref()
        .child('profile_pics/${user.uid}/profile.jpg');

    try {
      final uploadTask = storageRef.putFile(file);
      final snapshot = await uploadTask.whenComplete(() {});

      final downloadUrl = await snapshot.ref.getDownloadURL();

      // Update Firebase Auth
      await user.updatePhotoURL(downloadUrl);
      await user.reload();

      // Tell server to update Firestore
      SocketService().updatePhotoURL(downloadUrl);

      setState(() => _photoURL = downloadUrl);

      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Profile picture updated!'),
          backgroundColor: Colors.green,
        ),
      );
    } catch (e) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Error uploading photo: $e')),
      );
    }
  }
}

  void _showInventoryMenu(String type) {
    final inventory = widget.stats['inventory'] ?? [];
    final filtered = inventory.where((item) => (item['type'] as String?) == type).toList();

    final currentEquipped = widget.stats[type] ?? null;

    showDialog(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text('$type Items'),
        content: filtered.isEmpty
            ? const Text('No items of this type.')
            : SizedBox(
                width: double.maxFinite,
                child: ListView.builder(
                  shrinkWrap: true,
                  itemCount: filtered.length,
                  itemBuilder: (context, index) {
                    final item = filtered[index];
                    return ListTile(
                      title: Text(item['name'] as String),
                      subtitle: Text('Durability: ${item['durability']}'),
                      onTap: () {
                        SocketService().equipArmor(type, item);
                        Navigator.pop(ctx);
                      },
                    );
                  },
                ),
              ),
        actions: [
          if (currentEquipped != null)
            TextButton(
              onPressed: () {
                SocketService().unequipArmor(type);
                Navigator.pop(ctx);
              },
              child: const Text('Unequip Current'),
            ),
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Close'),
          ),
        ],
      ),
    );
  }

  String _getEquippedImage(String slot, String emptyAsset) {
    final equipped = widget.stats[slot];
    if (equipped == null) return emptyAsset;

    final name = equipped['name'] as String;
    return 'assets/$name.jpg';
  }

  String _getWealthTitle(int balance) {
    if (balance <= 800) return 'Destitute';
    if (balance <= 1600) return 'Skint';
    if (balance <= 4500) return 'Poor';
    if (balance <= 12000) return 'Modest';
    if (balance <= 25000) return 'Middle Class';
    if (balance <= 50000) return 'Upper Class';
    if (balance <= 120000) return 'Affluent';
    if (balance <= 250000) return 'Wealthy';
    if (balance <= 500000) return 'Rich';
    if (balance <= 999999) return 'Elite';
    if (balance <= 1999999) return 'Millionaire';
    if (balance <= 999999999) return 'Multi-Millionaire';
    if (balance <= 1999999999) return 'Billionaire';
    if (balance <= 10000000000) return 'Multi-Billionaire';
    return 'Lord';
  }

  // Update visibility on server
  void _updateVisibility() {
    SocketService().updateVisibility(_showArmor, _showWeapon);
  }

  // ==================== ALLOCATE ATTRIBUTE POINTS ====================
  void _allocatePoint(String attribute) {
        SocketService().allocateAttribute(attribute);
  }

  @override
  Widget build(BuildContext context) {
    final screenWidth = MediaQuery.of(context).size.width;
    final avatarRadius = (screenWidth * 0.16).clamp(55.0, 90.0);

    final headwearImage = _getEquippedImage('headwear', 'assets/helmet-empty.jpg');
    final armorImage = _getEquippedImage('armor', 'assets/armor-empty.jpg');
    final footwearImage = _getEquippedImage('footwear', 'assets/boots-empty.jpg');

    final balance = widget.stats['balance'] ?? 0;
    final exp = widget.stats['experience'] ?? 0;
    final wealthTitle = _getWealthTitle(balance);
    final unallocated = widget.stats['unallocatedAttributePoints'] ?? 0;
    final int skill = widget.stats['skill'] ?? 0;

    final rankProgress = _getRankProgress(exp);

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
          time: widget.time,
          onMenuPressed: widget.onMenuPressed,
        ),

        // ==================== TABS ====================
        Expanded(
          child: DefaultTabController(
            length: 3,
            child: Column(
              children: [
                Container(
                  color: Colors.black.withValues(alpha: 0.25),
                  child: const TabBar(
                    labelColor: Colors.orange,
                    unselectedLabelColor: Colors.grey,
                    indicatorColor: Colors.orange,
                    tabs: [
                      Tab(text: 'Profile'),
                      Tab(text: 'Inventory'),
                      Tab(text: 'Achievements'),
                    ],
                  ),
                ),
                Expanded(
                  child: TabBarView(
                    children: [
          // ==================== PROFILE TAB ====================
          SafeArea(
            top: false,
            child: Container(
              color: Colors.black.withOpacity(0.2),
              child: SingleChildScrollView(
                key: const PageStorageKey('profile-tab'),
                padding: const EdgeInsets.all(20),
                child: Column(
                  children: [
                    // Profile Picture + Info
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                GestureDetector(
                  onTap: _uploadPhoto,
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
                          radius: avatarRadius,
                          backgroundImage: NetworkImage(_photoURL ?? 'https://via.placeholder.com/150'),
                        ),

                        // Border with transparency
                        Opacity(
                          opacity: 0.8,                    // ← Change this number to adjust transparency
                          child: Image.asset(
                            'assets/profile_border.png',
                            width: avatarRadius * 2.5,
                            height: avatarRadius * 2.5,
                            fit: BoxFit.cover,
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
                const SizedBox(width: 20),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const SizedBox(height: 8),
                      Text(
                        FirebaseAuth.instance.currentUser?.displayName ?? "Player",
                        style: const TextStyle(fontSize: 26, fontWeight: FontWeight.bold, color: Colors.white),
                      ),
                      Text(
                        rankProgress['currentRank'],
                        style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w600, color: Colors.orangeAccent),
                      ),
                      const SizedBox(height: 4),
                      Stack(
                        alignment: Alignment.center,
                        children: [
                          ClipRRect(
                            borderRadius: BorderRadius.circular(10),
                            child: LinearProgressIndicator(
                              value: rankProgress['progress'],
                              minHeight: 16,                    // Slightly taller for nice text fit
                              backgroundColor: Colors.grey[700],
                              valueColor: const AlwaysStoppedAnimation<Color>(Colors.blue),
                            ),
                          ),
                          // Text overlaid directly on the bar
                          Text(
                            '${rankProgress['currentExp']} / ${rankProgress['nextExp']} → ${rankProgress['nextRank']}',
                            style: const TextStyle(
                              fontSize: 9,
                              fontWeight: FontWeight.w600,
                              color: Colors.white,
                              shadows: [
                                Shadow(
                                  offset: Offset(1, 1),
                                  blurRadius: 3,
                                  color: Colors.black54,
                                ),
                              ],
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 6),
                      Text(
                        wealthTitle,
                        style: const TextStyle(fontSize: 18, color: Colors.white70),
                      ),
                    ],
                  ),
                ),
              ],
            ),

            const SizedBox(height: 30),

            GestureDetector(
              onTap: () => _showInventoryMenu('weapon'),
              child: Container(
                width: 300,  // Full width
                height: 107,  // Landscape height
                decoration: BoxDecoration(
                  border: Border.all(color: Colors.orange.withOpacity(0.5), width: 1),
                  borderRadius: BorderRadius.circular(12),
                ),
                child: ClipRRect(
                  borderRadius: BorderRadius.circular(12),
                  child: Image.asset(
                    _getEquippedImage('weapon', 'assets/weapon-empty.jpg'),
                    fit: BoxFit.cover,
                  ),
                ),
              ),
            ),
            Row(
              children: [
                const Text('Show Weapon to Others', style: TextStyle(fontSize: 14, color: Colors.white)),
                Transform.scale(
                  scale: 0.55,  // Adjust scale (0.7 = 70% size; try 0.6-0.8)
                  child: Switch(
                    value: _showWeapon,
                    activeTrackColor: Colors.orange,
                    onChanged: (value) {
                      setState(() => _showWeapon = value);
                      _updateVisibility();
                    },
                  ),
                ),
              ],
            ),

            Row(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                GestureDetector(
                  onTap: () => _showInventoryMenu('headwear'),
                  child: Container(
                    decoration: BoxDecoration(
                      border: Border.all(color: Colors.orange.withOpacity(0.5), width: 1),
                      borderRadius: BorderRadius.circular(12),
                    ),
                    child: ClipRRect(
                      borderRadius: BorderRadius.circular(12),
                      child: Image.asset(headwearImage, width: 100, height: 100, fit: BoxFit.cover),
                    ),
                  ),
                ),
                const SizedBox(width: 12),
                GestureDetector(
                  onTap: () => _showInventoryMenu('armor'),
                  child: Container(
                    decoration: BoxDecoration(
                      border: Border.all(color: Colors.orange.withOpacity(0.5), width: 1),
                      borderRadius: BorderRadius.circular(12),
                    ),
                    child: ClipRRect(
                      borderRadius: BorderRadius.circular(12),
                      child: Image.asset(armorImage, width: 100, height: 100, fit: BoxFit.cover),
                    ),
                  ),
                ),
                const SizedBox(width: 12),
                GestureDetector(
                  onTap: () => _showInventoryMenu('footwear'),
                  child: Container(
                    decoration: BoxDecoration(
                      border: Border.all(color: Colors.orange.withOpacity(0.5), width: 1),
                      borderRadius: BorderRadius.circular(12),
                    ),
                    child: ClipRRect(
                      borderRadius: BorderRadius.circular(12),
                      child: Image.asset(footwearImage, width: 100, height: 100, fit: BoxFit.cover),
                    ),
                  ),
                ),
              ],
            ),
            Row(
              children: [
                const Text('Show Armor to Others', style: TextStyle(fontSize: 14, color: Colors.white)),
                Transform.scale(
                  scale: 0.55,
                  child: Switch(
                    value: _showArmor,
                    activeTrackColor: Colors.orange,
                    onChanged: (value) {
                      setState(() => _showArmor = value);
                      _updateVisibility();
                    },
                  ),
                ),
              ],
            ),

            const SizedBox(height: 20),

            // ==================== NEW ATTRIBUTE ALLOCATION SECTION ====================
            if (unallocated > 0)
              Text(
                'Unallocated Attribute Points: ${widget.stats['unallocatedAttributePoints'] ?? 0}',
                style: const TextStyle(
                  fontSize: 18,
                  color: Colors.amberAccent,
                  fontWeight: FontWeight.bold,
                ),
              ),

            const SizedBox(height: 12),

            // Intelligence
            _buildAttributeRow(
              iconPath: 'assets/icon-intelligence.png',
              label: 'Intelligence',
              currentValue: widget.stats['intelligence'] ?? 0,
              unallocated: unallocated,
              onPlus: () => _allocatePoint('intelligence'),
            ),

            const SizedBox(height: 12),

            // Skill
            _buildAttributeRow(
              iconPath: 'assets/icon-skill.png',
              label: 'Skill',
              currentValue: skill,
              unallocated: unallocated,
              onPlus: () => _allocatePoint('skill'),
              unlockAt: skill >= craftingHintFromSkill && skill < craftingSkillRequired ? craftingSkillRequired : null,
              unlockIcon: Icons.handyman,
              unlockText: 'Unlocks Crafting at $craftingSkillRequired',
            ),

            const SizedBox(height: 12),

            // Marksmanship
            _buildAttributeRow(
              iconPath: 'assets/icon-marksmanship.png',
              label: 'Marksmanship',
              currentValue: widget.stats['marksmanship'] ?? 0,
              unallocated: unallocated,
              onPlus: () => _allocatePoint('marksmanship'),
            ),

            const SizedBox(height: 30),

            // Rest of stats (optional: you can keep or remove raw Experience number)
            Container(
              padding: const EdgeInsets.all(16),
              decoration: BoxDecoration(
                color: Colors.black26,
                borderRadius: BorderRadius.circular(12),
              ),
              child: Column(
                children: [
                  Text('Strength: ${widget.stats['strength'] ?? 0}', style: const TextStyle(fontSize: 16, color: Colors.white)),
                  Text('Stealth: ${widget.stats['stealth'] ?? 0}', style: const TextStyle(fontSize: 16, color: Colors.white)),
                  Text('Defense: ${widget.stats['defense'] ?? 0}', style: const TextStyle(fontSize: 16, color: Colors.white)),
                  Text('Overall Power: ${widget.stats['overallPower'] ?? 0}', style: const TextStyle(fontSize: 16, color: Colors.white)),
                ],
              ),
            ),

          ],
        ),
      ),
    ),
  ),

                      // ==================== INVENTORY TAB ====================
                      InventoryPage(
                        initialInventory: widget.stats['inventory'] ?? [],
                        initialStats: widget.stats,
                        initialTime: widget.time,
                        embedded: true,
                      ),

                      // ==================== ACHIEVEMENTS TAB ====================
                      const AchievementsTab(),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ),
      ],
    ),
  )
    );
  }
  
  // ==================== NEW HELPER WIDGET ====================
  Widget _buildAttributeRow({
    required String iconPath,
    required String label,
    required int currentValue,
    required int unallocated,
    required VoidCallback onPlus,
    int? unlockAt, // marks this value on the bar and shows what it unlocks
    IconData? unlockIcon,
    String unlockText = '',
  }) {
    final progress = (currentValue / 48.0).clamp(0.0, 1.0);

    return Row(
      children: [
        Image.asset(iconPath, width: 40, height: 40),
        const SizedBox(width: 12),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(label, style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w600, color: Colors.white)),
              const SizedBox(height: 4),
              Stack(
                children: [
                  LinearProgressIndicator(
                    value: progress,
                    backgroundColor: Colors.grey[700],
                    valueColor: const AlwaysStoppedAnimation<Color>(Colors.amberAccent),
                    minHeight: 12,
                  ),
                  if (unlockAt != null)
                    Positioned.fill(
                      child: FractionallySizedBox(
                        alignment: Alignment.centerLeft,
                        widthFactor: unlockAt / 48.0,
                        child: Align(
                          alignment: Alignment.centerRight,
                          child: Container(width: 3, color: Colors.white),
                        ),
                      ),
                    ),
                ],
              ),
              const SizedBox(height: 2),
              Row(
                children: [
                  Text('$currentValue / 48', style: const TextStyle(fontSize: 12, color: Colors.white70)),
                  if (unlockAt != null) ...[
                    const SizedBox(width: 10),
                    Icon(unlockIcon, size: 14, color: Colors.white),
                    const SizedBox(width: 4),
                    Expanded(
                      child: Text(
                        unlockText,
                        style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: Colors.white),
                      ),
                    ),
                  ],
                ],
              ),
            ],
          ),
        ),
        if (unallocated > 0)
          IconButton(
            icon: const Icon(Icons.add_circle, color: Colors.amberAccent, size: 32),
            onPressed: onPlus,
            tooltip: 'Add 1 point',
          ),
      ],
    );
  }
}