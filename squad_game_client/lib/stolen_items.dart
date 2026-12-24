import 'package:flutter/material.dart';

/// Stolen from a recent crime: a witness may still take it back, so the server
/// refuses to equip it, hand it to a crew or sell it until that is settled.
bool isRecentlyStolen(Map item) {
  final until = (item['frozenUntil'] as num?)?.toInt() ?? 0;
  return until > DateTime.now().millisecondsSinceEpoch;
}

/// Tells the player why [item] can't be used yet. Returns false if it can.
/// Check this when tapped: the wait is short and can end while a list is open.
bool blockedAsRecentlyStolen(BuildContext context, Map item) {
  if (!isRecentlyStolen(item)) return false;
  ScaffoldMessenger.of(context).showSnackBar(
    SnackBar(content: Text('You just stole the ${item['name']}. Wait a few seconds before using it.')),
  );
  return true;
}

/// The lock shown next to a recently stolen item in a list.
Widget? recentlyStolenIcon(Map item) => isRecentlyStolen(item)
    ? const Icon(Icons.lock_clock, color: Colors.orange, semanticLabel: 'Recently stolen')
    : null;
