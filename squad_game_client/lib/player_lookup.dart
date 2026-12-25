import 'dart:async';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:socket_io_client/socket_io_client.dart' as io;
import 'constants.dart';
import 'socket_service.dart';

// Asks the server about other players. The database doesn't let the app read
// player records, because they hold emails and messages. The server sends only
// what a screen shows (see publicPlayers.js).

const Duration _answerTimeout = Duration(seconds: 15);
const Duration _wakeUpTimeout = Duration(seconds: 75); // the server may be asleep

/// The message can be shown to the player.
class LookupException implements Exception {
  final String message;
  const LookupException(this.message);

  @override
  String toString() => message;
}

class PlayerLookup {
  const PlayerLookup();

  /// Returns a list of {displayName, type}, where type is 'alive' or 'dead'.
  Future<List<Map<String, dynamic>>> search(String query, {bool aliveOnly = false}) async =>
      _list(await _ask('search-players', {'query': query, 'aliveOnly': aliveOnly}), 'players');

  Future<Map<String, dynamic>> profile(String displayName, {required bool isDead}) async {
    final answer = await _ask('view-player', {'displayName': displayName, 'isDead': isDead});
    return Map<String, dynamic>.from(answer['profile'] as Map);
  }

  /// Returns a list of {name, isDead}, richest first.
  Future<List<Map<String, dynamic>>> hallOfFame() async => _list(await _ask('hall-of-fame'), 'players');

  /// Returns a list of {id, target, reward, endTime}.
  Future<List<Map<String, dynamic>>> activeHits() async => _list(await _ask('active-hits'), 'hits');

  /// The player's own {messages, readAnnouncementIds, deletedAnnouncementIds}.
  Future<Map<String, dynamic>> inbox() => _ask('load-inbox');

  /// For requests that need nothing more, like reporting a player.
  Future<Map<String, dynamic>> ask(String event, Object data) => _ask(event, data);

  /// For the screen where a name is chosen. The game is not connected yet
  /// there, so this uses a connection of its own.
  Future<({bool taken, bool newAccount})> checkName(String name) async {
    final idToken = await FirebaseAuth.instance.currentUser?.getIdToken();
    if (idToken == null) throw const LookupException('Please log in again.');

    final socket = io.io(
      GameConstants.serverUrl,
      io.OptionBuilder().setTransports(['websocket']).enableForceNew().disableAutoConnect().build(),
    );
    try {
      final connected = Completer<void>();
      socket.onConnect((_) {
        if (!connected.isCompleted) connected.complete();
      });
      socket.connect();
      await connected.future.timeout(_wakeUpTimeout, onTimeout: () => throw _noAnswer);
      final answer = await _askOn(socket, 'check-name', {'idToken': idToken, 'name': name});
      return (taken: answer['taken'] == true, newAccount: answer['newAccount'] == true);
    } finally {
      socket.dispose();
    }
  }
}

const _noAnswer = LookupException('No answer from the server. Check your connection and try again.');

List<Map<String, dynamic>> _list(Map<String, dynamic> answer, String key) =>
    [for (final item in answer[key] as List) Map<String, dynamic>.from(item as Map)];

Future<Map<String, dynamic>> _ask(String event, [Object data = const <String, dynamic>{}]) {
  final socket = SocketService().socket;
  if (socket == null) return Future.error(_noAnswer);
  return _askOn(socket, event, data);
}

Future<Map<String, dynamic>> _askOn(io.Socket socket, String event, Object data) async {
  final completer = Completer<Map<String, dynamic>>();
  socket.emitWithAck(event, data, ack: (dynamic answer) {
    if (completer.isCompleted) return;
    if (answer is Map && answer['success'] == true) {
      completer.complete(Map<String, dynamic>.from(answer));
    } else {
      final message = answer is Map ? answer['message'] : null;
      completer.completeError(LookupException('${message ?? 'Something went wrong. Please try again.'}'));
    }
  });
  return completer.future.timeout(_answerTimeout, onTimeout: () => throw _noAnswer);
}
