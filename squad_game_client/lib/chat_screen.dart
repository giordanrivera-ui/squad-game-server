import 'package:flutter/material.dart';
import 'chat_safety.dart';
import 'constants.dart';
import 'socket_service.dart';

class ChatScreen extends StatefulWidget {
  final String partner;

  const ChatScreen({super.key, required this.partner});

  @override
  State<ChatScreen> createState() => _ChatScreenState();
}

class _ChatScreenState extends State<ChatScreen> {
  final TextEditingController _inputController = TextEditingController();

  @override
  void initState() {
    super.initState();
    SocketService().socket?.on('squad-result', _onSquadResult);
    // Messages that arrive while this chat is open count as read
    SocketService().openChatPartner = widget.partner;
    // NEW: Mark conversation as read when opening
    WidgetsBinding.instance.addPostFrameCallback((_) {
      SocketService().markAsRead(partner: widget.partner);
    });
  }

  // Result of accepting a squad invite from this chat.
  void _onSquadResult(dynamic data) {
    if (!mounted || data is! Map || data['action'] != 'accept') return;
    final bool ok = data['success'] == true;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(
      content: Text(data['message']?.toString() ?? (ok ? 'Joined the squad!' : 'Could not join the squad.')),
      backgroundColor: ok ? Colors.green[700] : Colors.red[700],
    ));
  }

  Widget _squadInviteCard(Map<String, dynamic> item, Map<String, dynamic> invite, bool isFromMe) {
    final String response = (invite['response'] ?? '').toString();
    final socketService = SocketService();
    Widget status(String text, Color color) =>
        Text(text, style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold, color: color));

    return Container(
      margin: const EdgeInsets.symmetric(vertical: 8),
      padding: const EdgeInsets.all(16),
      width: double.infinity,
      decoration: BoxDecoration(
        color: Colors.blue[50],
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: Colors.blue, width: 2),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            isFromMe
                ? 'You invited ${invite['target'] ?? widget.partner} to join your squad:'
                : '${invite['from'] ?? widget.partner} has invited you to join the squad:',
            style: const TextStyle(fontSize: 16, fontWeight: FontWeight.bold),
          ),
          const SizedBox(height: 4),
          Text(
            invite['squadName']?.toString() ?? 'Squad',
            style: TextStyle(fontSize: 18, color: Colors.blue[800], fontWeight: FontWeight.bold),
          ),
          const SizedBox(height: 16),
          if (isFromMe)
            Text('Invitation sent.', style: TextStyle(fontSize: 15, fontStyle: FontStyle.italic, color: Colors.grey[800]))
          else if (response == 'accepted')
            status('✅ You accepted this invitation.', Colors.green[800]!)
          else if (response == 'declined')
            status('❌ You declined this invitation.', Colors.red[800]!)
          else if (response == 'joining' && socketService.isSquadAcceptPending(item))
            status('⏳ Joining the squad…', Colors.blue[900]!)
          else
            Row(
              children: [
                Expanded(
                  child: ElevatedButton(
                    onPressed: () => socketService.acceptSquadInvite(item, invite),
                    style: ElevatedButton.styleFrom(backgroundColor: Colors.green, padding: const EdgeInsets.symmetric(vertical: 14)),
                    child: const Text('Accept', style: TextStyle(fontSize: 18, fontWeight: FontWeight.bold)),
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: ElevatedButton(
                    onPressed: () {
                      socketService.declineSquadInvite(item, invite);
                      ScaffoldMessenger.of(context).showSnackBar(
                        const SnackBar(content: Text('You declined the squad invitation.'), backgroundColor: Colors.red),
                      );
                    },
                    style: ElevatedButton.styleFrom(backgroundColor: Colors.red, padding: const EdgeInsets.symmetric(vertical: 14)),
                    child: const Text('Decline', style: TextStyle(fontSize: 18, fontWeight: FontWeight.bold)),
                  ),
                ),
              ],
            ),
        ],
      ),
    );
  }

  @override
  void dispose() {
    SocketService().socket?.off('squad-result', _onSquadResult);
    if (SocketService().openChatPartner == widget.partner) SocketService().openChatPartner = null;
    _inputController.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    final text = _inputController.text.trim();
    if (text.isEmpty) return;
    _inputController.clear();
    final error = await SocketService().sendPrivateMessage(widget.partner, text);
    if (error == null || !mounted) return;
    if (_inputController.text.isEmpty) _inputController.text = text; // so it isn't lost
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text(error), backgroundColor: Colors.red[700]),
    );
  }

  Widget _blockedBar() {
    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
        child: Row(
          children: [
            Expanded(child: Text('You blocked ${widget.partner}.')),
            TextButton(
              onPressed: () => unblockPlayer(context, widget.partner),
              child: const Text('Unblock'),
            ),
          ],
        ),
      ),
    );
  }

  void _handleAccept(Map<String, dynamic> item, Map<String, dynamic> invite) {
    // Marked accepted only once the server confirms the join; if it refuses,
    // the buttons come back. The server's answer is shown by the main screen.
    SocketService().acceptSpecialInvite(item, invite);
    Navigator.pop(context); // close chat
  }

  void _handleDecline(Map<String, dynamic> item, Map<String, dynamic> inviteData) {
    final String leaderName = inviteData['leader'] ?? 'the leader';
    final String declineMsg = "${SocketService().statsNotifier.value['displayName'] ?? 'A player'} has declined the invitation.";

    SocketService().setInviteResponse(item, 'declined');
    // Cancels the invite on the server: joining now needs a new invite.
    SocketService().socket?.emit('decline-special-op-invite', {'leaderName': leaderName});
    SocketService().sendPrivateMessage(leaderName, declineMsg);

    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(content: Text('You declined the invitation.'), backgroundColor: Colors.red),
    );
  }

  @override
  Widget build(BuildContext context) {
    final socketService = SocketService();

    return Scaffold(
      appBar: AppBar(
        title: Text('💬 Chat with ${widget.partner}'),
        actions: [
          if (!isOwnName(widget.partner))
            PlayerSafetyMenu(name: widget.partner, source: ReportSource.private),
        ],
      ),
      body: ValueListenableBuilder<List<Map<String, dynamic>>>(
        valueListenable: socketService.inboxNotifier,
        builder: (context, allMessages, child) {
          // Only messages with this friend
          final chatMessages = allMessages.where((item) {
            if (item['type'] != 'private') return false;
            final data = item['data'] as Map<String, dynamic>;
            final bool isFromMe = data['isFromMe'] ?? false;
            return isFromMe 
              ? (data['to'] == widget.partner) 
              : (data['from'] == widget.partner);
          }).toList();

          // Oldest at top for nice chat flow
          chatMessages.sort((a, b) => 
            (a['timestamp'] ?? '').compareTo(b['timestamp'] ?? ''));

          if (chatMessages.isEmpty) {
            return const Center(child: Text('No messages yet. Say hi! 👋'));
          }

          return ListView.builder(
  reverse: true,           // newest message at bottom
  padding: const EdgeInsets.all(12),
  itemCount: chatMessages.length,
  itemBuilder: (context, index) {
    final item = chatMessages[chatMessages.length - 1 - index];
    final data = item['data'] as Map<String, dynamic>;

    // NEW: Handle both old string messages AND new structured invites
    final rawMsg = data['msg'];
    final bool isFromMe = data['isFromMe'] ?? false;

    // ==================== SQUAD INVITATION CARD ====================
    if (rawMsg is Map && rawMsg['type'] == 'squad_invite') {
      return _squadInviteCard(item, Map<String, dynamic>.from(rawMsg), isFromMe);
    }

    // ==================== SPECIAL INVITATION CARD ====================
if (rawMsg is Map && rawMsg['type'] == 'special_invite') {
  final invite = rawMsg as Map<String, dynamic>;

  return Align(
    alignment: Alignment.centerLeft,
    child: Container(
      margin: const EdgeInsets.symmetric(vertical: 8),
      padding: const EdgeInsets.all(16),
      width: double.infinity,
      decoration: BoxDecoration(
        color: Colors.orange[50],
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: Colors.orange, width: 2),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            '${invite['leader']} has invited you to occupy the ${invite['position']} position in:',
              style: const TextStyle(fontSize: 16, fontWeight: FontWeight.bold),
            ),
          const SizedBox(height: 4),
          Text(
            invite['operation'] ?? 'Special Operation',
            style: const TextStyle(fontSize: 18, color: Colors.orange, fontWeight: FontWeight.bold),
          ),
          const SizedBox(height: 16),
          if (isFromMe)
            Text(
              'Invitation sent to ${invite['target'] ?? widget.partner}.',
              style: TextStyle(fontSize: 15, fontStyle: FontStyle.italic, color: Colors.grey[800]),
            )
          else if (invite['response'] == 'accepted')
            Text(
              '✅ You accepted this invitation.',
              style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold, color: Colors.green[800]),
            )
          else if (invite['response'] == 'joining' && SocketService().isAcceptPending(item))
            Text(
              '⏳ Joining the operation…',
              style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold, color: Colors.orange[900]),
            )
          else if (invite['response'] == 'declined')
            Text(
              '❌ You declined this invitation.',
              style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold, color: Colors.red[800]),
            )
          else
          Row(
            children: [
              Expanded(
                child: ElevatedButton(
                  onPressed: () => _handleAccept(item, invite),
                  style: ElevatedButton.styleFrom(
                    backgroundColor: Colors.green, 
                    padding: const EdgeInsets.symmetric(vertical: 14),
                  ),
                  child: const Text('Accept', style: TextStyle(fontSize: 18, fontWeight: FontWeight.bold)),
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: ElevatedButton(
                  onPressed: () => _handleDecline(item, invite),
                  style: ElevatedButton.styleFrom(
                    backgroundColor: Colors.red, 
                    padding: const EdgeInsets.symmetric(vertical: 14),
                  ),
                  child: const Text('Decline', style: TextStyle(fontSize: 18, fontWeight: FontWeight.bold)),
                ),
              ),
            ],
          ),
        ],
      ),
    ),
  );
}

    // Normal text message
    else {
      final String msgText = rawMsg is String ? rawMsg : 'Special message';
      final String msgId = data['id'] ?? '';

      return Align(
        alignment: isFromMe ? Alignment.centerRight : Alignment.centerLeft,
        child: Container(
          margin: const EdgeInsets.symmetric(vertical: 6),
          padding: const EdgeInsets.all(14),
          decoration: BoxDecoration(
            color: isFromMe ? Colors.blue[100] : Colors.grey[200],
            borderRadius: BorderRadius.circular(18),
          ),
          child: Column(
            crossAxisAlignment: isFromMe 
                ? CrossAxisAlignment.end 
                : CrossAxisAlignment.start,
            children: [
              Text(msgText, style: const TextStyle(fontSize: 16)),
              Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  IconButton(
                    icon: const Icon(Icons.delete_outline, size: 18, color: Colors.red),
                    padding: EdgeInsets.zero,
                    constraints: const BoxConstraints(),
                    onPressed: () => socketService.deleteMessage(msgId),
                  ),
                  if (!isFromMe) ...[
                    const SizedBox(width: 16),
                    IconButton(
                      icon: Icon(Icons.flag_outlined, size: 18, color: Colors.grey[700]),
                      tooltip: 'Report this message',
                      padding: EdgeInsets.zero,
                      constraints: const BoxConstraints(),
                      onPressed: () => showReportDialog(
                        context,
                        widget.partner,
                        source: ReportSource.private,
                        messageId: msgId,
                      ),
                    ),
                  ],
                ],
              ),
            ],
          ),
        ),
      );
    }
  },
);
        },
      ),

      // Bottom input bar
      bottomNavigationBar: ValueListenableBuilder<List<String>>(
        valueListenable: socketService.blockedPlayers,
        builder: (context, blocked, inputBar) =>
            blocked.contains(widget.partner) ? _blockedBar() : inputBar!,
        child: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(8),
          child: Row(
            children: [
              Expanded(
                child: TextField(
                  controller: _inputController,
                  decoration: const InputDecoration(
                    hintText: 'Type a message...',
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.all(Radius.circular(25)),
                    ),
                    contentPadding: EdgeInsets.symmetric(horizontal: 16, vertical: 12),
                    counterText: '',
                  ),
                  maxLength: GameConstants.maxPrivateLength,
                  maxLines: null,
                ),
              ),
              const SizedBox(width: 8),
              IconButton(
                icon: const Icon(Icons.send, color: Colors.blue, size: 32),
                onPressed: _send,
              ),
            ],
          ),
        ),
      ),
      ),
    );
  }
}