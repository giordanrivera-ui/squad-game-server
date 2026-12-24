import 'package:flutter/material.dart';
import 'socket_service.dart';
import 'dart:async';
import 'operation_result_overlay.dart';
import 'operation_decision_overlay.dart';
import 'package:flutter/services.dart';
import 'special_ops_tab.dart';
import 'game_header.dart';
import 'regular_ops_list.dart';
import 'package:google_fonts/google_fonts.dart';

class OperationsScreen extends StatefulWidget {
  final String currentLocation;
  final int currentBalance;
  final int currentHealth;
  final String currentTime;
  final int lastLowLevelOp;
  final int prisonEndTime;
  final int lastMidLevelOp;
  final int lastHighLevelOp;
  final int skill;
  final bool hasEnhancedStamina;
  final String time;
  final VoidCallback onMenuPressed;
  final bool startOnSpecialOps; // open on the Special Ops tab

  const OperationsScreen({
    super.key,
    required this.currentLocation,
    required this.currentBalance,
    required this.currentHealth,
    required this.currentTime,
    required this.lastLowLevelOp,
    required this.prisonEndTime,
    required this.lastMidLevelOp,
    required this.lastHighLevelOp,
    required this.skill,
    this.hasEnhancedStamina = false,
    required this.time,
    required this.onMenuPressed,
    this.startOnSpecialOps = false,
  });

  @override
  State<OperationsScreen> createState() => _OperationsScreenState();
}

