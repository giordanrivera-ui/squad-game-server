import 'dart:async';
import 'dart:math' as math;
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'ad_service.dart';
import 'armor_health.dart';
import 'socket_service.dart';

/// The repair part of an armor's details: a Repair button with its cost and
/// chance or, after an attempt, the time left and an ad that removes the wait.
class ArmorRepairSection extends StatefulWidget {
  final Map<String, dynamic> item;

  /// Called with the server's message once the armor is repaired.
  final void Function(String message) onRepaired;

  const ArmorRepairSection({super.key, required this.item, required this.onRepaired});

  /// Whether this player can work on [item] at all.
  static bool isAvailable(Map<String, dynamic> item, int skill) =>
      isArmorItem(item) &&
      armorHealthOf(item) < maxArmorHealth &&
      skill >= armorRepairSkill &&
      SocketService().armorRepair.isNotEmpty;

  @override
  State<ArmorRepairSection> createState() => ArmorRepairSectionState();
}

class ArmorRepairSectionState extends State<ArmorRepairSection> {
  final _service = SocketService();
  Timer? _tick;
  Timer? _waitTimeout;

  bool _repairing = false; // waiting for the server's answer
  bool _watchingAd = false;
  bool _verifyingAd = false;
  String? _message;
  bool _messageIsGood = false;

  bool get _adsSupported =>
      !kIsWeb && (defaultTargetPlatform == TargetPlatform.android || defaultTargetPlatform == TargetPlatform.iOS);

  int _rule(String name) => (_service.armorRepair[name] as num?)?.toInt() ?? 0;

  int _stat(String name) => (_service.statsNotifier.value[name] as num?)?.toInt() ?? 0;

  int get _chance => math.min(100, _rule('baseChance') + (_stat('skill') - _rule('skill')) * _rule('chancePerSkill'));

  int get _secondsLeft =>
      math.max(0, ((_stat('armorRepairCooldownUntil') - _service.currentServerTime) / 1000).ceil());

  @override
  void initState() {
    super.initState();
    _service.socket?.on('repair-armor-result', handleRepairResult);
    _service.socket?.on('armor-repair-ad-authorized', _onAdAuthorized);
    _service.socket?.on('armor-repair-ad-result', handleAdResult);
    _tick = Timer.periodic(const Duration(seconds: 1), (_) => setState(() {}));
  }

  @override
  void dispose() {
    _service.socket?.off('repair-armor-result', handleRepairResult);
    _service.socket?.off('armor-repair-ad-authorized', _onAdAuthorized);
    _service.socket?.off('armor-repair-ad-result', handleAdResult);
    _tick?.cancel();
    _waitTimeout?.cancel();
    super.dispose();
  }

  void _show(String? message, {bool good = false}) {
    _message = message;
    _messageIsGood = good;
  }

  // ==================== REPAIR ====================

  void _repair() {
    if (_repairing) return;
    setState(() {
      _repairing = true;
      _show(null);
    });
    // No answer (e.g. connection lost): give the button back.
    _waitTimeout?.cancel();
    _waitTimeout = Timer(const Duration(seconds: 15), () {
      if (mounted) setState(() => _repairing = false);
    });
    _service.repairArmor(widget.item);
  }

  @visibleForTesting
  void handleRepairResult(dynamic data) {
    if (data is! Map || !mounted) return;
    _waitTimeout?.cancel();
    final message = data['message']?.toString() ?? '';
    if (data['success'] == true) {
      widget.onRepaired(message);
      return;
    }
    setState(() {
      _repairing = false;
      _show(message);
    });
  }

  // ==================== AD ====================
  // 1) ask the server for an ad session, 2) show the ad tagged with that session,
  // 3) Google confirms the ad to the server, which sends the result back here.

  void _watchAd() {
    if (_watchingAd || _verifyingAd) return;
    setState(() {
      _watchingAd = true;
      _show(null);
    });
    _service.socket?.emit('armor-repair-ad-start');
  }

  void _stopAd(String? message) {
    if (!mounted) return;
    _waitTimeout?.cancel();
    setState(() {
      _watchingAd = false;
      _verifyingAd = false;
      _show(message);
    });
  }

