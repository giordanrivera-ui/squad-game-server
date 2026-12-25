import 'package:flutter/material.dart';
import 'player_lookup.dart';
import 'socket_service.dart';

// Reporting and blocking players. The server does the work and enforces it (see
// chatSafety.js); these are the menus and dialogs for it.

/// Where the player saw what they report. The server adds the right messages.
enum ReportSource {
  chat('Their latest public messages are sent with the report.'),
  private('The latest messages between you two are sent with the report.'),
  profile('Their name and photo are sent with the report.');

  final String note;
  const ReportSource(this.note);
}

// The same list as REPORT_REASONS in chatSafety.js
const List<String> _reasons = [
  'Harassment or bullying',
  'Hate speech',
  'Threats or violence',
  'Sexual content',
  'Spam or scam',
  'Offensive name or photo',
  'Something else',
];

const int _maxDetailsLength = 500;

bool isOwnName(String name) => name == SocketService().statsNotifier.value['displayName'];

// ==================== SERVER ====================
Future<void> _setBlocked(String name, bool blocked, {String? messageId}) async {
  final answer = await const PlayerLookup().ask(
    blocked ? 'block-player' : 'unblock-player',
    {'name': name, if (messageId != null) 'messageId': messageId},
  );
  SocketService().setBlockedPlayers(answer['blocked']);
}

void _showNotice(ScaffoldMessengerState messenger, String text, {bool isError = false}) {
  messenger.showSnackBar(SnackBar(
    content: Text(text),
    backgroundColor: isError ? Colors.red[700] : null,
  ));
}

// ==================== BLOCK ====================
Future<void> unblockPlayer(BuildContext context, String name) async {
  final messenger = ScaffoldMessenger.of(context);
  try {
    await _setBlocked(name, false);
  } on LookupException catch (e) {
    _showNotice(messenger, e.message, isError: true);
  }
}

Future<void> confirmBlockPlayer(BuildContext context, String name, {String? messageId}) async {
  final messenger = ScaffoldMessenger.of(context);
  final confirmed = await showDialog<bool>(
    context: context,
    builder: (ctx) => AlertDialog(
      title: Text('Block $name?'),
      content: const Text(
        "You won't see their messages, and you can't message or invite each other. "
        "They aren't told.\n\nYou can still meet in the game. Unblock them anytime in Messages.",
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
        TextButton(
          onPressed: () => Navigator.pop(ctx, true),
          style: TextButton.styleFrom(foregroundColor: Colors.red),
          child: const Text('Block'),
        ),
      ],
    ),
  );
  if (confirmed != true) return;
  try {
    await _setBlocked(name, true, messageId: messageId);
  } on LookupException catch (e) {
    _showNotice(messenger, e.message, isError: true);
  }
}

// ==================== REPORT ====================
Future<void> showReportDialog(
  BuildContext context,
  String name, {
  required ReportSource source,
  String? messageId,
}) async {
  final messenger = ScaffoldMessenger.of(context);
  final sent = await showDialog<bool>(
    context: context,
    builder: (_) => _ReportDialog(name: name, source: source, messageId: messageId),
  );
  if (sent == true) _showNotice(messenger, 'Report sent. Thank you.');
}

class _ReportDialog extends StatefulWidget {
  final String name;
  final ReportSource source;
  final String? messageId;

  const _ReportDialog({required this.name, required this.source, this.messageId});

  @override
  State<_ReportDialog> createState() => _ReportDialogState();
}

class _ReportDialogState extends State<_ReportDialog> {
  final TextEditingController _details = TextEditingController();
  late final bool _alreadyBlocked = SocketService().blockedPlayers.value.contains(widget.name);
  String? _reason;
  bool _alsoBlock = false;
  bool _reported = false; // so trying again after a failed block doesn't report twice
  bool _sending = false;
  String? _error;

