// view_profile.dart (UPDATED - Combined message when BOTH weapon and armor are hidden)
import 'package:flutter/material.dart';
import 'package:cloud_firestore/cloud_firestore.dart';
import 'socket_service.dart';

class ViewProfileScreen extends StatefulWidget {
  final String displayName;
  final bool isDead;

  const ViewProfileScreen({
    super.key,
    required this.displayName,
    this.isDead = false,
  });

  @override
  State<ViewProfileScreen> createState() => _ViewProfileScreenState();
}

class _ViewProfileScreenState extends State<ViewProfileScreen> {
  Map<String, dynamic>? _profileData;

  @override
  void initState() {
    super.initState();
    _loadProfile();
  }

  Future<void> _loadProfile() async {
    try {
      DocumentSnapshot doc;
      if (widget.isDead) {
        doc = await FirebaseFirestore.instance
            .collection('deadProfiles')
            .doc(widget.displayName.toLowerCase())
            .get();
      } else {
        final query = await FirebaseFirestore.instance
            .collection('players')
            .where('displayName', isEqualTo: widget.displayName)
            .limit(1)
            .get();
        if (query.docs.isEmpty) {
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(content: Text('Profile not found.')),
          );
          return;
        }
        doc = query.docs.first;
      }

      if (doc.exists) {
        setState(() => _profileData = doc.data() as Map<String, dynamic>?);
        } else {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Profile not found.')),
        );
      }
    } catch (e) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Error loading profile: $e')),
      );
    }
  }

  // Rank boundaries come from the server (RANK_THRESHOLDS); until they
  // arrive, use the rank saved on the viewed player's profile.
  String _getRankTitle(int exp) {
    return SocketService().rankTitleFor(
      exp,
      fallback: _profileData?['rank']?.toString() ?? '',
    );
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

  String _getEquippedImage(String slot, String emptyAsset) {
    final equipped = _profileData?[slot];
    if (equipped == null) return emptyAsset;

    final name = equipped['name'] as String;
    return 'assets/$name.jpg';
  }

  @override
  Widget build(BuildContext context) {
    if (_profileData == null) {
      return Scaffold(
        appBar: AppBar(title: const Text('Loading Profile')),
        body: const Center(child: CircularProgressIndicator()),
      );
    }

    final exp = _profileData!['experience'] ?? 0;
    final balance = _profileData!['balance'] ?? 0;
    final rank = _getRankTitle(exp);
    final wealth = _getWealthTitle(balance);

    final bool showWeapon = _profileData!['showWeapon'] ?? true;
    final bool showArmor = _profileData!['showArmor'] ?? true;

    final weaponImage = _getEquippedImage('weapon', 'assets/weapon-empty.jpg');
    final headwearImage = _getEquippedImage('headwear', 'assets/helmet-empty.jpg');
    final armorImage = _getEquippedImage('armor', 'assets/armor-empty.jpg');
    final footwearImage = _getEquippedImage('footwear', 'assets/boots-empty.jpg');

    return Scaffold(
      appBar: AppBar(
        title: Text(
          '${_profileData!['displayName']}${widget.isDead ? ' (Deceased)' : ''}',
          ),
      ),
      backgroundColor: Colors.grey[800],
      body: SingleChildScrollView(
        padding: const EdgeInsets.all(20),
        child: Column(
          children: [
            // Profile Header
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                CircleAvatar(
                  radius: 60,
                  backgroundImage: NetworkImage(_profileData!['photoURL'] ?? 'https://via.placeholder.com/150'),
                ),
                const SizedBox(width: 20),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const SizedBox(height: 8),
                      Text(
                        _profileData!['displayName'], 
                        style: const TextStyle(fontSize: 26, fontWeight: FontWeight.bold, color: Colors.white),
                        ),
                      Text(
                        rank, 
                        style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w600, color: Colors.orangeAccent),
                        ),
                      const SizedBox(height: 6),
                      Text(
                        wealth, 
                        style: const TextStyle(fontSize: 18, color: Colors.white70),
                        ),
                      if (widget.isDead) ...[
                        const SizedBox(height: 8),
                        const Text(
                          'Deceased',
                          style: TextStyle(fontSize: 18, color: Colors.red, fontWeight: FontWeight.bold),
                        ),
                      ],
                    ],
                  ),
                ),
              ],
            ),

            const SizedBox(height: 30),

            // ==================== VISIBILITY LOGIC ====================
            if (!showWeapon && !showArmor)
              const Padding(
                padding: EdgeInsets.symmetric(vertical: 40),
                child: Center(
                  child: Text(
                    "The player has hidden both weapon and armor",
                    style: TextStyle(fontSize: 17, color: Colors.grey, fontStyle: FontStyle.italic),
                    textAlign: TextAlign.center,
                  ),
                ),
              )

            else ...[
              // Weapon (only shown if not both hidden)
              if (showWeapon)
                Container(
                  width: 300,
                  height: 107,
                  decoration: BoxDecoration(
                    border: Border.all(color: Colors.orange.withOpacity(0.5), width: 1),
                    borderRadius: BorderRadius.circular(12),
                  ),
                  child: ClipRRect(
                    borderRadius: BorderRadius.circular(12),
                    child: Image.asset(weaponImage, fit: BoxFit.cover),
                  ),
                )
              else
                const Padding(
                  padding: EdgeInsets.symmetric(vertical: 30),
                  child: Center(
                    child: Text("the player has hidden their weapon",
                      style: TextStyle(fontSize: 16, color: Colors.grey, fontStyle: FontStyle.italic),
                      textAlign: TextAlign.center,
                    ),
                  ),
                ),

              const SizedBox(height: 20),

              // ==================== ARMOR SECTION ====================
              if (showArmor)
                Row(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    Container(
                      decoration: BoxDecoration(
                        border: Border.all(color: Colors.orange.withOpacity(0.5), width: 1), 
                        borderRadius: BorderRadius.circular(12),
                      ),
                      child: ClipRRect(
                        borderRadius: BorderRadius.circular(12), 
                        child: Image.asset(headwearImage, width: 100, height: 100, fit: BoxFit.cover),
                      ),
                    ),
                    const SizedBox(width: 12),
                    Container(
                      decoration: BoxDecoration(
                        border: Border.all(color: Colors.orange.withOpacity(0.5), width: 1), 
                        borderRadius: BorderRadius.circular(12),
                      ),
                      child: ClipRRect(
                        borderRadius: BorderRadius.circular(12), 
                        child: Image.asset(armorImage, width: 100, height: 100, fit: BoxFit.cover),
                      ),
                    ),
                    const SizedBox(width: 12),
                    Container(
                      decoration: BoxDecoration(
                        border: Border.all(color: Colors.orange.withOpacity(0.5), width: 1), 
                        borderRadius: BorderRadius.circular(12),
                      ),
                      child: ClipRRect(
                        borderRadius: BorderRadius.circular(12), 
                        child: Image.asset(footwearImage, width: 100, height: 100, fit: BoxFit.cover),
                      ),
                    ),
                  ],
                )
              else
                const Padding(
                  padding: EdgeInsets.symmetric(vertical: 30),
                  child: Center(
                    child: Text(
                      "The player has hidden their armor",
                      style: TextStyle(fontSize: 16, color: Colors.grey, fontStyle: FontStyle.italic),
                      textAlign: TextAlign.center,
                    ),
                  ),
                ),
            ],

            const SizedBox(height: 20),

            Container(
              padding: const EdgeInsets.all(16),
              decoration: BoxDecoration(
                color: Colors.black26, 
                borderRadius: BorderRadius.circular(12),
              ),
              child: Column(
                children: [
                  Text('Overall Power: ${_profileData!['overallPower'] ?? 0}', style: const TextStyle(fontSize: 16, color: Colors.white)),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}