  void _onAdAuthorized(dynamic data) {
    if (!mounted) return;
    final sessionId = data is Map ? data['customData']?.toString() ?? '' : '';
    // Testing only: the server says it will accept the app's own report.
    final allowUnverified = data is Map && data['allowUnverified'] == true;
    if (sessionId.isEmpty) return _stopAd(null);

    bool earned = false;
    AdService.showRewardedAd(
      context: context,
      ssvCustomData: sessionId,
      onAdWatched: () => earned = true,
      onAdClosed: () {
        if (!earned) return _stopAd('The ad must be watched to the end.');
        if (allowUnverified) {
          _service.socket?.emit('armor-repair-ad-unverified-complete', {'customData': sessionId});
        }
        if (!mounted) return;
        setState(() => _verifyingAd = true);
        _waitTimeout?.cancel();
        _waitTimeout = Timer(
          const Duration(seconds: 60),
          () => _stopAd('Verifying the ad is taking longer than usual. The wait ends once it is confirmed.'),
        );
      },
      onAdFailed: () => _stopAd('Ad could not be shown. Please try again.'),
    );
  }

  @visibleForTesting
  void handleAdResult(dynamic data) {
    if (data is! Map || !mounted) return;
    _stopAd(null);
    setState(() => _show(data['message']?.toString(), good: data['success'] == true));
  }

  // ==================== BUILD ====================

  @override
  Widget build(BuildContext context) {
    return ValueListenableBuilder<Map<String, dynamic>>(
      valueListenable: _service.statsNotifier,
      builder: (context, _, _) {
        final secondsLeft = _secondsLeft;
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (_message != null && _message!.isNotEmpty) ...[
              Text(
                _message!,
                textAlign: TextAlign.center,
                style: TextStyle(
                  fontSize: 15,
                  fontWeight: FontWeight.w600,
                  color: _messageIsGood ? Colors.green[700] : Colors.red[700],
                ),
              ),
              const SizedBox(height: 8),
            ],
            if (secondsLeft > 0) ..._buildCooldown(secondsLeft) else ..._buildRepair(),
          ],
        );
      },
    );
  }

  List<Widget> _buildRepair() {
    final cost = _rule('cost');
    final canPay = _stat('balance') >= cost;
    return [
      _button(
        color: Colors.blue[700]!,
        icon: Icons.build,
        label: 'Repair for \$$cost',
        busy: _repairing,
        onPressed: canPay ? _repair : null,
      ),
      const SizedBox(height: 4),
      Text(
        canPay ? '$_chance% chance to work. You pay either way.' : 'You need \$$cost to repair this.',
        textAlign: TextAlign.center,
        style: TextStyle(fontSize: 13, color: Colors.grey[700]),
      ),
    ];
  }

  List<Widget> _buildCooldown(int secondsLeft) {
    String two(int n) => n.toString().padLeft(2, '0');
    return [
      Row(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          const Icon(Icons.timer_outlined, size: 20),
          const SizedBox(width: 6),
          Flexible(
            child: Text(
              'Repair again in ${two(secondsLeft ~/ 60)}:${two(secondsLeft % 60)}',
              style: const TextStyle(
                fontSize: 16,
                fontWeight: FontWeight.bold,
                fontFeatures: [FontFeature.tabularFigures()],
              ),
            ),
          ),
        ],
      ),
      const SizedBox(height: 8),
      if (!_adsSupported)
        Text(
          'Watching an ad to skip this is available in the mobile app.',
          textAlign: TextAlign.center,
          style: TextStyle(fontSize: 13, color: Colors.grey[700], fontStyle: FontStyle.italic),
        )
      else
        ValueListenableBuilder<bool>(
          valueListenable: AdService.adReadyNotifier,
          builder: (context, isAdReady, _) => _button(
            color: Colors.purple,
            icon: Icons.movie,
            label: _verifyingAd ? 'Verifying your ad...' : isAdReady ? 'Watch Ad: Skip the Wait' : 'Loading Ad...',
            busy: _watchingAd,
            onPressed: isAdReady ? _watchAd : null,
          ),
        ),
    ];
  }

  Widget _button({
    required Color color,
    required IconData icon,
    required String label,
    required bool busy,
    required VoidCallback? onPressed,
  }) {
    return ElevatedButton.icon(
      onPressed: busy ? null : onPressed,
      icon: busy
          ? const SizedBox(height: 18, width: 18, child: CircularProgressIndicator(strokeWidth: 2.5))
          : Icon(icon),
      label: Text(label),
      style: ElevatedButton.styleFrom(
        backgroundColor: color,
        foregroundColor: Colors.white,
        padding: const EdgeInsets.symmetric(vertical: 14),
      ),
    );
  }
}
