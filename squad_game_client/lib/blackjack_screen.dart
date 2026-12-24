import 'dart:async';
import 'dart:math' as math;
import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:flutter/services.dart';
import 'package:intl/intl.dart';
import 'game_header.dart';
import 'socket_service.dart';

// Blackjack screen (side menu → Blackjack).
// Shows who owns the blackjack table where the player is, or lets the player
// claim it when it has no owner. The owner can put money into the table, take
// it out, or release the table. Other players can bet and play against it. The server checks every
// action (blackjack.js) and deals the cards (blackjackGame.js).
class BlackjackScreen extends StatefulWidget {
  final String time;
  final VoidCallback onMenuPressed;

  const BlackjackScreen({super.key, required this.time, required this.onMenuPressed});

  @override
  State<BlackjackScreen> createState() => _BlackjackScreenState();
}

class _BlackjackScreenState extends State<BlackjackScreen> {
  static final _money = NumberFormat.currency(symbol: '\$', decimalDigits: 0);

  // location, ownerName (null = no owner, never the real name), isMine, balance (the most others can
  // bet) and, for the owner only, inPlay. Null while loading.
  Map<String, dynamic>? _table;

  // The game being played, or the one that just ended (it then has an outcome).
  // Null = no game on screen.
  Map<String, dynamic>? _game;
  bool _failed = false;
  bool _busy = false;

  // ---------- Dealing ----------
  // The server sends the whole result at once. The cards are then shown one by one.
  static const _dealGap = Duration(milliseconds: 700); // from one card to the next
  static const double _cardScreenShare = 0.15; // a card's height as a share of the screen height
  static const double _cardShape = 1.41; // height / width
  static const double _minCardWidth = 58;
  static const double _maxCardWidth = 120;
  static const _cardTime = Duration(milliseconds: 550); // one card's movement, shorter than _dealGap
  bool _dealing = false;
  int _shownPlayer = 0;
  int _shownDealer = 0;
  bool _shownHidden = false; // the dealer's face-down card
  String? _movingCard; // "player0", "dealer1", "hidden"...: not counted in the total yet
  bool _justSkipped = false; // a double tap on Skip must not press the next button
  Timer? _dealTimer;

  // What the bar at the top shows. The balance waits for the cards, or it would
  // give the result away.
  late final ValueNotifier<Map<String, dynamic>> _headerStats;

  @override
  void initState() {
    super.initState();
    _headerStats = ValueNotifier(SocketService().statsNotifier.value);
    SocketService().statsNotifier.addListener(_updateHeader);
    final socket = SocketService().socket;
    socket?.on('blackjack-table', _onTable);
    socket?.on('blackjack-game', _onGame);
    socket?.on('blackjack-table-changed', _onTableChanged);
    socket?.on('blackjack-error', _onError);
    socket?.on('init', _onInit);
    _request();
  }

