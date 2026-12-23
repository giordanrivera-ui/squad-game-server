import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:intl/intl.dart';
import 'game_header.dart';
import 'socket_service.dart';

// Blackjack screen (side menu → Blackjack).
// Shows who owns the blackjack table where the player is, or lets the player
// claim it when it has no owner. The owner can put money into the table and take
// it out. The server (blackjack.js) checks every action.
class BlackjackScreen extends StatefulWidget {
  final String time;
  final VoidCallback onMenuPressed;

  const BlackjackScreen({super.key, required this.time, required this.onMenuPressed});

  @override
  State<BlackjackScreen> createState() => _BlackjackScreenState();
}

class _BlackjackScreenState extends State<BlackjackScreen> {
  static final _money = NumberFormat.currency(symbol: '\$', decimalDigits: 0);

  // location, ownerName (null = no owner), isMine and, for the owner only,
  // balance. Null while loading.
  Map<String, dynamic>? _table;
  bool _failed = false;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    final socket = SocketService().socket;
    socket?.on('blackjack-table', _onTable);
    socket?.on('blackjack-table-changed', _onTableChanged);
    socket?.on('blackjack-error', _onError);
    socket?.on('init', _onInit);
    _request();
  }

  @override
  void dispose() {
    final socket = SocketService().socket;
    socket?.off('blackjack-table', _onTable);
    socket?.off('blackjack-table-changed', _onTableChanged);
    socket?.off('blackjack-error', _onError);
    socket?.off('init', _onInit);
    super.dispose();
  }

  void _request() => SocketService().socket?.emit('blackjack-table-request');

  // Logged in again after a lost connection
  void _onInit(dynamic _) => _request();

  void _onTable(dynamic data) {
    if (!mounted || data is! Map) return;
    setState(() {
      _failed = data['error'] == true;
      _table = _failed ? null : Map<String, dynamic>.from(data);
      _busy = false;
    });
  }

  void _onTableChanged(dynamic data) {
    if (mounted && data is Map && data['location'] == _table?['location']) _request();
  }

  void _onError(dynamic data) {
    if (!mounted || data is! Map) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text(data['message']?.toString() ?? ''), backgroundColor: Colors.red[700]),
    );
  }

  void _claim() {
    setState(() => _busy = true);
    SocketService().socket?.emit('blackjack-claim', {'location': _table?['location']});
  }

  Future<void> _moveMoney({required bool deposit}) async {
    final location = _table?['location'];
    final num available = deposit
        ? (SocketService().statsNotifier.value['balance'] as num? ?? 0)
        : (_table?['balance'] as num? ?? 0);
    final amount = await showDialog<int>(
      context: context,
      builder: (_) => _AmountDialog(deposit: deposit, available: available.floor()),
    );
    if (amount == null || !mounted) return;
    setState(() => _busy = true);
    SocketService().socket?.emit('blackjack-money', {
      'location': location,
      'action': deposit ? 'deposit' : 'withdraw',
      'amount': amount,
    });
  }

  void _tryAgain() {
    setState(() => _failed = false);
    _request();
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
            Expanded(
              child: Center(
                child: SingleChildScrollView(
                  padding: const EdgeInsets.all(24),
                  child: _buildTable(),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  // ==================== TABLE OWNER ====================
  Widget _buildTable() {
    if (_failed) {
      return _message('Could not load the blackjack table.', button: 'Try again', onPressed: _tryAgain);
    }
    final table = _table;
    if (table == null) return const CircularProgressIndicator(color: Colors.orange);

    final location = table['location'];
    if (table['isMine'] == true) return _buildMyTable(location, (table['balance'] as num? ?? 0).floor());
    if (table['ownerName'] != null) {
      return _message('The blackjack table in $location is owned by ${table['ownerName']}.');
    }
    return _message(
      'The blackjack table in $location has no owner. You may claim it and become its owner!',
      button: _busy ? 'Claiming...' : 'Claim table',
      onPressed: _busy ? null : _claim,
    );
  }

  Widget _buildMyTable(String location, int balance) {
    return Column(
      children: [
        _message('You own the blackjack table in $location.'),
        const SizedBox(height: 28),
        const Text('Table balance', style: TextStyle(color: Colors.white70, fontSize: 16)),
        Text(
          _money.format(balance),
          textAlign: TextAlign.center,
          style: const TextStyle(color: Colors.greenAccent, fontSize: 36, fontWeight: FontWeight.bold),
        ),
        if (balance == 0) ...[
          const SizedBox(height: 8),
          const Text(
            'You must put money into this table.',
            textAlign: TextAlign.center,
            style: TextStyle(color: Colors.orangeAccent, fontSize: 16),
          ),
        ],
        const SizedBox(height: 24),
        Wrap(
          spacing: 12,
          runSpacing: 12,
          alignment: WrapAlignment.center,
          children: [
            _button('Deposit', _busy ? null : () => _moveMoney(deposit: true), width: 150),
            _button('Withdraw', _busy || balance == 0 ? null : () => _moveMoney(deposit: false), width: 150),
          ],
        ),
      ],
    );
  }

  Widget _button(String label, VoidCallback? onPressed, {double width = 200}) {
    return ElevatedButton(
      onPressed: onPressed,
      style: ElevatedButton.styleFrom(
        backgroundColor: Colors.orange,
        foregroundColor: Colors.black87,
        disabledBackgroundColor: Colors.grey[700],
        disabledForegroundColor: Colors.white70,
        minimumSize: Size(width, 48),
      ),
      child: Text(label),
    );
  }

  Widget _message(String text, {String? button, VoidCallback? onPressed}) {
    return Column(
      children: [
        Text(
          text,
          textAlign: TextAlign.center,
          style: const TextStyle(color: Colors.white, fontSize: 20, height: 1.4),
        ),
        if (button != null) ...[
          const SizedBox(height: 24),
          _button(button, onPressed),
        ],
      ],
    );
  }
}

// Asks how much to put in or take out. Closes with the amount, or null.
class _AmountDialog extends StatefulWidget {
  final bool deposit;
  final int available;

  const _AmountDialog({required this.deposit, required this.available});

  @override
  State<_AmountDialog> createState() => _AmountDialogState();
}

class _AmountDialogState extends State<_AmountDialog> {
  final _controller = TextEditingController();

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final action = widget.deposit ? 'Deposit' : 'Withdraw';
    final int? amount = int.tryParse(_controller.text);
    final bool valid = amount != null && amount >= 1 && amount <= widget.available;
    final String? error = _controller.text.isEmpty || valid
        ? null
        : amount == 0
            ? 'Enter at least \$1'
            : widget.deposit
                ? "You don't have that much money"
                : "The table doesn't have that much money";

    return AlertDialog(
      title: Text(widget.deposit ? 'Put money into the table' : 'Take money out of the table'),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('${widget.deposit ? 'Your balance' : 'Table balance'}: '
                '${_BlackjackScreenState._money.format(widget.available)}'),
            const SizedBox(height: 8),
            TextField(
              controller: _controller,
              autofocus: true,
              keyboardType: TextInputType.number,
              inputFormatters: [FilteringTextInputFormatter.digitsOnly],
              decoration: InputDecoration(labelText: 'Amount', prefixText: '\$ ', errorText: error),
              onChanged: (_) => setState(() {}),
            ),
            TextButton(
              onPressed: widget.available > 0
                  ? () => setState(() => _controller.text = '${widget.available}')
                  : null,
              child: Text('$action everything'),
            ),
          ],
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        ElevatedButton(
          onPressed: valid ? () => Navigator.pop(context, amount) : null,
          child: Text(action),
        ),
      ],
    );
  }
}
