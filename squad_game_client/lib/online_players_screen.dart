import 'package:flutter/material.dart';
import 'chat_screen.dart';
import 'chat_safety.dart';
import 'view_profile.dart';
import 'socket_service.dart';
import 'invite_to_special_op_screen.dart';
import 'player_lookup.dart';
import 'game_header.dart';

class OnlinePlayersScreen extends StatefulWidget {
  final List<String> onlinePlayers;
  final String time;
  final VoidCallback onMenuPressed;

  const OnlinePlayersScreen({
    super.key,
    required this.onlinePlayers,
    required this.time,
    required this.onMenuPressed,
  });

  @override
  State<OnlinePlayersScreen> createState() => _OnlinePlayersScreenState();
}

class _OnlinePlayersScreenState extends State<OnlinePlayersScreen> {
  final TextEditingController _searchController = TextEditingController();
  List<Map<String, dynamic>> _searchResults = [];
  bool _isSearching = false;
  String _searchError = '';

  @override
  void dispose() {
    _searchController.dispose();
    super.dispose();
  }

  Future<void> _searchPlayers(String query) async {
    if (query.isEmpty) {
      setState(() {
        _searchResults = [];
        _searchError = '';
      });
      return;
    }

    setState(() {
      _isSearching = true;
      _searchError = '';
    });

    try {
      final players = await const PlayerLookup().search(query);
      if (!mounted) return;
      setState(() {
        _searchResults = players;
        _isSearching = false;
        if (players.isEmpty) _searchError = 'No players found.';
      });
    } on LookupException catch (e) {
      if (!mounted) return;
      setState(() {
        _searchError = e.message;
        _isSearching = false;
      });
    }
  }

  void _showPlayerMenu(BuildContext context, String name) {
    final stats = SocketService().statsNotifier.value;
    final String currentDisplayName = (stats['displayName'] ?? '').toString();
    final bool hasActiveSpecialOp =
        (stats['activeSpecialOperation'] ?? '').toString().isNotEmpty;
    final bool isSelf = name == currentDisplayName;

    final bool isBlocked = SocketService().blockedPlayers.value.contains(name);
    final screenContext = context; // stays when the menu closes

    showModalBottomSheet(
      context: context,
      shape: const RoundedRectangleBorder(
          borderRadius: BorderRadius.vertical(top: Radius.circular(20))),
      builder: (context) => Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          ListTile(
            leading: const Icon(Icons.person),
            title: Text('View $name\'s Profile'),
            onTap: () {
              Navigator.pop(context);
              Navigator.push(
                  context,
                  MaterialPageRoute(
                      builder: (_) => ViewProfileScreen(displayName: name)));
            },
          ),
          ListTile(
            leading: const Icon(Icons.message),
            title: const Text('Message'),
            onTap: () {
              Navigator.pop(context);
              Navigator.push(
                context,
                MaterialPageRoute(builder: (_) => ChatScreen(partner: name)),
              );
            },
          ),
          if (hasActiveSpecialOp && !isSelf)
            ListTile(
              leading: const Icon(Icons.group_add),
              title: const Text('Invite to Special Operation'),
              onTap: () {
                Navigator.pop(context);
                Navigator.push(
                  context,
                  MaterialPageRoute(
                    builder: (_) => InviteToSpecialOpScreen(targetName: name),
                  ),
                );
              },
            ),
          if (!isSelf) ...[
            ListTile(
              leading: const Icon(Icons.flag_outlined),
              title: const Text('Report'),
              onTap: () {
                Navigator.pop(context);
                showReportDialog(screenContext, name, source: ReportSource.profile);
              },
            ),
            ListTile(
              leading: Icon(isBlocked ? Icons.lock_open : Icons.block),
              title: Text(isBlocked ? 'Unblock' : 'Block'),
              onTap: () {
                Navigator.pop(context);
                isBlocked ? unblockPlayer(screenContext, name) : confirmBlockPlayer(screenContext, name);
              },
            ),
          ],
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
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

            // ==================== CONTENT ====================
            Expanded(
              child: SafeArea(
                top: false,
                child: Container(
                  color: Colors.black.withOpacity(0.2),
                  child: Column(
                    children: [
                      Padding(
                        padding: const EdgeInsets.all(16.0),
                        child: TextField(
                          controller: _searchController,
                          decoration: InputDecoration(
                            labelText: 'Search for players',
                            suffixIcon: IconButton(
                              icon: const Icon(Icons.search),
                              onPressed: () =>
                                  _searchPlayers(_searchController.text),
                            ),
                            border: const OutlineInputBorder(),
                          ),
                          onSubmitted: _searchPlayers,
                        ),
                      ),
                      if (_isSearching)
                        const Center(child: CircularProgressIndicator()),
                      if (_searchError.isNotEmpty)
                        Center(child: Text(_searchError)),
                      if (_searchResults.isNotEmpty)
                        Expanded(
                          child: ListView.builder(
                            itemCount: _searchResults.length,
                            itemBuilder: (context, index) {
                              final player = _searchResults[index];
                              final name = player['displayName'] as String;
                              final type = player['type'] as String;
                              final displayText =
                                  type == 'dead' ? '$name (Dead)' : name;
                              return ListTile(
                                title: Text(displayText, style: TextStyle(color: const Color.fromARGB(188, 255, 255, 255)),),
                                onTap: () => Navigator.push(
                                  context,
                                  MaterialPageRoute(
                                    builder: (_) => ViewProfileScreen(
                                      displayName: name,
                                      isDead: type == 'dead',
                                    ),
                                  ),
                                ),
                              );
                            },
                          ),
                        ),
                      const Divider(),
                      Expanded(
                        child: ListView.builder(
                          itemCount: widget.onlinePlayers.length,
                          itemBuilder: (context, index) {
                            final name = widget.onlinePlayers[index];
                            return ListTile(
                              leading: const Icon(Icons.person,
                                  color: Colors.blue),
                              title: Text(name,
                                  style: const TextStyle(fontSize: 18, color: Color.fromARGB(166, 255, 255, 255))),
                              onTap: () =>
                                  _showPlayerMenu(context, name),
                            );
                          },
                        ),
                      ),
                    ],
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