  @override
  void dispose() {
    final socket = SocketService().socket;
    socket?.off('blackjack-table', _onTable);
    socket?.off('blackjack-game', _onGame);
    socket?.off('blackjack-table-changed', _onTableChanged);
    socket?.off('blackjack-error', _onError);
    socket?.off('init', _onInit);
    SocketService().statsNotifier.removeListener(_updateHeader);
    _dealTimer?.cancel();
    _headerStats.dispose();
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
      if (_failed) return;
      final game = data['game'];
      if (game is Map) {
        // Back in a game that was already going. If it's on screen, _onGame handles it.
        if (game['id'] != _game?['id']) {
          _stopDealing();
          _game = Map<String, dynamic>.from(game);
          _showAllCards();
        }
      } else if (_game?['outcome'] == null) {
        _stopDealing();
        _game = null; // it ended while this player was disconnected
      }
    });
    _updateHeader();
  }

  void _onGame(dynamic data) {
    if (!mounted || data is! Map) return;
    _dealTimer?.cancel();
    setState(() {
      if (data['id'] != _game?['id']) {
        _shownPlayer = 0;
        _shownDealer = 0;
        _shownHidden = false;
      }
      _game = Map<String, dynamic>.from(data);
      _busy = false;
      _justSkipped = false;
      _dealing = true;
    });
    // The bet is taken straight away, but a payout is only shown after the cards
    final stats = SocketService().statsNotifier.value;
    _headerStats.value = {
      ...stats,
      'balance': (stats['balance'] as num? ?? 0).toInt() - (data['payout'] as num? ?? 0).toInt(),
    };
    if (MediaQuery.of(context).disableAnimations) {
      _finishDealing();
    } else {
      _dealNext();
    }
  }

  void _updateHeader() {
    final stats = SocketService().statsNotifier.value;
    final bool wait = _busy || _dealing || (_game != null && _game!['outcome'] == null);
    _headerStats.value = wait ? {...stats, 'balance': _headerStats.value['balance'] ?? stats['balance']} : stats;
  }

  // Shows the next card, or the result when there are none left.
  void _dealNext() {
    final int player = (_game!['player'] as List).length;
    final int dealer = (_game!['dealer'] as List).length;
    final bool finished = _game!['outcome'] != null;
    setState(() {
      if (_shownPlayer == 0) {
        _movingCard = 'player${_shownPlayer++}';
      } else if (_shownDealer == 0) {
        _movingCard = 'dealer${_shownDealer++}';
      } else if (_shownPlayer < 2) {
        _movingCard = 'player${_shownPlayer++}';
      } else if (!_shownHidden) {
        _movingCard = 'hidden';
        _shownHidden = true;
      } else if (_shownPlayer < player) {
        _movingCard = 'player${_shownPlayer++}';
      } else if (finished && _shownDealer < dealer) {
        _movingCard = 'dealer${_shownDealer++}';
      } else {
        _dealing = false;
        _movingCard = null;
      }
    });
    if (_dealing) {
      _dealTimer = Timer(_dealGap, _dealNext);
    } else {
      _updateHeader();
    }
  }

  void _showAllCards() {
    _shownPlayer = (_game!['player'] as List).length;
    _shownDealer = (_game!['dealer'] as List).length;
    _shownHidden = true;
  }

  void _stopDealing() {
    _dealTimer?.cancel();
    _dealing = false;
    _movingCard = null;
    _justSkipped = false;
  }

  void _finishDealing() {
    setState(() {
      _stopDealing();
      _showAllCards();
    });
    _updateHeader();
  }

  void _skipDealing() {
    _finishDealing();
    setState(() => _justSkipped = true);
    _dealTimer = Timer(const Duration(milliseconds: 400), () => setState(() => _justSkipped = false));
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
      builder: (_) => _AmountDialog(
        title: deposit ? 'Put money into the table' : 'Take money out of the table',
        info: '${deposit ? 'Your balance' : 'Table balance'}: ${_money.format(available.floor())}',
        action: deposit ? 'Deposit' : 'Withdraw',
        allLabel: deposit ? 'Deposit everything' : 'Withdraw everything',
        max: available.floor(),
        tooMuch: deposit ? "You don't have that much money" : "The table doesn't have that much money",
      ),
    );
    if (amount == null || !mounted) return;
    setState(() => _busy = true);
    SocketService().socket?.emit('blackjack-money', {
      'location': location,
      'action': deposit ? 'deposit' : 'withdraw',
      'amount': amount,
    });
  }

  // The owner's limit per game
  Future<void> _setMaxBet() async {
    final location = _table?['location'];
    final int? current = (_table?['maxBet'] as num?)?.toInt();
    final amount = await showDialog<int>(
      context: context,
      builder: (_) => _AmountDialog(
        title: 'Set the max bet',
        info: 'The most a player can bet in one game.\nNow: ${current == null ? 'No limit' : _money.format(current)}',
        action: 'Save',
        allLabel: current == null ? null : 'Remove the limit',
        allResult: 0,
        max: 999999999999,
        tooMuch: 'That is too much',
        hint: (amount) => 'You can lose up to ${_money.format(amount)} per game.',
      ),
    );
    if (amount == null || !mounted) return;
    setState(() => _busy = true);
    SocketService().socket?.emit('blackjack-max-bet', {'location': location, 'maxBet': amount == 0 ? null : amount});
  }

  // Gives up the table. The server pays the money in it back to the owner.
  Future<void> _release() async {
    final location = _table?['location'];
    final int balance = (_table?['balance'] as num? ?? 0).floor();
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Release this table?'),
        content: Text(
          'You will no longer own the blackjack table in $location, and anyone there can claim it.'
          '${balance > 0 ? '\n\nThe ${_money.format(balance)} in it goes back to your balance.' : ''}',
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cancel')),
          ElevatedButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Release')),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    setState(() => _busy = true);
    SocketService().socket?.emit('blackjack-release', {'location': location});
  }

  Future<void> _bet() async {
    final location = _table?['location'];
    final int balance = (SocketService().statsNotifier.value['balance'] as num? ?? 0).floor();
    final int tableBalance = (_table?['balance'] as num? ?? 0).floor();
    final int? maxBet = (_table?['maxBet'] as num?)?.toInt();
    final bool limited = maxBet != null && maxBet < tableBalance;
    final int tableMax = limited ? maxBet : tableBalance;
    final amount = await showDialog<int>(
      context: context,
      builder: (_) => _AmountDialog(
        title: 'How much do you want to bet?',
        info: 'Your balance: ${_money.format(balance)}\nHighest bet at this table: ${_money.format(tableMax)}',
        action: 'Confirm bet',
        allLabel: 'Bet the most I can',
        max: balance < tableMax ? balance : tableMax,
        tooMuch: balance < tableMax ? "You don't have that much money"
            : limited
                ? "That's above this table's max bet"
                : "The table can't pay that much",
        hint: (amount) => 'If you win, you receive ${_money.format(amount * 2)}.',
      ),
    );
    if (amount == null || !mounted) return;
    setState(() => _busy = true);
    SocketService().socket?.emit('blackjack-bet', {'location': location, 'amount': amount});
  }

  void _move(String action) {
    setState(() => _busy = true);
    SocketService().socket?.emit('blackjack-move', {
      'gameId': _game?['id'],
      'action': action,
      'cards': (_game?['player'] as List?)?.length,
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
              statsNotifier: _headerStats,
              time: widget.time,
              onMenuPressed: widget.onMenuPressed,
            ),
            _buildTitle(),
            Expanded(
              child: Center(
                child: SingleChildScrollView(
                  padding: const EdgeInsets.all(24),
                  child: _game != null ? _buildGame(_game!) : _buildTable(),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  // Same style as the title on the operations screen
  Widget _buildTitle() {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.fromLTRB(14, 20, 14, 10),
      child: ValueListenableBuilder<Map<String, dynamic>>(
        valueListenable: _headerStats,
        builder: (context, stats, _) => RichText(
          textAlign: TextAlign.center,
          text: TextSpan(
            children: [
              TextSpan(text: 'Blackjack\n', style: GoogleFonts.bebasNeue(fontSize: 38, fontWeight: FontWeight.bold, color: const Color.fromARGB(211, 255, 255, 255), letterSpacing: 1.8)),
              TextSpan(text: (stats['location'] ?? 'Unknown').toString().toUpperCase(), style: GoogleFonts.robotoCondensed(fontSize: 24, color: const Color.fromARGB(255, 165, 165, 165), fontWeight: FontWeight.w200, height: 0.95, letterSpacing: 2)),
            ],
          ),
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
      const owned = 'This table is owned by another player.';
      if ((table['balance'] as num? ?? 0) < 1) {
        return _message('$owned\n\nThe owner has no money in it right now, so you can\'t play here yet.');
      }
      return _message(
        '$owned\n\nWould you like to play? Win and you receive double your bet. '
        'Bankrupt the table and it becomes yours!',
        button: _busy ? 'Dealing...' : 'Play blackjack',
        onPressed: _busy ? null : _bet,
      );
    }
    return _message(
      'The blackjack table in $location has no owner. You may claim it and become its owner!',
      button: _busy ? 'Claiming...' : 'Claim table',
      onPressed: _busy ? null : _claim,
    );
  }

  Widget _buildMyTable(String location, int balance) {
    final int inPlay = (_table?['inPlay'] as num? ?? 0).floor();
    final num? maxBet = _table?['maxBet'] as num?;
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
        if (inPlay > 0)
          Text(
            '${_money.format(inPlay)} more is set aside for games being played. '
            'You can release the table when they end.',
            textAlign: TextAlign.center,
            style: const TextStyle(color: Colors.white70, fontSize: 14),
          ),
        if (balance == 0 && inPlay == 0) ...[
          const SizedBox(height: 8),
          const Text(
            'You must put money into this table.',
            textAlign: TextAlign.center,
            style: TextStyle(color: Colors.orangeAccent, fontSize: 16),
          ),
        ],
        const SizedBox(height: 16),
        Text(
          'Max bet: ${maxBet == null ? 'No limit' : _money.format(maxBet)}',
          textAlign: TextAlign.center,
          style: const TextStyle(color: Colors.white, fontSize: 18, fontWeight: FontWeight.bold),
        ),
        const SizedBox(height: 24),
        Wrap(
          spacing: 12,
          runSpacing: 12,
          alignment: WrapAlignment.center,
          children: [
            _button('Deposit', _busy ? null : () => _moveMoney(deposit: true), width: 150),
            _button('Withdraw', _busy || balance == 0 ? null : () => _moveMoney(deposit: false), width: 150),
            _button('Set max bet', _busy ? null : _setMaxBet, width: 150),
            _button('Release table', _busy || inPlay > 0 ? null : _release, width: 150),
          ],
        ),
      ],
    );
  }

  // ==================== GAME ====================
  Widget _buildGame(Map<String, dynamic> game) {
    final int bet = (game['bet'] as num).toInt();
    final bool finished = game['outcome'] != null && !_dealing;
    final bool locked = _busy || _dealing || _justSkipped;
    final bool canPlayAgain = _table != null &&
        _table!['isMine'] != true &&
        _table!['ownerName'] != null &&
        (_table!['balance'] as num? ?? 0) >= 1;

    return Column(
      children: [
        Text('Your bet: ${_money.format(bet)}', style: const TextStyle(color: Colors.white70, fontSize: 16)),
        const SizedBox(height: 16),
        _hand('Dealer', 'dealer', (game['dealer'] as List).take(_shownDealer).toList(),
            hiddenCard: _shownHidden && _shownDealer < 2),
        const SizedBox(height: 24),
        _hand('You', 'player', (game['player'] as List).take(_shownPlayer).toList()),
        const SizedBox(height: 24),
        if (finished) ...[
          ..._result(game),
          const SizedBox(height: 20),
          Wrap(
            spacing: 12,
            runSpacing: 12,
            alignment: WrapAlignment.center,
            children: [
              if (canPlayAgain) _button('Play again', locked ? null : _bet, width: 150),
              _button('Leave game', locked ? null : () => setState(() => _game = null), width: 150),
            ],
          ),
        ] else ...[
          Wrap(
            spacing: 12,
            runSpacing: 12,
            alignment: WrapAlignment.center,
            children: [
              _button('Hit', locked ? null : () => _move('hit'), width: 150),
              _button('Stand', locked ? null : () => _move('stand'), width: 150),
            ],
          ),
          const SizedBox(height: 14),
          ConstrainedBox(
            constraints: const BoxConstraints(minHeight: 48),
            child: _dealing
                ? OutlinedButton.icon(
                    onPressed: _skipDealing,
                    icon: const Icon(Icons.fast_forward),
                    label: const Text('Skip'),
                    style: OutlinedButton.styleFrom(
                      foregroundColor: Colors.white,
                      side: const BorderSide(color: Colors.white54),
                      minimumSize: const Size(150, 48),
                    ),
                  )
                : const Text(
                    'Hit takes another card. Stand keeps your hand.\nYou stand automatically after 2 minutes.',
                    textAlign: TextAlign.center,
                    style: TextStyle(color: Colors.white60, fontSize: 13, height: 1.4),
                  ),
          ),
        ],
      ],
    );
  }

  List<Widget> _result(Map<String, dynamic> game) {
    final String payout = _money.format(game['payout'] ?? 0);
    final (String title, Color color) = switch (game['outcome']) {
      'win' => ('You win $payout!', Colors.greenAccent),
      'push' => ('It\'s a tie. You get your $payout back.', Colors.white),
      _ => ('You lose your bet.', Colors.redAccent),
    };
    final String? reason = switch (game['reason']) {
      'blackjack' => 'You have blackjack!',
      'dealer-blackjack' => 'The dealer has blackjack.',
      'bust' => 'You went over 21.',
      'dealer-bust' => 'The dealer went over 21.',
      _ => null,
    };
    return [
      if (reason != null) Text(reason, style: const TextStyle(color: Colors.white, fontSize: 16)),
      Text(
        title,
        textAlign: TextAlign.center,
        style: TextStyle(color: color, fontSize: 24, fontWeight: FontWeight.bold),
      ),
      if (game['becameOwner'] == true) ...[
        const SizedBox(height: 8),
        Text(
          'You bankrupted the table! You now own the blackjack table in ${game['location']}.',
          textAlign: TextAlign.center,
          style: const TextStyle(color: Colors.orangeAccent, fontSize: 18, fontWeight: FontWeight.bold),
        ),
      ],
    ];
  }

  // Same counting as the server (blackjackGame.js)
  static int _handTotal(Iterable cards) {
    int total = 0;
    int aces = 0;
    for (final card in cards) {
      final rank = card.toString().substring(0, card.toString().length - 1);
      if (rank == 'A') aces++;
      total += rank == 'A' ? 11 : (int.tryParse(rank) ?? 10); // J, Q, K
    }
    while (total > 21 && aces > 0) {
      total -= 10;
      aces--;
    }
    return total;
  }

  // id: 'dealer' or 'player'. cards: only those already dealt on screen.
  Widget _hand(String name, String id, List cards, {bool hiddenCard = false}) {
    final settled = [
      for (int i = 0; i < cards.length; i++)
        if (_movingCard != '$id$i') cards[i],
    ];
    return Column(
      children: [
        Text(settled.isEmpty ? name : '$name: ${_handTotal(settled)}', style: const TextStyle(color: Colors.white, fontSize: 18, fontWeight: FontWeight.bold)),
        const SizedBox(height: 8),
        LayoutBuilder(builder: (context, box) {
          // Cards grow with the screen. With many cards they shrink to stay on
          // one row, but never below the smallest size; then a second row starts.
          final double fullWidth = (MediaQuery.sizeOf(context).height * _cardScreenShare / _cardShape)
              .clamp(_minCardWidth, _maxCardWidth);
          final int count = math.max(1, cards.length + (hiddenCard ? 1 : 0));
          final double fitWidth = ((box.maxWidth - 8 * (count - 1)) / count).floorToDouble();
          final double width = fitWidth.clamp(_minCardWidth, fullWidth);
          return ConstrainedBox(
            constraints: BoxConstraints(minHeight: fullWidth * _cardShape), // keeps its place before the first card
            child: Wrap(
              spacing: 8,
              runSpacing: 8,
              alignment: WrapAlignment.center,
              children: [
                for (int i = 0; i < cards.length; i++) _dealtCard('$id$i', cards[i].toString(), width),
                if (hiddenCard) _dealtCard('hidden', null, width),
              ],
            ),
          );
        }),
      ],
    );
  }

  // A card on the table. If it is being dealt now, it slides in face down and turns
  // over. The dealer's second card is already there and only turns over.
  Widget _dealtCard(String id, String? card, double width) {
    if (_movingCard != id) return _card(card, width);
    final bool slides = id != 'dealer1';
    return TweenAnimationBuilder<double>(
      key: ValueKey('${_game?['id']}$id'),
      tween: Tween(begin: 0, end: 1),
      duration: _cardTime,
      onEnd: () {
        if (mounted && _movingCard == id) setState(() => _movingCard = null);
      },
      builder: (context, t, _) {
        final double slide = slides ? Curves.easeOutCubic.transform((t / 0.6).clamp(0.0, 1.0)) : 1;
        final double turn = slides ? ((t - 0.6) / 0.4).clamp(0.0, 1.0) : t;
        final bool faceUp = card != null && turn >= 0.5;
        // Turns to its edge, then back flat showing the other side
        final double angle = card == null ? 0 : (turn < 0.5 ? turn : 1 - turn) * math.pi;
        return Opacity(
          opacity: (slide * 3).clamp(0.0, 1.0),
          child: Transform.translate(
            offset: Offset(140 * (1 - slide), -220 * (1 - slide)),
            child: Transform.rotate(
              angle: 0.8 * (1 - slide),
              child: Transform(
                alignment: Alignment.center,
                transform: Matrix4.identity()
                  ..setEntry(3, 2, 0.002)
                  ..rotateY(angle),
                child: _card(faceUp ? card : null, width),
              ),
            ),
          ),
        );
      },
    );
  }

  // card: rank and suit, like "10♥". Null = face down.
  Widget _card(String? card, double width) {
    final bool red = card != null && (card.endsWith('♥') || card.endsWith('♦'));
    return Container(
      width: width,
      height: width * _cardShape,
      alignment: Alignment.center,
      decoration: BoxDecoration(
        color: card == null ? Colors.red[900] : Colors.white,
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: card == null ? Colors.white70 : Colors.black26, width: card == null ? 3 : 1),
        boxShadow: const [BoxShadow(color: Colors.black54, blurRadius: 6, offset: Offset(0, 3))],
      ),
      child: card == null
          ? null
          : Text(
              // \uFE0E keeps phones from drawing the suit as an emoji
              '${card.substring(0, card.length - 1)}\n${card.substring(card.length - 1)}\uFE0E',
              textAlign: TextAlign.center,
              textScaler: TextScaler.noScaling,
              style: TextStyle(
                color: red ? Colors.red[700] : Colors.black,
                fontSize: width * 0.42,
                height: 1.15,
                fontWeight: FontWeight.bold,
              ),
            ),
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

// Asks for an amount of money. Closes with the amount, or null.
class _AmountDialog extends StatefulWidget {
  final String title;
  final String info;
  final String action;
  final String? allLabel; // the shortcut button under the amount; null = none
  final int? allResult; // if set, the shortcut closes with this instead of filling in max
  final int max;
  final String tooMuch; // shown when the amount is above max
  final String Function(int amount)? hint; // shown under a valid amount

  const _AmountDialog({
    required this.title,
    required this.info,
    required this.action,
    required this.allLabel,
    this.allResult,
    required this.max,
    required this.tooMuch,
    this.hint,
  });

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
    final int? amount = int.tryParse(_controller.text);
    final bool valid = amount != null && amount >= 1 && amount <= widget.max;
    final String? error = _controller.text.isEmpty || valid
        ? null
        : amount == 0
            ? 'Enter at least \$1'
            : widget.tooMuch;

    return AlertDialog(
      title: Text(widget.title),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(widget.info),
            const SizedBox(height: 8),
            TextField(
              controller: _controller,
              autofocus: true,
              keyboardType: TextInputType.number,
              inputFormatters: [FilteringTextInputFormatter.digitsOnly],
              decoration: InputDecoration(
                labelText: 'Amount',
                prefixText: '\$ ',
                errorText: error,
                helperText: valid ? widget.hint?.call(amount) : null,
              ),
              onChanged: (_) => setState(() {}),
            ),
            if (widget.allLabel != null)
              TextButton(
                onPressed: widget.allResult != null
                    ? () => Navigator.pop(context, widget.allResult)
                    : widget.max > 0
                        ? () => setState(() => _controller.text = '${widget.max}')
                        : null,
                child: Text(widget.allLabel!),
              ),
          ],
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        ElevatedButton(
          onPressed: valid ? () => Navigator.pop(context, amount) : null,
          child: Text(widget.action),
        ),
      ],
    );
  }
}
