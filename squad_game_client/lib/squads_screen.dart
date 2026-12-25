import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:intl/intl.dart';
import 'socket_service.dart';
import 'game_header.dart';

// Squads screen (side menu → Squads).
// - Not in a squad: five cards, one per squad. A vacant squad (no leader) can be
//   claimed by tapping its card; the player becomes its Squad Leader. It may still
//   have members and money, if its last leader died.
// - In a squad: the squad's leader, assistant, bank and members, management
//   actions for the leader/assistant, and a button to leave. A second tab shows
//   all the squads (while in a squad, only that one can be claimed, if it's vacant).
// The server (squads.js) checks every action.
class SquadsScreen extends StatefulWidget {
  final String time;
  final VoidCallback onMenuPressed;

  const SquadsScreen({
    super.key,
    required this.time,
    required this.onMenuPressed,
  });

  @override
  State<SquadsScreen> createState() => _SquadsScreenState();
}

// Accent colour per squad card (squad1 … squad5).
const Map<String, Color> _squadColors = {
  'squad1': Color(0xFFC62828),
  'squad2': Color(0xFF1565C0),
  'squad3': Color(0xFF2E7D32),
  'squad4': Color(0xFFF9A825),
  'squad5': Color(0xFF6A1B9A),
};

class _SquadsScreenState extends State<SquadsScreen> {
  List<Map<String, dynamic>> _squads = [];
  Map<String, dynamic>? _mySquad;
  Map<String, dynamic> _limits = {};
  bool _loading = true;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    final socket = SocketService().socket;
    socket?.on('squads-data', _onSquadsData);
    socket?.on('squads-changed', _onSquadsChanged);
    socket?.on('squad-result', _onSquadResult);
    socket?.on('squad-invite-result', _onInviteResult);
    _request();
  }

  @override
  void dispose() {
    final socket = SocketService().socket;
    socket?.off('squads-data', _onSquadsData);
    socket?.off('squads-changed', _onSquadsChanged);
    socket?.off('squad-result', _onSquadResult);
    socket?.off('squad-invite-result', _onInviteResult);
    super.dispose();
  }

  void _request() => SocketService().socket?.emit('squads-request');

  void _onSquadsData(dynamic data) {
    if (!mounted || data is! Map) return;
    setState(() {
      _squads = ((data['squads'] as List?) ?? []).map((s) => Map<String, dynamic>.from(s as Map)).toList();
      _mySquad = data['mySquad'] == null ? null : Map<String, dynamic>.from(data['mySquad'] as Map);
      _limits = data['limits'] == null ? {} : Map<String, dynamic>.from(data['limits'] as Map);
      _loading = false;
    });
  }

  void _onSquadsChanged(dynamic _) {
    if (mounted) _request();
  }

  void _onSquadResult(dynamic data) {
    if (!mounted || data is! Map) return;
    // Squad invites accepted or declined from a chat are reported there, not here.
    // Assuming command is reported by main.dart.
    if (const ['accept', 'decline', 'assume'].contains(data['action'])) return;
    setState(() => _busy = false);
    _showSnack(data['message']?.toString() ?? '', data['success'] == true);
  }

  void _onInviteResult(dynamic data) {
    if (!mounted || data is! Map) return;
    _showSnack(
      data['success'] == true
          ? 'Invitation sent to ${data['target']}.'
          : (data['message']?.toString() ?? 'Could not send the invitation.'),
      data['success'] == true,
    );
  }

  void _showSnack(String message, bool success) {
    if (message.isEmpty) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text(message), backgroundColor: success ? Colors.green[700] : Colors.red[700]),
    );
  }

  void _emit(String event, [Map<String, dynamic>? data]) {
    setState(() => _busy = true);
    SocketService().socket?.emit(event, data ?? {});
  }

  // ==================== ACTIONS ====================
  Future<void> _claim(Map<String, dynamic> squad) async {
    final bool hasMembers = ((squad['memberCount'] as num?) ?? 0) > 0;
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text('Claim ${squad['name']}?'),
        content: Text('This squad is vacant. If you claim it, you will become its Squad Leader.'
            '${hasMembers ? ' Its members and its bank stay with the squad.' : ''}'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          ElevatedButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Claim')),
        ],
      ),
    );
    if (ok == true) _emit('squad-claim', {'squadId': squad['id']});
  }

  Future<String?> _askText({
    required String title,
    required String label,
    String initial = '',
    int? maxLength,
    String confirm = 'Save',
  }) {
    final controller = TextEditingController(text: initial);
    return showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(title),
        content: TextField(
          controller: controller,
          autofocus: true,
          maxLength: maxLength,
          decoration: InputDecoration(labelText: label),
          onSubmitted: (v) => Navigator.pop(ctx, v),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cancel')),
          ElevatedButton(onPressed: () => Navigator.pop(ctx, controller.text), child: Text(confirm)),
        ],
      ),
    );
  }

  Future<void> _editName() async {
    final value = await _askText(
      title: 'Change squad name',
      label: 'Squad name',
      initial: _mySquad?['name'] ?? '',
      maxLength: (_limits['nameMax'] as num?)?.toInt() ?? 24,
    );
    if (value != null) _emit('squad-update', {'name': value});
  }

  Future<void> _editTagline() async {
    final value = await _askText(
      title: 'Change squad tagline',
      label: 'Tagline',
      initial: _mySquad?['tagline'] ?? '',
      maxLength: (_limits['taglineMax'] as num?)?.toInt() ?? 60,
    );
    if (value != null) _emit('squad-update', {'tagline': value});
  }

  Future<void> _invite() async {
    final name = await _askText(title: 'Invite a player', label: "Player's name", confirm: 'Send invite');
    final target = name?.trim() ?? '';
    if (target.isEmpty) return;
    // Sent as a private message; the server checks it and records the invite.
    SocketService().sendPrivateMessage(target, {'type': 'squad_invite'});
  }

  Future<void> _promote(String memberName) async {
    final hasAssistant = _mySquad?['assistantName'] != null;
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text('Promote $memberName?'),
        content: Text(hasAssistant
            ? '$memberName will become the Assistant Squad Leader, replacing ${_mySquad?['assistantName']}.'
            : '$memberName will become the Assistant Squad Leader.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          ElevatedButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Promote')),
        ],
      ),
    );
    if (ok == true) _emit('squad-promote', {'memberName': memberName});
  }

  Future<void> _deposit() async {
    final int balance = ((SocketService().statsNotifier.value['balance'] as num?) ?? 0).floor();
    final int? amount = await _askAmount(
      title: 'Deposit to Squad Bank',
      availableLabel: 'Your balance',
      available: balance,
      allLabel: 'Deposit everything',
      tooMuch: "You don't have that much money",
      note: 'Only the Squad Leader can withdraw money from the squad bank.',
      confirm: 'Deposit',
    );
    if (amount != null) _emit('squad-deposit', {'amount': amount});
  }

  Future<void> _withdraw() async {
    final int bank = ((_mySquad?['bank'] as num?) ?? 0).floor();
    final int? amount = await _askAmount(
      title: 'Withdraw from Squad Bank',
      availableLabel: 'Squad bank',
      available: bank,
      allLabel: 'Withdraw everything',
      tooMuch: "The squad bank doesn't have that much",
      note: 'The money goes into your own balance.',
      confirm: 'Withdraw',
    );
    if (amount != null) _emit('squad-withdraw', {'amount': amount});
  }

  Future<int?> _askAmount({
    required String title,
    required String availableLabel,
    required int available,
    required String allLabel,
    required String tooMuch,
    required String note,
    required String confirm,
  }) async {
    final int balance = available;
    final money = NumberFormat.currency(symbol: '\$', decimalDigits: 0);
    final controller = TextEditingController();
    final int? amount = await showDialog<int>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setDialogState) {
          final int? value = int.tryParse(controller.text.replaceAll(',', '').trim());
          final String? error = controller.text.isEmpty
              ? null
              : (value == null || value < 1)
                  ? 'Enter a whole amount of at least \$1'
                  : value > balance
                      ? tooMuch
                      : null;
          final bool valid = value != null && value >= 1 && value <= balance;
          return AlertDialog(
            title: Text(title),
            content: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('$availableLabel: ${money.format(balance)}'),
                const SizedBox(height: 8),
                TextField(
                  controller: controller,
                  autofocus: true,
                  keyboardType: TextInputType.number,
                  decoration: InputDecoration(labelText: 'Amount', prefixText: '\$ ', errorText: error),
                  onChanged: (_) => setDialogState(() {}),
                ),
                const SizedBox(height: 4),
                TextButton(
                  onPressed: balance > 0
                      ? () => setDialogState(() => controller.text = balance.toString())
                      : null,
                  child: Text(allLabel),
                ),
                Text(note, style: const TextStyle(fontSize: 12, color: Colors.black54)),
              ],
            ),
            actions: [
              TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cancel')),
              ElevatedButton(
                onPressed: valid ? () => Navigator.pop(ctx, value) : null,
                child: Text(confirm),
              ),
            ],
          );
        },
      ),
    );
    return amount;
  }

  Future<void> _kick(String memberName) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text('Kick $memberName?'),
        content: Text('$memberName will be removed from ${_mySquad?['name']} and will need a new invitation to rejoin.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          ElevatedButton(
            style: ElevatedButton.styleFrom(backgroundColor: Colors.red[700], foregroundColor: Colors.white),
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Kick'),
          ),
        ],
      ),
    );
    if (ok == true) _emit('squad-kick', {'memberName': memberName});
  }

  Future<void> _leave() async {
    final role = _mySquad?['myRole'];
    final hasAssistant = _mySquad?['assistantName'] != null;
    final String warning = role == 'leader'
        ? (hasAssistant
            ? '${_mySquad?['assistantName']} will become the Squad Leader.'
            : 'You have no Assistant Squad Leader, so the squad will disband and every member will be removed. The squad becomes vacant.')
        : 'You will need a new invitation to join again.';
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text('Leave ${_mySquad?['name']}?'),
        content: Text(warning),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          ElevatedButton(
            style: ElevatedButton.styleFrom(backgroundColor: Colors.red[700], foregroundColor: Colors.white),
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Leave squad'),
          ),
        ],
      ),
    );
    if (ok == true) _emit('squad-leave');
  }

  // ==================== BUILD ====================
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

            // ==================== HEADING ====================
            Container(
              width: double.infinity,
              padding: const EdgeInsets.fromLTRB(14, 20, 14, 10),
              child: Text(
                'Squads',
                textAlign: TextAlign.center,
                style: GoogleFonts.bebasNeue(
                  fontSize: 38,
                  fontWeight: FontWeight.bold,
                  color: const Color.fromARGB(211, 255, 255, 255),
                  letterSpacing: 1.8,
                ),
              ),
            ),

            // ==================== CONTENT ====================
            Expanded(
              child: Container(
                width: double.infinity,
                color: Colors.black.withValues(alpha: 0.25),
                child: _loading
                    ? const Center(child: CircularProgressIndicator())
                    : (_mySquad != null ? _buildSquadTabs(_mySquad!) : _buildSquadCards()),
              ),
            ),
          ],
        ),
      ),
    );
  }

  // ---------- In a squad: switch between their own squad and all squads ----------
  Widget _buildSquadTabs(Map<String, dynamic> mySquad) {
    return DefaultTabController(
      length: 2,
      child: Column(
        children: [
          const TabBar(
            labelColor: Colors.orange,
            unselectedLabelColor: Colors.grey,
            indicatorColor: Colors.orange,
            tabs: [
              Tab(text: 'My Squad'),
              Tab(text: 'All Squads'),
            ],
          ),
          Expanded(
            child: TabBarView(
              children: [
                _buildMySquad(mySquad),
                _buildSquadCards(),
              ],
            ),
          ),
        ],
      ),
    );
  }

  // ---------- The five squad cards ----------
  Widget _buildSquadCards() {
    return LayoutBuilder(
      builder: (context, constraints) {
        const double gap = 14;
        final int columns = constraints.maxWidth >= 900 ? 3 : (constraints.maxWidth >= 560 ? 2 : 1);
        final double cardWidth = (constraints.maxWidth - gap * (columns + 1)) / columns;

        return SingleChildScrollView(
          key: const PageStorageKey('all-squads'),
          padding: const EdgeInsets.all(gap),
          child: Column(
            children: [
              if (_mySquad == null) ...[
                const Text(
                  'Tap a vacant squad to claim it and become its Squad Leader.',
                  textAlign: TextAlign.center,
                  style: TextStyle(color: Colors.white70, fontSize: 13),
                ),
                const SizedBox(height: gap),
              ],
              Wrap(
                alignment: WrapAlignment.center,
                spacing: gap,
                runSpacing: gap,
                children: [
                  for (final squad in _squads)
                    SizedBox(width: cardWidth, child: _squadCard(squad)),
                ],
              ),
            ],
          ),
        );
      },
    );
  }

  Widget _squadCard(Map<String, dynamic> squad) {
    final bool vacant = squad['vacant'] == true;
    final bool isMine = _mySquad != null && squad['id'] == _mySquad!['id'];
    final bool canClaim = vacant && (_mySquad == null || isMine); // one squad at a time
    final int memberCount = (squad['memberCount'] as num?)?.toInt() ?? 0;
    final Color color = _squadColors[squad['id']] ?? Colors.blueGrey;
    final String tagline = (squad['tagline'] ?? '').toString();

    return Material(
      color: Colors.transparent,
      child: InkWell(
        borderRadius: BorderRadius.circular(16),
        onTap: canClaim && !_busy ? () => _claim(squad) : null,
        child: Container(
          padding: const EdgeInsets.all(16),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(16),
            gradient: LinearGradient(
              begin: Alignment.topLeft,
              end: Alignment.bottomRight,
              colors: vacant
                  ? [Colors.grey[800]!.withValues(alpha: 0.85), Colors.black.withValues(alpha: 0.85)]
                  : [Color.lerp(color, Colors.black, 0.15)!, Color.lerp(color, Colors.black, 0.6)!],
            ),
            border: Border.all(color: vacant ? Colors.white38 : color, width: 2),
            boxShadow: const [BoxShadow(color: Colors.black54, blurRadius: 8, offset: Offset(0, 4))],
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Text(
                      squad['name'] ?? '',
                      style: GoogleFonts.bebasNeue(fontSize: 28, color: Colors.white, letterSpacing: 1.2),
                    ),
                  ),
                  if (vacant || isMine)
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                      decoration: BoxDecoration(
                        color: isMine ? Colors.white : Colors.amber[700],
                        borderRadius: BorderRadius.circular(8),
                      ),
                      child: Text(isMine ? 'YOUR SQUAD' : 'VACANT', style: const TextStyle(fontSize: 11, fontWeight: FontWeight.bold, color: Colors.black)),
                    ),
                ],
              ),
              const SizedBox(height: 2),
              Text(
                tagline.isNotEmpty ? '“$tagline”' : 'No tagline yet',
                style: TextStyle(
                  fontSize: 14,
                  fontStyle: FontStyle.italic,
                  color: tagline.isNotEmpty ? Colors.white : Colors.white54,
                ),
              ),
              const SizedBox(height: 12),
              Row(
                children: [
                  Icon(canClaim ? Icons.person_add_alt_1 : Icons.military_tech, color: Colors.white70, size: 20),
                  const SizedBox(width: 6),
                  Expanded(
                    child: Text(
                      canClaim
                          ? 'No Squad Leader · Tap to claim'
                          : vacant
                              ? 'No Squad Leader'
                              : squad['awaitingCommand'] == true
                                  ? 'Squad Leader died · Assistant taking command'
                                  : 'Squad Leader: ${squad['leaderName']}',
                      style: TextStyle(
                        fontSize: 15,
                        fontWeight: FontWeight.bold,
                        color: vacant ? Colors.amber[300] : Colors.white,
                      ),
                    ),
                  ),
                  if (!vacant || memberCount > 0)
                    Text('$memberCount member${memberCount == 1 ? '' : 's'}', style: const TextStyle(color: Colors.white70, fontSize: 13)),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }

  // ---------- In a squad: details, members and actions ----------
  Widget _buildMySquad(Map<String, dynamic> s) {
    final String role = (s['myRole'] ?? 'member').toString();
    final bool canManage = role == 'leader' || role == 'assistant';
    final Color color = _squadColors[s['id']] ?? Colors.blueGrey;
    final members = ((s['members'] as List?) ?? []).map((m) => Map<String, dynamic>.from(m as Map)).toList();
    final String tagline = (s['tagline'] ?? '').toString();
    final bank = NumberFormat.currency(symbol: '\$', decimalDigits: 0).format((s['bank'] as num?) ?? 0);

    return Center(
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 640),
        child: ListView(
          key: const PageStorageKey('my-squad'),
          padding: const EdgeInsets.all(14),
          children: [
            // Squad name + tagline
            Container(
              padding: const EdgeInsets.all(16),
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(16),
                gradient: LinearGradient(colors: [Color.lerp(color, Colors.black, 0.15)!, Color.lerp(color, Colors.black, 0.6)!]),
                border: Border.all(color: color, width: 2),
              ),
              child: Column(
                children: [
                  Text(s['name'] ?? '', textAlign: TextAlign.center, style: GoogleFonts.bebasNeue(fontSize: 34, color: Colors.white, letterSpacing: 1.4)),
                  Text(
                    tagline.isNotEmpty ? '“$tagline”' : 'No tagline',
                    textAlign: TextAlign.center,
                    style: TextStyle(fontSize: 15, fontStyle: FontStyle.italic, color: tagline.isNotEmpty ? Colors.white : Colors.white54),
                  ),
                ],
              ),
            ),
            const SizedBox(height: 12),

            // Leader / assistant / bank
            _panel(Column(
              children: [
                _infoRow(Icons.military_tech, 'Squad Leader', s['leaderName'] ?? '—'),
                _infoRow(Icons.shield, 'Assistant Squad Leader', s['assistantName'] ?? 'None'),
                _infoRow(Icons.account_balance, 'Squad Bank', bank),
                const SizedBox(height: 8),
                Row(
                  children: [
                    Expanded(
                      child: ElevatedButton.icon(
                        onPressed: _busy ? null : _deposit,
                        icon: const Icon(Icons.savings, size: 18),
                        label: const Text('Deposit'),
                        style: ElevatedButton.styleFrom(backgroundColor: Colors.green[700], foregroundColor: Colors.white),
                      ),
                    ),
                    if (role == 'leader') ...[
                      const SizedBox(width: 8),
                      Expanded(
                        child: ElevatedButton.icon(
                          onPressed: _busy || ((s['bank'] as num?) ?? 0) < 1 ? null : _withdraw,
                          icon: const Icon(Icons.payments, size: 18),
                          label: const Text('Withdraw'),
                          style: ElevatedButton.styleFrom(backgroundColor: Colors.orange[800], foregroundColor: Colors.white),
                        ),
                      ),
                    ],
                  ],
                ),
              ],
            )),
            const SizedBox(height: 12),

            // The leader died: the assistant takes over, or anyone can claim it
            if (s['awaitingCommand'] == true && role == 'assistant') ...[
              Center(child: _actionButton(Icons.military_tech, 'Assume Command', SocketService().assumeSquadCommand)),
              const SizedBox(height: 12),
            ] else if (s['vacant'] == true) ...[
              Center(child: _actionButton(Icons.military_tech, 'Claim squad', () => _claim(s))),
              const SizedBox(height: 12),
            ],

            // Leader / assistant actions
            if (canManage) ...[
              Wrap(
                spacing: 8,
                runSpacing: 8,
                alignment: WrapAlignment.center,
                children: [
                  _actionButton(Icons.edit, 'Change name', _editName),
                  _actionButton(Icons.format_quote, 'Change tagline', _editTagline),
                  _actionButton(Icons.person_add, 'Invite player', _invite),
                ],
              ),
              const SizedBox(height: 12),
            ],

            // Members
            _panel(Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'Members (${members.length}${_limits['maxMembers'] != null ? '/${_limits['maxMembers']}' : ''})',
                  style: const TextStyle(color: Colors.white, fontSize: 17, fontWeight: FontWeight.bold),
                ),
                const SizedBox(height: 6),
                for (final m in members) _memberRow(m, isLeader: role == 'leader'),
              ],
            )),
            const SizedBox(height: 18),

            // Leave
            ElevatedButton.icon(
              onPressed: _busy ? null : _leave,
              icon: const Icon(Icons.logout),
              label: const Text('Leave Squad', style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold)),
              style: ElevatedButton.styleFrom(
                backgroundColor: Colors.red[700],
                foregroundColor: Colors.white,
                padding: const EdgeInsets.symmetric(vertical: 14),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _panel(Widget child) => Container(
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(
          color: Colors.black.withValues(alpha: 0.55),
          borderRadius: BorderRadius.circular(14),
          border: Border.all(color: Colors.white24),
        ),
        child: child,
      );

  Widget _infoRow(IconData icon, String label, String value) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 5),
        child: Row(
          children: [
            Icon(icon, color: Colors.white70, size: 20),
            const SizedBox(width: 10),
            Text(label, style: const TextStyle(color: Colors.white70, fontSize: 15)),
            const SizedBox(width: 10),
            Expanded(
              child: Text(value,
                  textAlign: TextAlign.right,
                  style: const TextStyle(color: Colors.white, fontSize: 15, fontWeight: FontWeight.bold)),
            ),
          ],
        ),
      );

  Widget _actionButton(IconData icon, String label, VoidCallback onPressed) => ElevatedButton.icon(
        onPressed: _busy ? null : onPressed,
        icon: Icon(icon, size: 18),
        label: Text(label),
        style: ElevatedButton.styleFrom(backgroundColor: Colors.blueGrey[700], foregroundColor: Colors.white),
      );

  Widget _memberRow(Map<String, dynamic> m, {required bool isLeader}) {
    final String role = (m['role'] ?? 'member').toString();
    final String name = (m['displayName'] ?? '').toString();
    final (String? badge, Color badgeColor) = switch (role) {
      'leader' => ('Squad Leader', Colors.amber[700]!),
      'assistant' => ('Assistant', Colors.lightBlue[700]!),
      _ => (null, Colors.transparent),
    };
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 4),
      child: Row(
        children: [
          const Icon(Icons.person, color: Colors.white70, size: 20),
          const SizedBox(width: 8),
          Expanded(child: Text(name, style: const TextStyle(color: Colors.white, fontSize: 15))),
          if (badge != null)
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
              decoration: BoxDecoration(color: badgeColor, borderRadius: BorderRadius.circular(8)),
              child: Text(badge, style: const TextStyle(color: Colors.white, fontSize: 11, fontWeight: FontWeight.bold)),
            ),
          if (isLeader && role == 'member')
            TextButton.icon(
              onPressed: _busy ? null : () => _promote(name),
              icon: const Icon(Icons.arrow_upward, size: 16),
              label: const Text('Promote'),
              style: TextButton.styleFrom(foregroundColor: Colors.lightBlue[200]),
            ),
          if (isLeader && role != 'leader')
            TextButton.icon(
              onPressed: _busy ? null : () => _kick(name),
              icon: const Icon(Icons.person_remove, size: 16),
              label: const Text('Kick'),
              style: TextButton.styleFrom(foregroundColor: Colors.red[300]),
            ),
        ],
      ),
    );
  }
}