  @override
  void dispose() {
    _details.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    setState(() {
      _sending = true;
      _error = null;
    });
    try {
      if (!_reported) {
        await const PlayerLookup().ask('report-player', {
          'name': widget.name,
          'reason': _reason,
          'details': _details.text.trim(),
          'source': widget.source.name,
          if (widget.messageId != null) 'messageId': widget.messageId,
        });
        _reported = true;
      }
      if (_alsoBlock) await _setBlocked(widget.name, true, messageId: widget.messageId);
      if (mounted) Navigator.pop(context, true);
    } on LookupException catch (e) {
      if (!mounted) return;
      setState(() {
        _sending = false;
        _error = e.message;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: Text('Report ${widget.name}'),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text("What's wrong?"),
            const SizedBox(height: 8),
            Wrap(
              spacing: 8,
              children: [
                for (final reason in _reasons)
                  ChoiceChip(
                    label: Text(reason),
                    selected: _reason == reason,
                    onSelected: _sending ? null : (_) => setState(() => _reason = reason),
                  ),
              ],
            ),
            const SizedBox(height: 8),
            TextField(
              controller: _details,
              enabled: !_sending,
              maxLength: _maxDetailsLength,
              minLines: 1,
              maxLines: 4,
              decoration: const InputDecoration(labelText: 'Details (optional)'),
            ),
            if (!_alreadyBlocked)
              CheckboxListTile(
                value: _alsoBlock,
                onChanged: _sending ? null : (value) => setState(() => _alsoBlock = value ?? false),
                title: Text('Also block ${widget.name}'),
                contentPadding: EdgeInsets.zero,
                controlAffinity: ListTileControlAffinity.leading,
              ),
            const SizedBox(height: 4),
            Text(widget.source.note, style: Theme.of(context).textTheme.bodySmall),
            if (_error != null) ...[
              const SizedBox(height: 8),
              Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error)),
            ],
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: _sending ? null : () => Navigator.pop(context, _reported),
          child: const Text('Cancel'),
        ),
        TextButton(
          onPressed: _reason == null || _sending ? null : _send,
          child: Text(_sending ? 'Sending...' : 'Send report'),
        ),
      ],
    );
  }
}

// ==================== MENU ====================
/// The three dots next to something another player wrote or made: Report and Block.
class PlayerSafetyMenu extends StatelessWidget {
  final String name;
  final ReportSource source;
  final String? messageId;

  const PlayerSafetyMenu({super.key, required this.name, required this.source, this.messageId});

  @override
  Widget build(BuildContext context) {
    return PopupMenuButton<VoidCallback>(
      tooltip: 'Report or block $name',
      onSelected: (action) => action(),
      itemBuilder: (_) => [
        PopupMenuItem(
          value: () => showReportDialog(context, name, source: source, messageId: messageId),
          child: const ListTile(leading: Icon(Icons.flag_outlined), title: Text('Report')),
        ),
        if (SocketService().blockedPlayers.value.contains(name))
          PopupMenuItem(
            value: () => unblockPlayer(context, name),
            child: const ListTile(leading: Icon(Icons.lock_open), title: Text('Unblock')),
          )
        else
          PopupMenuItem(
            value: () => confirmBlockPlayer(context, name, messageId: messageId),
            child: const ListTile(leading: Icon(Icons.block), title: Text('Block')),
          ),
      ],
    );
  }
}

// ==================== BLOCKED PLAYERS ====================
/// Opens the list of blocked players. Shows nothing if there are none.
class BlockedPlayersTile extends StatelessWidget {
  const BlockedPlayersTile({super.key});

  @override
  Widget build(BuildContext context) {
    return ValueListenableBuilder<List<String>>(
      valueListenable: SocketService().blockedPlayers,
      builder: (context, blocked, _) {
        if (blocked.isEmpty) return const SizedBox.shrink();
        return ListTile(
          leading: const Icon(Icons.block, color: Colors.white70),
          title: Text('Blocked players (${blocked.length})', style: const TextStyle(color: Colors.white)),
          trailing: const Icon(Icons.chevron_right, color: Colors.white70),
          onTap: () => Navigator.push(
            context,
            MaterialPageRoute(builder: (_) => const BlockedPlayersScreen()),
          ),
        );
      },
    );
  }
}

class BlockedPlayersScreen extends StatelessWidget {
  const BlockedPlayersScreen({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Blocked players')),
      body: ValueListenableBuilder<List<String>>(
        valueListenable: SocketService().blockedPlayers,
        builder: (context, blocked, _) {
          if (blocked.isEmpty) return const Center(child: Text('You have no blocked players.'));
          return ListView(
            children: [
              for (final name in blocked)
                ListTile(
                  leading: const Icon(Icons.person),
                  title: Text(name),
                  trailing: TextButton(
                    onPressed: () => unblockPlayer(context, name),
                    child: const Text('Unblock'),
                  ),
                ),
            ],
          );
        },
      ),
    );
  }
}