class _OperationsScreenState extends State<OperationsScreen>
    with SingleTickerProviderStateMixin {
  late TabController _tabController;

  int _prisonEndTime = 0;
  Timer? _countdownTimer;
  String? _selectedRegularOperation;

  bool get _isInPrison => _prisonEndTime > SocketService().currentServerTime;

  int get _remainingSeconds {
    if (!_isInPrison) return 0;
    return ((_prisonEndTime - SocketService().currentServerTime) / 1000)
        .ceil();
  }

  @override
  void initState() {
    super.initState();
    _prisonEndTime = widget.prisonEndTime;

    _tabController = TabController(
      length: 2,
      initialIndex: widget.startOnSpecialOps ? 1 : 0,
      vsync: this,
    );

    _countdownTimer = Timer.periodic(const Duration(seconds: 1), (_) {
      if (mounted) setState(() {});
    });

    SocketService().socket?.on('operation-result', _onOperationResult);
  }

  OverlayEntry? _operationResultOverlay;
  OverlayEntry? _operationDecisionOverlay;

  void _showOperationResult(Map<String, dynamic> data) {
    _operationResultOverlay?.remove();

    _operationResultOverlay = OverlayEntry(
      builder: (context) => OperationResultOverlay(
        operation: data['operation'] ?? 'Operation',
        money: data['money'] ?? 0,
        message: data['message'] ?? 'Operation successful!',
        armorNotice: data['armorNotice']?.toString() ?? '',
        actualDamage: data['actualDamage'] ?? 0,
        totalDefense: data['totalDefense'] ?? 0,
        stolenWeapon: data['stolenWeapon'],
        stolenVehicle: data['stolenVehicle'],
        epinephrine: data['epinephrine'],
        thanksToMarksmanship: data['thanksToMarksmanship'],
        bpc157: data['bpc157'],
        bulletsStolen: data['bulletsStolen'] ?? 0,
        failed: data['failed'] == true,
        onDismiss: () {
          _operationResultOverlay?.remove();
          _operationResultOverlay = null;
        },
      ),
    );

    Overlay.of(context).insert(_operationResultOverlay!);
    HapticFeedback.mediumImpact();
  }

  void _onOperationResult(dynamic data) {
    if (data == null || !mounted) return;

    final bool success = data['isCaught'] != true;
    final map = Map<String, dynamic>.from(data as Map);

    // A new result replaces any decision still on screen
    _operationDecisionOverlay?.remove();
    _operationDecisionOverlay = null;

    if (success) {
      final bool requiresDecision = map['requiresDecision'] == true;

      if (requiresDecision) {
        // Real choices: the server sends the real result after the player picks
        final String? decisionId = map['decisionId'] as String?;

        _operationDecisionOverlay = OverlayEntry(
          builder: (context) => OperationDecisionOverlay(
            prompt: map['decisionPrompt'] as String?,
            options: decisionId == null
                ? null
                : (map['decisionOptions'] as List?)
                    ?.map((o) => Map<String, dynamic>.from(o as Map))
                    .toList(),
            decisionMs: (map['decisionMs'] as num?)?.toInt() ?? 0,
            vehicleImage: map['decisionImage'] as String?,
            onChoose: (choice) {
              if (decisionId != null) {
                SocketService().sendOperationDecision(decisionId, choice);
              }
            },
            onDismiss: () {
              _operationDecisionOverlay?.remove();
              _operationDecisionOverlay = null;
              // Either shape chosen — show the normal reward as usual
              if (decisionId == null) _showOperationResult(map);
            },
          ),
        );
        Overlay.of(context).insert(_operationDecisionOverlay!);
        HapticFeedback.mediumImpact();
      } else {
        _showOperationResult(map);
      }
    } else {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(data['message'] ?? 'Operation failed.'),
          backgroundColor: Colors.red[700],
          duration: const Duration(seconds: 4),
        ),
      );
    }

    setState(() {
      _selectedRegularOperation = null;
    });
  }

  @override
  void didUpdateWidget(covariant OperationsScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.prisonEndTime != oldWidget.prisonEndTime) {
      setState(() => _prisonEndTime = widget.prisonEndTime);
    }
  }

  @override
  void dispose() {
    _countdownTimer?.cancel();
    _tabController.dispose();
    SocketService().socket?.off('operation-result', _onOperationResult);
    _operationResultOverlay?.remove();
    _operationDecisionOverlay?.remove();
    super.dispose();
  }

  void _executeOperation() {
    if (_selectedRegularOperation == null) return;
    SocketService().executeOperation(_selectedRegularOperation!);
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: _isInPrison ? Colors.grey[900] : null,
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

            // ==================== MAIN CONTENT ====================
            Expanded(
              child: SafeArea(
                top: false,
                child: _isInPrison
                    ? _buildPrisonView()
                    : _buildOperationsContent(),
              ),
            ),
          ],
        ),
      ),
    );
  }

  // ==================== PRISON VIEW ====================
  Widget _buildPrisonView() {
    return Center(
      child: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          const Icon(Icons.gavel, size: 100, color: Colors.redAccent),
          const SizedBox(height: 30),
          const Text(
            'YOU ARE IN PRISON',
            style: TextStyle(fontSize: 28, fontWeight: FontWeight.bold, color: Colors.white),
          ),
          const SizedBox(height: 20),
          Text(
            'Time left: $_remainingSeconds seconds',
            style: const TextStyle(fontSize: 20, color: Colors.orangeAccent),
          ),
          const SizedBox(height: 40),
          const Text(
            'You cannot perform operations\nor travel while in prison.',
            textAlign: TextAlign.center,
            style: TextStyle(fontSize: 16, color: Colors.grey),
          ),
        ],
      ),
    );
  }

  // ==================== MAIN OPERATIONS CONTENT ====================
  Widget _buildOperationsContent() {
    return Column(
      children: [
        Container(
          width: double.infinity,
          padding: const EdgeInsets.fromLTRB(14, 20, 14, 10),
          child: Center(
            child: RichText(
              textAlign: TextAlign.center,
              text: TextSpan(
                children: [
                  TextSpan(text: 'Operations\n', style: GoogleFonts.bebasNeue(fontSize: 38, fontWeight: FontWeight.bold, color: const Color.fromARGB(211, 255, 255, 255), letterSpacing: 1.8)),
                  TextSpan(text: widget.currentLocation.toUpperCase(), style: GoogleFonts.robotoCondensed(fontSize: 24, color: const Color.fromARGB(255, 165, 165, 165), fontWeight: FontWeight.w200, height: 0.95, letterSpacing: 2)),
                ]
              )
            )
          )
        ),

        Expanded(
          child: Container(
            color: Colors.black.withOpacity(0.25),
            child: Column(
            children: [
              TabBar(
                controller: _tabController,
                labelColor: Colors.orange,
                unselectedLabelColor: Colors.grey,
                indicatorColor: Colors.orange,
                tabs: const [
                  Tab(text: 'Regular Ops'),
                  Tab(text: 'Special Ops'),
                ],
              ),

              Expanded(
                child: TabBarView(
                  controller: _tabController,
                  children: [
                    // Regular Ops Tab
                    RegularOpsList(
                      lastLowLevelOp: widget.lastLowLevelOp,
                      lastMidLevelOp: widget.lastMidLevelOp,
                      lastHighLevelOp: widget.lastHighLevelOp,
                      skill: widget.skill,
                      hasEnhancedStamina: widget.hasEnhancedStamina,
                      selected: _selectedRegularOperation,
                      onSelected: (operation) =>
                          setState(() => _selectedRegularOperation = operation),
                      onExecute: _executeOperation,
                    ),

                    // Special Ops Tab
                    Center(
                      child: SpecialOpsTab(),
                    ),
                  ],
                ),
              ),
            ],
          ),
          )
        ),
      ],
    );
  }
}
