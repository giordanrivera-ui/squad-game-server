import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:firebase_messaging/firebase_messaging.dart'; 
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'socket_service.dart';
import 'package:cloud_firestore/cloud_firestore.dart' show Timestamp;
import 'player_lookup.dart';
import 'chat_safety.dart';
import 'constants.dart';
import 'loading_screen.dart';
import 'wake_up_overlay.dart';
import 'death_screen.dart';
import 'reconnect_cover.dart';
import 'dart:async';
import 'package:firebase_app_check/firebase_app_check.dart';
import 'rescue_celebration_overlay.dart';
import 'rank_up_celebration_overlay.dart';
import 'package:flutter/services.dart';
import 'package:intl/intl.dart';
import 'package:google_mobile_ads/google_mobile_ads.dart';
import 'screens.dart';
import 'crime_alert_overlay.dart';
import 'deliver_justice_overlay.dart';
import 'audio_service.dart';
import 'sighting_overlay.dart';
import 'special_op_result_overlay.dart';
import 'innate_power_overlay.dart';
import 'squad_command_overlay.dart';
import 'ad_service.dart';
import 'firebase_options.dart';

// True on Android/iOS. Ads, App Check, local notifications, push and
// immersive mode only work there, so web and desktop (used for testing) skip them.
bool get isMobilePlatform =>
    !kIsWeb && (defaultTargetPlatform == TargetPlatform.android || defaultTargetPlatform == TargetPlatform.iOS);

// Global plugin instance
final FlutterLocalNotificationsPlugin flutterLocalNotificationsPlugin = FlutterLocalNotificationsPlugin();

// Background helper - runs when app is sleeping and gets a note
@pragma('vm:entry-point')
Future<void> _firebaseMessagingBackgroundHandler(RemoteMessage message) async {
  await Firebase.initializeApp();
  print('Got a background note: ${message.messageId}'); // For testing
}


void main() async {
  WidgetsFlutterBinding.ensureInitialized();

  // Initialize Firebase only if not already done.
  // Mobile reads google-services.json; web and desktop need explicit options.
  if (Firebase.apps.isEmpty) {
    if (isMobilePlatform) {
      await Firebase.initializeApp();
    } else {
      await Firebase.initializeApp(options: DefaultFirebaseOptions.currentPlatform);
    }
  }

  AudioService().playBackgroundMusic();

  if (isMobilePlatform) {
    await _initMobileOnlyServices();
  }

  runApp(MyApp());
}

// Ads, App Check, notifications and immersive mode (Android/iOS only).
Future<void> _initMobileOnlyServices() async {
  await MobileAds.instance.initialize();

  // Pre-load the rewarded ad so travel and hospital can use it immediately
  AdService.loadRewardedAd();

  await MobileAds.instance.updateRequestConfiguration(
    RequestConfiguration(
      testDeviceIds: ['8DE8D97F76EDF7B3E4F54A8BE17AE570'],
      // This helps prevent Firebase auto-integration issues
      tagForChildDirectedTreatment: TagForChildDirectedTreatment.unspecified,
    ),
  );

    // Activate App Check with the updated syntax
  await FirebaseAppCheck.instance.activate(
    providerAndroid: const AndroidDebugProvider(),  // For testing/debug
    // providerWeb: ReCaptchaV3Provider('YOUR_RECAPTCHA_SITE_KEY'),  // If you have web support, add your key here
    // providerApple: AppleDebugProvider(),  // If you have iOS, add this
  );

  // Initialize local notifications plugin
  const AndroidInitializationSettings initializationSettingsAndroid = AndroidInitializationSettings('app_icon'); // Use your drawable icon
  const InitializationSettings initializationSettings = InitializationSettings(android: initializationSettingsAndroid);
  await flutterLocalNotificationsPlugin.initialize(initializationSettings);

  // Set up the bell helper for sleeping app
  FirebaseMessaging.onBackgroundMessage(_firebaseMessagingBackgroundHandler);

  // Hide status bar and navigation bar for immersive mode
  SystemChrome.setEnabledSystemUIMode(SystemUiMode.immersiveSticky);
}

final GlobalKey<NavigatorState> _navigatorKey = GlobalKey<NavigatorState>();

// Logs out and opens the login screen, whatever is on screen. Used by the
// reconnect cover (when the server refused the login) and after a death.
Future<void> _backToLogin() async {
  SocketService().disconnect();
  await FirebaseAuth.instance.signOut();
  _navigatorKey.currentState?.pushAndRemoveUntil(
    MaterialPageRoute(builder: (_) => AuthScreen()),
    (_) => false,
  );
}

class MyApp extends StatelessWidget {
  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'Squad Game',
      debugShowCheckedModeBanner: false,
      navigatorKey: _navigatorKey,
      builder: (_, child) => ReconnectCover(onLoginAgain: _backToLogin, child: child!),
      home: AuthWrapper(),
    );
  }
}

// Clears the character name saved on the Firebase login profile, so the next
// login asks for a new name. On the web, updateDisplayName(null) is silently
// ignored (the null never reaches Firebase), so an empty name is sent there;
// the app treats an empty name the same as no name.
Future<void> clearFirebaseDisplayName() async {
  final user = FirebaseAuth.instance.currentUser;
  if (user == null) return;
  try {
    await user.updateDisplayName(kIsWeb ? '' : null);
    await user.reload();
  } catch (e) {
    print('Error clearing displayName: $e');
  }
}

// ====================== AUTH WRAPPER ======================
class AuthWrapper extends StatelessWidget {
  @override
  Widget build(BuildContext context) {
    return StreamBuilder<User?>(
      stream: FirebaseAuth.instance.authStateChanges(),
      builder: (context, snapshot) {
        if (snapshot.connectionState == ConnectionState.waiting) {
          return const LoadingView(message: 'Starting...');
        }

        final user = snapshot.data;
        if (user == null || !user.emailVerified) {
          return AuthScreen();
        }

        if (user.displayName == null || user.displayName!.isEmpty) {
          return SetDisplayNameScreen();
        }

        return GameScreen();
      },
    );
  }
}

// ====================== SET DISPLAY NAME (with live input filtering) ======================
class SetDisplayNameScreen extends StatefulWidget {
  @override
  _SetDisplayNameScreenState createState() => _SetDisplayNameScreenState();
}

class _SetDisplayNameScreenState extends State<SetDisplayNameScreen> {
  final _nameController = TextEditingController();
  bool isLoading = false;
  String? _error;

  String? _validateName(String name) {
    final trimmed = name.trim();
    if (trimmed.isEmpty) return 'Name cannot be empty';
    if (trimmed.length > 22) return 'Maximum 22 characters allowed';
    if (['.', '/', '\\'].contains(trimmed[0])) {
      return 'Name cannot start with ".", "/", or "\\"';
    }
    return null; // valid
  }

  Future<void> saveDisplayName() async {
    if (isLoading) return;
    final name = _nameController.text.trim();
    final error = _validateName(name);
    if (error != null) {
      setState(() => _error = error);
      return;
    }

    setState(() {
      isLoading = true;
      _error = null;
    });

    try {
      final check = await const PlayerLookup().checkName(name);
      if (check.taken) {
        if (mounted) setState(() => _error = 'That name is already taken. Try another one.');
        return;
      }

      await FirebaseAuth.instance.currentUser!.updateDisplayName(name);
      await FirebaseAuth.instance.currentUser!.reload();

      if (!mounted) return;
      Navigator.pushReplacement(context, MaterialPageRoute(builder: (_) => GameScreen(firstTime: check.newAccount)));
    } catch (e) {
      debugPrint('[NAME] $e');
      if (mounted) setState(() => _error = 'Could not save your name. Check your connection and try again.');
    } finally {
      if (mounted) setState(() => isLoading = false);
    }
  }

  @override
  void dispose() {
    _nameController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AuthLayout(
      subtitle: 'What should other players call you?',
      child: Column(
        children: [
          TextField(
            controller: _nameController,
            enabled: !isLoading,
            style: const TextStyle(color: Colors.white),
            cursorColor: Colors.orange,
            textInputAction: TextInputAction.done,
            onSubmitted: (_) => saveDisplayName(),
            maxLength: 22, // visual counter
            maxLengthEnforcement: MaxLengthEnforcement.enforced,
            inputFormatters: [
              LengthLimitingTextInputFormatter(22), // hard limit 22 chars
              FilteringTextInputFormatter.deny(RegExp(r'^[./\\]')), // block starting . / \
            ],
            decoration: authInputDecoration(
              'Display name',
              Icons.badge_outlined,
              helper: r'Cannot start with . / \',
            ),
          ),
          const SizedBox(height: 12),
          const Text(
            'Choose carefully. When a character dies, their name can never be used again.',
            textAlign: TextAlign.center,
            style: TextStyle(color: Colors.white70, fontSize: 14, height: 1.4),
          ),
          const SizedBox(height: 20),
          if (_error != null) AuthMessage(_error!),
          AuthButton(label: 'Enter the game', loading: isLoading, onPressed: saveDisplayName),
        ],
      ),
    );
  }
}

// ====================== GAME SCREEN ======================
class GameScreen extends StatefulWidget {
  /// A new account entering the game for the first time
  final bool firstTime;

  const GameScreen({super.key, this.firstTime = false});

  @override
  _GameScreenState createState() => _GameScreenState();
}

class _GameScreenState extends State<GameScreen> with WidgetsBindingObserver {
  final SocketService _socketService = SocketService();

  List<Map<String, dynamic>> messages = []; // public chat: {id, from, text}
  List<String> onlinePlayers = [];
  TextEditingController _controller = TextEditingController();

  String time = 'Loading...';
  bool cooldown = false;
  Timer? cooldownTimer;
  Timer? _incomeTimer;
  Timer? _globalIncomeTimer;  // App-wide per-second checker
  Timer? _dashboardTimer;
  bool _incomeClaimWaiting = false;
  DateTime? _lastIncomeClaimAttempt;

  // True once the player's data has arrived. It stays true, so a lost
  // connection later in the game does not bring the loading screen back.
  bool _playerLoaded = false;
  bool _wakingUp = false; // the eye-opening animation is playing
  bool _startingNewLife = false; // keeps the death screen up until the login screen opens

  bool _isTxHistoryMinimized = false;   // Controls minimize state

  int _currentScreen = 0;
  bool _openSpecialOps = false; // operations screen was opened from the dashboard square
  final GlobalKey<ScaffoldState> _scaffoldKey = GlobalKey<ScaffoldState>();

  OverlayEntry? _rescueOverlay;
  OverlayEntry? _rankUpOverlay;
  OverlayEntry? _crimeAlertOverlay;
  OverlayEntry? _deliverJusticeOverlay;
  OverlayEntry? _sightingsOverlay;
  final ValueNotifier<List<Sighting>> _sightings = ValueNotifier([]);
  OverlayEntry? _specialOpResultOverlay;
  OverlayEntry? _innatePowerOverlay;
  OverlayEntry? _squadCommandOverlay;
  String? _innatePowerShownFor; // character who already saw it, so it can't show twice

  @override
  void initState() {
    super.initState();
    _dashboardTimer = Timer.periodic(const Duration(seconds: 1), (_) {if (mounted) setState(() {});});
    WidgetsBinding.instance.addObserver(this);

    _socketService.loginStatus.value = LoginStatus.waiting;
    _socketService.loginStatus.addListener(_onLoginStatus);
    _connectToServer();
    _socketService.needsNewName.addListener(_handleNeedsNewName);
    if (isMobilePlatform) _setupPushNotifications();
    SocketService().startGlobalHealingClaimer();
    _socketService.crimeAlertNotifier.addListener(_showCrimeAlert);
    _socketService.peterSightingNotifier.addListener(_showPeterSighting);
    _socketService.bigWinNotifier.addListener(_showBigWin);
    _sightings.addListener(_updateSightingsOverlay);
    _socketService.rescueNotifier.addListener(_showRescueAnimation);
    _socketService.rankUpNotifier.addListener(_showRankUpAnimation);
    _socketService.statsNotifier.addListener(_showInnatePower);
    _socketService.loginStatus.addListener(_showInnatePower);
    _socketService.specialOpResultNotifier.addListener(_showSpecialOpResult);
    _socketService.specialOpJoinNoticeNotifier.addListener(_showSpecialOpJoinNotice);
    _socketService.squadCommandNotifier.addListener(_showSquadCommand);
    _socketService.squadCommandResultNotifier.addListener(_showSquadCommandResult);

        _socketService.statsNotifier.addListener(() {
      setState(() {});  // Just refresh the UI when stats update
    });

    // ==================== Listen for deliver justice result ====================
_socketService.socket?.on('deliver-justice-result', (data) {
  if (data is Map<String, dynamic>) {
    _showDeliverJusticeOverlay(
      isWinner: data['isWinner'] ?? false,
      qualityScore: (data['winnerScore'] as num?)?.toInt() ?? 0,
      opponentName: data['perpetratorName'] ?? 'Unknown',
      witnessFinal: (data['witnessFinal'] as num?)?.toInt() ?? 0,
      criminalFinal: (data['criminalFinal'] as num?)?.toInt() ?? 0,
      witnessName: data['witnessName'] ?? '',
      perpetratorName: data['perpetratorName'] ?? '',
      witnessArchetype: data['witnessArchetype'],
      criminalArchetype: data['criminalArchetype'],
      archetypeBonus: (data['archetypeBonus'] as num?)?.toInt(),
      dominanceBonus: (data['dominanceBonus'] as num?)?.toInt(),
      witnessInvestmentBonus: (data['witnessInvestmentBonus'] as num?)?.toInt(),
      criminalInvestmentBonus: (data['criminalInvestmentBonus'] as num?)?.toInt(),
      witnessRoll: (data['witnessRoll'] as num?)?.toInt(),
      criminalRoll: (data['criminalRoll'] as num?)?.toInt(),
      viewerIsWitness: data['viewerIsWitness'] ?? true,
      rpsWinner: data['rpsWinner'],
    );
  }
});

_socketService.socket?.on('loot-decision-result', (data) {
  if (data is Map<String, dynamic>) {
    final bool success = data['success'] ?? false;
    final String choice = data['choice'] ?? '';

    String message;
    if (success) {
      message = (choice == 'take')
          ? 'You took the stolen loot!'
          : 'You returned the loot (it was destroyed).';
    } else {
      message = data['message'] ?? 'Something went wrong with your decision.';
    }

    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text(message)),
    );
  }
});

        // Trust the server's balanceAfter completely and update the notifier directly
    _socketService.socket?.on('new-transaction', (data) {
      if (data is Map) {
        final amount = (data['amount'] as num?)?.toInt() ?? 0;
        final serverBalanceAfter = (data['balanceAfter'] as num?)?.toInt() ?? 0;

        final currentList = List<Map<String, dynamic>>.from(_socketService.transactionHistoryNotifier.value);

        final entry = {
          'description': data['description'] ?? 'Unknown',
          'amount': amount,
          'balanceAfter': serverBalanceAfter,
        };
        if (data['timestamp'] != null) {
          entry['timestamp'] = data['timestamp'];
        }
        currentList.insert(0, entry);

        if (currentList.length > 25) {
          currentList.removeLast();
        }

        _socketService.transactionHistoryNotifier.value = currentList;
      }
    });

    // Start global per-second income checker (only if owned props)
    _globalIncomeTimer = Timer.periodic(const Duration(seconds: 1), (_) {
      final currentStats = _socketService.statsNotifier.value;  // NEW: Use the smart box
      if (currentStats['ownedProperties'] != null && (currentStats['ownedProperties'] as List).isNotEmpty) {
        _checkForDueIncome();
      }
    });

    // Listen for income claimed (show snackbar app-wide)
    _socketService.incomeClaimedNotifier.addListener(() {
      final amount = _socketService.incomeClaimedNotifier.value;
      if (amount != null && amount > 0) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Income received: +\$$amount!')),
        );
        _socketService.incomeClaimedNotifier.value = null;  // Reset
      }
    });

    _socketService.hitExpiredNotifier.addListener(() {
      final data = _socketService.hitExpiredNotifier.value;
      if (data != null) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Bounty on ${data['target']} expired: +\$${data['reward']} refunded!')),
        );
        _socketService.hitExpiredNotifier.value = null;  // Reset
      }
    });
    _socketService.deathNotifier.addListener(_onDeathChanged);
  }

  void _onDeathChanged() {
    if (!mounted) return;
    setState(() {});
    if (!_socketService.deathNotifier.value) return;
    _socketService.squadCommandNotifier.value = null; // dead players are out of their squad
    // Close screens and dialogs opened on top of the game, or they hide the death screen
    final route = ModalRoute.of(context);
    if (route != null && route.isActive && !route.isCurrent) {
      Navigator.of(context).popUntil((r) => r == route);
    }
  }

  // The server answers with a living character before the logout is done. The death
  // screen stays until then, so nothing can be tapped in the meantime.
  Future<void> _startNewLife() async {
    if (_startingNewLife) return;
    setState(() => _startingNewLife = true);
    _socketService.deathNotifier.value = false;
    _socketService.respawn();

    // The server asks for a new name anyway if this doesn't work
    const limit = Duration(seconds: 10);
    try {
      await FirebaseAuth.instance.currentUser?.updatePhotoURL(null).timeout(limit);
    } catch (e) {
      print('Error clearing photoURL: $e');
    }
    await clearFirebaseDisplayName().timeout(limit, onTimeout: () {});

    try {
      await _backToLogin();
    } catch (e) {
      print('Error logging out after death: $e');
      if (mounted) setState(() => _startingNewLife = false); // the button comes back
    }
  }

  void _onLoginStatus() {
    if (_playerLoaded || !mounted || _socketService.loginStatus.value != LoginStatus.ready) return;
    setState(() {
      _playerLoaded = true;
      _wakingUp = _currentScreen == 0; // only when the dashboard opens
    });
    _socketService.inGame.value = true;
    if (isMobilePlatform) _savePushToken();
  }

  void _onAwake() {
    if (!mounted) return;
    setState(() => _wakingUp = false);
    _showInnatePower(); // it waited for the animation
    _showSquadCommand();
  }

  // From the loading screen, when the server refused the login
  Future<void> _loginAgain() async {
    final navigator = Navigator.of(context);
    _socketService.disconnect();
    await FirebaseAuth.instance.signOut();
    navigator.pushReplacement(MaterialPageRoute(builder: (_) => AuthScreen()));
  }

  // Tells the server where to send this phone's notifications. Only once logged
  // in, because the server ignores it before that.
  Future<void> _savePushToken() async {
    try {
      final token = await FirebaseMessaging.instance.getToken();
      if (token != null) _socketService.savePushToken(token);
    } catch (e) {
      print('Could not get the notification token: $e');
    }
  }

  // Set up the bell for notes
  void _setupPushNotifications() {
    FirebaseMessaging.onMessage.listen((RemoteMessage message) {
      if (message.notification != null) {
        _showLocalNotification(message); // Show pop-up if app is open
      }
    });

    // When tap pop-up from sleeping app, open messages screen
    FirebaseMessaging.onMessageOpenedApp.listen((RemoteMessage message) {
      setState(() => _currentScreen = 2); // Go to messages
    });

    // If app started from pop-up
    FirebaseMessaging.instance.getInitialMessage().then((RemoteMessage? message) {
      if (message != null) {
        setState(() => _currentScreen = 2);
      }
    });

    // Create notification channel
    const AndroidNotificationChannel channel = AndroidNotificationChannel(
      'high_importance_channel', // Matches manifest meta-data
      'High Importance Notifications',
      description: 'Used for important notifications.',
      importance: Importance.high,
    );
    flutterLocalNotificationsPlugin
        .resolvePlatformSpecificImplementation<AndroidFlutterLocalNotificationsPlugin>()
        ?.createNotificationChannel(channel);
  }

  // Show pop-up note when app is open
  Future<void> _showLocalNotification(RemoteMessage message) async {
    // FIXED: Dynamically set groupKey based on message type/sender
    String groupKey = 'default_group';
    if (message.data['type'] == 'private') {
      final from = message.data['from'] as String?;
      if (from != null) {
        groupKey = 'messages_from_${from.replaceAll(' ', '_')}';
      }
    } else if (message.data['type'] == 'announcement') {
      groupKey = 'mod_announcements';
    }

    final AndroidNotificationDetails androidDetails = AndroidNotificationDetails(
      'squad_game_channel',
      'Squad Game Notifications',
      channelDescription: 'Notifications for new messages',
      importance: Importance.max,
      priority: Priority.high,
      groupKey: groupKey, // Use dynamic groupKey for bunching
    );

    final NotificationDetails notificationDetails = NotificationDetails(android: androidDetails);

    await flutterLocalNotificationsPlugin.show(
      message.messageId?.hashCode ?? 0,
      message.notification?.title,
      message.notification?.body,
      notificationDetails,
    );
  }

  void _connectToServer() {
    final user = FirebaseAuth.instance.currentUser;
    if (user == null) {
      _socketService.loginStatus.value = LoginStatus.refused;
      return;
    }

    _socketService.connect(user.email!, user.displayName ?? 'Anonymous');

    // Push notifications are Android/iOS only (web needs a separate setup).
    if (isMobilePlatform) {
      FirebaseMessaging.instance.requestPermission();
      // Join the big announcement group
      FirebaseMessaging.instance.subscribeToTopic('announcements');
    }

    // Listen to socket events
    _socketService.socket?.on(SocketEvents.time, (data) {
      if (data is String) {
        setState(() => time = data);
      } else if (data is Map && data['formatted'] is String) {
        // New format from server (when we add serverTime)
        setState(() => time = data['formatted']);
      }
    });
    
    _socketService.socket?.on(SocketEvents.chatMessage, (data) {
      if (data is! Map) return;
      setState(() {
        messages.add(Map<String, dynamic>.from(data));
        if (messages.length > GameConstants.maxChatMessages) {
          messages.removeAt(0);
        }
      });
    });
    _socketService.socket?.on(SocketEvents.onlinePlayers, (data) {
      setState(() => onlinePlayers = List<String>.from(data));
    });
  }

  void robBank() {
    final stats = _socketService.statsNotifier.value;
    if (cooldown || (stats['dead'] == true) || (stats['health'] ?? 100) <= 0) {
      return;
    }

    _socketService.robBank();
    setState(() => cooldown = true);
    cooldownTimer = Timer(const Duration(seconds: GameConstants.robCooldownSeconds), () {
      if (mounted) setState(() => cooldown = false);
    });
  }

  @override
Widget build(BuildContext context) {
  if (!_playerLoaded) return LoadingScreen(onLoginAgain: _loginAgain);

  return ValueListenableBuilder<Map<String, dynamic>>(
    valueListenable: _socketService.statsNotifier,
    builder: (context, stats, child) {
      final bool isPlayerDead = (stats['dead'] == true) || (stats['health'] ?? 100) <= 0 || (_socketService.deathNotifier.value == true);

      if (isPlayerDead || _startingNewLife) {
        return DeathScreen(starting: _startingNewLife, onStartNewLife: _startNewLife, bunker: stats['bunker']);
      }

      // ==================== MAIN APP WITH BACK NAVIGATION HANDLING ====================
      return PopScope(
        canPop: _currentScreen == 0,                    // Only allow closing app when on Dashboard
        onPopInvoked: (didPop) {
          if (!didPop && _currentScreen != 0) {
            // User pressed back on any other screen → return to Dashboard
            setState(() => _currentScreen = 0);
          }
        },
        child: Stack(children: [Scaffold(
          key: _scaffoldKey,
        //   appBar: _currentScreen == 0 
        //       ? null 
        //       : StatusAppBar(
        //           title: _currentScreen == 1 
        //               ? 'Players Online' 
        //               : _currentScreen == 2 
        //                   ? 'Messages' 
        //                   : _currentScreen == 3 
        //                       ? '✈️ Airport' 
        //                       : _currentScreen == 4 
        //                           ? '🏥 Hospital'
        //                           : _currentScreen == 5 
        //                               ? 'Operations'
        //                               : _currentScreen == 6 
        //                                   ? 'Profile'
        //                                   : _currentScreen == 7 
        //                                       ? 'Store'
        //                                       : _currentScreen == 12 
        // ? 'Businesses'
        // : _currentScreen == 13
        //     ? 'Fitness Center'
        //     : 'Businesses',
        //           statsNotifier: _socketService.statsNotifier,
        //           time: time,
        //           onMenuPressed: () => _scaffoldKey.currentState?.openDrawer(),
        //         ),
          drawer: Sidebar(
            currentScreen: _currentScreen,
            onScreenChanged: (screen) {
              setState(() {
                _currentScreen = screen;
                _openSpecialOps = false;
              });
            },
            stats: _socketService.statsNotifier.value,
            hasUnreadMessages: _socketService.hasUnreadMessages,
          ),
          
          body: _currentScreen == 0 
              ? _buildDashboard() 
              : _currentScreen == 1 
                  ? OnlinePlayersScreen(onlinePlayers: onlinePlayers,
                  time: time,
                  onMenuPressed: () => _scaffoldKey.currentState?.openDrawer(),)
                  : _currentScreen == 2 
                      ? MessagesScreen(
                        time: time,
                              onMenuPressed: () => _scaffoldKey.currentState?.openDrawer(),
                      )
                      : _currentScreen == 3 
                          ? AirportScreen(
                              currentLocation: _socketService.statsNotifier.value['location'] ?? 'Unknown',
                              currentBalance: (_socketService.statsNotifier.value['balance'] ?? 0).toInt(),
                              currentHealth: _socketService.statsNotifier.value['health'] ?? 100,
                              currentTime: time,
                              prisonEndTime: _socketService.statsNotifier.value['prisonEndTime'] ?? 0,
                              time: time,
                              onMenuPressed: () => _scaffoldKey.currentState?.openDrawer(),
                            )
                          : _currentScreen == 4 
                              ? HospitalScreen( time: time, onMenuPressed: () => _scaffoldKey.currentState?.openDrawer(),)
                              : _currentScreen == 5 
                                  ? OperationsScreen(
                                      startOnSpecialOps: _openSpecialOps,
                                      currentLocation: _socketService.statsNotifier.value['location'] ?? 'Unknown',
                                      currentBalance: (_socketService.statsNotifier.value['balance'] ?? 0).toInt(),
                                      currentHealth: _socketService.statsNotifier.value['health'] ?? 100,
                                      currentTime: time,
                                      lastLowLevelOp: (_socketService.statsNotifier.value['lastLowLevelOp'] ?? 0).toInt(),
                                      prisonEndTime: (_socketService.statsNotifier.value['prisonEndTime'] ?? 0).toInt(),
                                      lastMidLevelOp: (_socketService.statsNotifier.value['lastMidLevelOp'] ?? 0.toInt()),
                                      lastHighLevelOp: (_socketService.statsNotifier.value['lastHighLevelOp'] ?? 0).toInt(),
                                      skill: _socketService.statsNotifier.value['skill'] ?? 0,
                                      hasEnhancedStamina: _socketService.statsNotifier.value['enhancedStaminaEndTime'] != null &&
                                          (_socketService.statsNotifier.value['enhancedStaminaEndTime'] as int) > SocketService().currentServerTime,
                                      time: time,
                                      onMenuPressed: () => _scaffoldKey.currentState?.openDrawer(),
                                    )
                                  : _currentScreen == 6 
                                      ? ProfileScreen(
                                          stats: {
                                            ..._socketService.statsNotifier.value,
                                            'balance': (_socketService.statsNotifier.value['balance'] ?? 0).toInt(),
                                          },
                                          time: time,
                                          onMenuPressed: () => _scaffoldKey.currentState?.openDrawer(),
                                        )
                                      : _currentScreen == 7 
                                          ? StoreScreen(
                                              currentBalance: (_socketService.statsNotifier.value['balance'] ?? 0).toInt(),
                                              currentHealth: _socketService.statsNotifier.value['health'] ?? 100,
                                              currentTime: time,
                                              currentLocation: _socketService.statsNotifier.value['location'] ?? 'Unknown',
                                              time: time,
                                              onMenuPressed: () => _scaffoldKey.currentState?.openDrawer(),
                                            )
                                          : _currentScreen == 9 
                                              ? PrisonScreen(
                                                  currentDisplayName: FirebaseAuth.instance.currentUser?.displayName ?? '',
                                                  initialViewerPrisonEndTime: _socketService.statsNotifier.value['prisonEndTime'] ?? 0,
                                                  time: time,
                                                  onMenuPressed: () => _scaffoldKey.currentState?.openDrawer(),
                                                )
                                              : _currentScreen == 10 
                                                  ? KillPlayerScreen(time: time,
                                                              onMenuPressed: () => _scaffoldKey.currentState?.openDrawer(),)
                                                  : _currentScreen == 11 
                                                      ? HallOfFameScreen(
                                                        time: time,
                                                              onMenuPressed: () => _scaffoldKey.currentState?.openDrawer(),
                                                      )
                                                      : _currentScreen == 12 
                                                          ? BusinessesScreen(
                                                              time: time,
                                                              onMenuPressed: () => _scaffoldKey.currentState?.openDrawer(),
                                                          )
                                                          : _currentScreen == 13
                                                            ? FitnessCenterScreen( time: time, onMenuPressed: () => _scaffoldKey.currentState?.openDrawer(), )
                                                            : _currentScreen == 14
                                                            ? SquadsScreen( time: time, onMenuPressed: () => _scaffoldKey.currentState?.openDrawer(), )
                                                            : _currentScreen == 15
                                                            ? BlackjackScreen( time: time, onMenuPressed: () => _scaffoldKey.currentState?.openDrawer(), )
                                                            : _currentScreen == 16
                                                            ? CraftingScreen( time: time, onMenuPressed: () => _scaffoldKey.currentState?.openDrawer(), )
                                                            : _currentScreen == 17
                                                            ? BunkerScreen( time: time, onMenuPressed: () => _scaffoldKey.currentState?.openDrawer(), )
                                                            : BusinessesScreen(
                                                              time: time,
                                                              onMenuPressed: () => _scaffoldKey.currentState?.openDrawer(),
                                                            ),

          floatingActionButton: _currentScreen == 2
              ? FloatingActionButton(
                  onPressed: () => _showNewMessageDialog(context),
                  child: const Icon(Icons.add_comment),
                  tooltip: 'New Message',
                )
              : null,
        ),
          if (_wakingUp) Positioned.fill(child: WakeUpOverlay(onDone: _onAwake, canSkip: !widget.firstTime)),
        ]),
      );
    },
  );
}

Widget _buildDashboard() {
  return Container(
    decoration: const BoxDecoration(
      image: DecorationImage(
        image: AssetImage('assets/background.jpg'),
        fit: BoxFit.cover,
      ),
    ),
    child: Container(
      // Dark overlay for better readability
      color: Colors.black.withOpacity(0.27),
      child: ValueListenableBuilder<Map<String, dynamic>>(
        valueListenable: _socketService.statsNotifier,
        builder: (context, stats, child) {
          // ==================== STAMINA + HEALING STATUS ====================
final int? staminaEndTime = stats['enhancedStaminaEndTime'] as int?;
final bool hasEnhancedStamina = 
    staminaEndTime != null && staminaEndTime > SocketService().currentServerTime;

String? staminaRemainingText;
if (hasEnhancedStamina && staminaEndTime != null) {
  final remainingMs = staminaEndTime - SocketService().currentServerTime;
  if (remainingMs > 0) {
    final remainingSeconds = (remainingMs / 1000).ceil();
    final minutes = remainingSeconds ~/ 60;
    final seconds = remainingSeconds % 60;
    staminaRemainingText = '$minutes:${seconds.toString().padLeft(2, '0')}';
  }
}

// Healing
final int? healingEndTime = stats['healingEndTime'] as int?;
final bool hasHealing = 
    healingEndTime != null && healingEndTime > SocketService().currentServerTime;

String? healingRemainingText;
if (hasHealing && healingEndTime != null) {
  final remainingMs = healingEndTime - SocketService().currentServerTime;
  if (remainingMs > 0) {
    final remainingSeconds = (remainingMs / 1000).ceil();
    final minutes = remainingSeconds ~/ 60;
    final seconds = remainingSeconds % 60;
    healingRemainingText = '$minutes:${seconds.toString().padLeft(2, '0')}';
  }
}

// Prison
final int? prisonEndTime = stats['prisonEndTime'] as int?;
final bool hasPrison = 
    prisonEndTime != null && prisonEndTime > SocketService().currentServerTime;

String? prisonRemainingText;
if (hasPrison && prisonEndTime != null) {
  final remainingMs = prisonEndTime - SocketService().currentServerTime;
  if (remainingMs > 0) {
    final remainingSeconds = (remainingMs / 1000).ceil();
    final minutes = remainingSeconds ~/ 60;
    final seconds = remainingSeconds % 60;
    prisonRemainingText = '$minutes:${seconds.toString().padLeft(2, '0')}';
  }
}

          // ==================== NET WORTH (SERVER-AUTHORITATIVE) ====================
          // Server only includes netWorth when the player has completed Advanced Bookkeeping.
          // Client displays it only when the field is present.
          final int? netWorth = (stats['netWorth'] as num?)?.toInt();

          return Column(
            children: [
              DashboardHeader(
                time: time,
                stats: stats,
                // The list includes this player, so there is always at least one
                playersOnline: onlinePlayers.isEmpty ? 1 : onlinePlayers.length,
                hasEnhancedStamina: hasEnhancedStamina,
                staminaRemainingText: staminaRemainingText,
                hasHealing: hasHealing,
                healingRemainingText: healingRemainingText,
                hasPrison: hasPrison,
                prisonRemainingText: prisonRemainingText,
                onMenuPressed: () => _scaffoldKey.currentState?.openDrawer(),
                onDeveloperOptionsPressed: _showDeveloperOptions,
              ),
              // Scrolls between the header and the message box, so it fits any screen
              Expanded(
                child: CustomScrollView(
                  slivers: [
                    SliverToBoxAdapter(
                      child: Column(
                        children: [
              DashboardBankCard(
                balance: (stats['balance'] as num?)?.toInt() ?? 0,
                netWorth: netWorth,
              ),
              // Transaction History – only visible after completing Bookkeeping
Builder(
  builder: (context) {
    final stats = _socketService.statsNotifier.value;
    final completedCourses = stats['completedCourses'] as List<dynamic>? ?? [];
    final now = SocketService().currentServerTime;

    final hasBookkeeping = completedCourses.any((c) =>
        c is Map &&
        c['id'] == 'bookkeeping' &&
        (c['completionTime'] as int? ?? 0) <= now);

    if (!hasBookkeeping) {
      return const SizedBox.shrink(); // Hide completely
    }

    // ----- existing Transaction History widget -----
    return Padding(
      padding: const EdgeInsets.all(16),
      child: Container(
        width: double.infinity,
        decoration: BoxDecoration(
          color: Colors.grey[800],
          borderRadius: BorderRadius.circular(20),
        ),
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                const Text(
                  'Transaction History',
                  style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold, color: Colors.white),
                ),
                const Spacer(),
                IconButton(
                  icon: Icon(
                    _isTxHistoryMinimized ? Icons.expand_more : Icons.expand_less,
                    color: Colors.white70,
                    size: 24,
                  ),
                  onPressed: () {
                    setState(() => _isTxHistoryMinimized = !_isTxHistoryMinimized);
                  },
                  tooltip: _isTxHistoryMinimized ? 'Expand' : 'Minimize',
                ),
              ],
            ),
            const SizedBox(height: 4),

            if (!_isTxHistoryMinimized)
              SizedBox(
                height: 220,
                child: ValueListenableBuilder<List<Map<String, dynamic>>>(
                  valueListenable: _socketService.transactionHistoryNotifier,
                  builder: (context, history, child) {
                    if (history.isEmpty) {
                      return const Center(
                        child: Text('No transactions yet', style: TextStyle(color: Colors.grey)),
                      );
                    }
                    return ListView.builder(
                      itemCount: history.length,
                      itemBuilder: (context, index) {
                        final tx = history[index];
                        final amount = tx['amount'] as int;
                        final isPositive = amount > 0;
                        final balanceAfter = tx['balanceAfter'] ?? 0;

                        final hasAdvanced = completedCourses.any((c) =>
                            c is Map &&
                            c['id'] == 'advanced-bookkeeping' &&
                            (c['completionTime'] as int? ?? 0) <= now);

                        return Padding(
                          padding: const EdgeInsets.symmetric(vertical: 4),
                          child: Row(
                            children: [
                              if (hasAdvanced && tx['timestamp'] != null)
                                Padding(
                                  padding: const EdgeInsets.only(right: 8),
                                  child: LayoutBuilder(
                                    builder: (context, constraints) {
                                      final isPhone = MediaQuery.of(context).size.width < 600;
                                      if (isPhone) {
                                        return Column(
                                          crossAxisAlignment: CrossAxisAlignment.start,
                                          mainAxisSize: MainAxisSize.min,
                                          children: [
                                            Text(
                                              _formatTxDate(tx['timestamp']),
                                              style: const TextStyle(fontSize: 10, color: Colors.grey),
                                            ),
                                            Text(
                                              _formatTxTimeOnly(tx['timestamp']),
                                              style: const TextStyle(fontSize: 10, color: Colors.grey),
                                            ),
                                          ],
                                        );
                                      }
                                      return Text(
                                        _formatTxTime(tx['timestamp']),
                                        style: const TextStyle(fontSize: 11, color: Colors.grey),
                                      );
                                    },
                                  ),
                                ),
                              Text(
                                isPositive ? '+$amount' : '$amount',
                                style: TextStyle(
                                  color: isPositive ? Colors.green : Colors.red,
                                  fontWeight: FontWeight.bold,
                                ),
                              ),
                              const SizedBox(width: 12),
                              Expanded(
                                child: Text(
                                  tx['description'] as String,
                                  style: const TextStyle(color: Colors.white70),
                                ),
                              ),
                              Text(
                                '→ \$${NumberFormat("#,###").format(balanceAfter)}',
                                style: const TextStyle(fontSize: 12, color: Colors.grey),
                              ),
                            ],
                          ),
                        );
                      },
                    );
                  },
                ),
              ),
          ],
        ),
      ),
    );
  },
),

              // Special op cooldown and time left to find customers
              DashboardTimers(
                stats: stats,
                time: time,
                onOpenSpecialOps: () => setState(() {
                  _openSpecialOps = true;
                  _currentScreen = 5;
                }),
              ),
                        ],
                      ),
                    ),

                    // Chat Messages
                    ValueListenableBuilder<List<String>>(
                      valueListenable: _socketService.blockedPlayers,
                      builder: (_, blocked, __) {
                        final visible = messages.where((m) => !blocked.contains(m['from'])).toList();
                        return SliverList.builder(
                          itemCount: visible.length,
                          itemBuilder: (_, i) {
                            final name = '${visible[i]['from']}';
                            return ListTile(
                              textColor: Colors.white, // the background is dark
                              iconColor: Colors.white70,
                              title: Text('$name: ${visible[i]['text']}'),
                              trailing: isOwnName(name)
                                  ? null
                                  : PlayerSafetyMenu(
                                      name: name,
                                      source: ReportSource.chat,
                                      messageId: '${visible[i]['id']}',
                                    ),
                            );
                          },
                        );
                      },
                    ),
                  ],
                ),
              ),

              // Message Input
              Padding(
                padding: const EdgeInsets.all(8),
                child: Row(
                  children: [
                    Expanded(
                      child: TextField(
                        controller: _controller,
                        maxLength: GameConstants.maxChatLength,
                        style: const TextStyle(color: Colors.white),
                        decoration: const InputDecoration(
                          hintText: 'Type message...',
                          hintStyle: TextStyle(color: Colors.white54),
                          counterText: '',
                        ),
                      ),
                    ),
                    ElevatedButton(
                      onPressed: _sendChat,
                      child: const Text('Send'),
                    ),
                  ],
                ),
              ),
            ],
          );
        },
      ),
    ),
  );
}

  Future<void> _sendChat() async {
    final text = _controller.text.trim();
    if (text.isEmpty) return;
    _controller.clear();
    final error = await _socketService.sendMessage(text);
    if (error == null || !mounted) return;
    if (_controller.text.isEmpty) _controller.text = text; // so it isn't lost
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text(error), backgroundColor: Colors.red[700]),
    );
  }

  void _showNewMessageDialog(BuildContext context) {
    final toController = TextEditingController();
    final msgController = TextEditingController();
    String? error;
    bool sending = false;

    showDialog(
      context: context,
      builder: (ctx) => StatefulBuilder(builder: (ctx, setDialogState) => AlertDialog(
        title: const Text('New Private Message'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            TextField(
              controller: toController,
              decoration: const InputDecoration(labelText: 'To (exact player name)'),
            ),
            const SizedBox(height: 12),
            TextField(
              controller: msgController,
              decoration: const InputDecoration(labelText: 'Your message', counterText: ''),
              maxLength: GameConstants.maxPrivateLength,
              maxLines: 4,
            ),
            if (error != null) ...[
              const SizedBox(height: 8),
              Text(error!, style: TextStyle(color: Theme.of(ctx).colorScheme.error)),
            ],
          ],
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cancel')),
          TextButton(
            onPressed: sending ? null : () async {
              final to = toController.text.trim();
              final msg = msgController.text.trim();
              if (to.isEmpty || msg.isEmpty) return;
              setDialogState(() {
                sending = true;
                error = null;
              });
              final problem = await SocketService().sendPrivateMessage(to, msg);
              if (!ctx.mounted) return;
              if (problem != null) {
                setDialogState(() {
                  sending = false;
                  error = problem;
                });
                return;
              }
              Navigator.pop(ctx);
              ScaffoldMessenger.of(context).showSnackBar(
                SnackBar(content: Text('Message sent to $to!')),
              );
            },
            child: Text(sending ? 'Sending...' : 'Send'),
          ),
        ],
      )),
    );
  }

  void _showRescueAnimation() {
    final data = _socketService.rescueNotifier.value;
    if (data == null) return;

    _rescueOverlay?.remove();

    _rescueOverlay = OverlayEntry(
      builder: (context) => RescueCelebrationOverlay(
        rescuer: data['rescuer']!,
        onDismiss: () {
          _rescueOverlay?.remove();
          _rescueOverlay = null;
          _socketService.rescueNotifier.value = null;
        },
      ),
    );

    Overlay.of(context).insert(_rescueOverlay!);

    // Auto dismiss after 4.8 seconds
    Future.delayed(const Duration(milliseconds: 4800), () {
      if (_rescueOverlay != null) {
        _rescueOverlay!.remove();
        _rescueOverlay = null;
        _socketService.rescueNotifier.value = null;
      }
    });
  }

  // ==================== SPECIAL OP JOIN NOTICE ====================
  // Joined, or refused by the server (e.g. still on special op cooldown).
  void _showSpecialOpJoinNotice() {
    final data = _socketService.specialOpJoinNoticeNotifier.value;
    if (data == null || !mounted) return;
    _socketService.specialOpJoinNoticeNotifier.value = null;

    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(data['message']?.toString() ?? ''),
        backgroundColor: data['success'] == true ? Colors.green : Colors.red[700],
      ),
    );
  }

  // ==================== SPECIAL OP RESULT ====================
  // Success shows the result overlay; failure shows a snackbar.
  void _showSpecialOpResult() {
    final data = _socketService.specialOpResultNotifier.value;
    if (data == null || !mounted) return;
    _socketService.specialOpResultNotifier.value = null;

    if (data['success'] != true) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(data['message']?.toString() ?? 'The special operation failed.'),
          backgroundColor: Colors.red[700],
          duration: const Duration(seconds: 5),
        ),
      );
      return;
    }

    _specialOpResultOverlay?.remove();
    _specialOpResultOverlay = OverlayEntry(
      builder: (context) => SpecialOpResultOverlay(
        operation: data['operation']?.toString() ?? 'Special Operation',
        overallPower: (data['overallPower'] as num?)?.toInt() ?? 0,
        successChance: (data['successChance'] as num?)?.toInt() ?? 0,
        moneyStolen: (data['moneyStolen'] as num?)?.toInt() ?? 0,
        moneyShare: (data['moneyShare'] as num?)?.toInt() ?? 0,
        xpReward: (data['xpReward'] as num?)?.toInt() ?? 0,
        brokenBones: (data['brokenBones'] as List?)?.map((name) => name.toString()).toList() ?? const [],
        damageTaken: (data['damageTaken'] as List?)?.whereType<Map>().map(SpecialOpDamage.fromMap).toList() ?? const [],
        armorDestroyed: (data['armorDestroyed'] as List?)?.whereType<Map>().map((a) => "${a['name']}'s ${a['item']}").toList() ?? const [],
        lootItems: (data['lootItems'] as List?)
                ?.whereType<Map>()
                .map((item) => {
                      'recipient': item['recipient']?.toString() ?? 'Unknown',
                      'weapon': (item['weapon'] as Map?)?['name']?.toString() ?? '',
                    })
                .toList() ??
            const [],
        onDismiss: () {
          _specialOpResultOverlay?.remove();
          _specialOpResultOverlay = null;
        },
      ),
    );
    Overlay.of(context).insert(_specialOpResultOverlay!);
  }

  // ==================== SQUAD LEADER DIED ====================
  // This player is the assistant and has to take over.
  void _showSquadCommand() {
    if (!mounted) return;
    _squadCommandOverlay?.remove();
    _squadCommandOverlay = null;
    final data = _socketService.squadCommandNotifier.value;
    if (data == null || _wakingUp) return; // shown by _onAwake instead

    _squadCommandOverlay = OverlayEntry(
      builder: (context) => SquadCommandOverlay(
        squadName: data['squadName']?.toString() ?? 'your squad',
        fallenLeaderName: data['fallenLeaderName']?.toString(),
        onAssumeCommand: _socketService.assumeSquadCommand, // also closes this
      ),
    );
    Overlay.of(context).insert(_squadCommandOverlay!);
  }

  void _showSquadCommandResult() {
    final data = _socketService.squadCommandResultNotifier.value;
    if (data == null || !mounted) return;
    _socketService.squadCommandResultNotifier.value = null;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(data['message']?.toString() ?? ''),
        backgroundColor: data['success'] == true ? Colors.green[700] : Colors.red[700],
      ),
    );
  }

  // ==================== INNATE POWER ====================
  // The server keeps innatePowerIntro on the player until this screen was closed,
  // so it still shows at the next login if the connection dropped.
  void _showInnatePower() {
    final stats = _socketService.statsNotifier.value;
    final rewards = stats['innatePowerIntro'];
    final name = stats['displayName']?.toString();
    if (!mounted || rewards is! Map || name == null || name == _innatePowerShownFor) return;
    if (stats['dead'] == true || _socketService.loginStatus.value != LoginStatus.ready) return;
    if (_wakingUp) return; // shown by _onAwake instead

    _innatePowerShownFor = name;
    _innatePowerOverlay?.remove();
    _innatePowerOverlay = OverlayEntry(
      builder: (context) => InnatePowerOverlay(
        rewards: Map<String, dynamic>.from(rewards),
        onDismiss: () {
          _innatePowerOverlay?.remove();
          _innatePowerOverlay = null;
          _socketService.innatePowerSeen();
        },
      ),
    );
    Overlay.of(context).insert(_innatePowerOverlay!);
  }

    // ==================== NEW: RANK UP ANIMATION ====================
  void _showRankUpAnimation() {
    final data = _socketService.rankUpNotifier.value;
    if (data == null) return;

    _rankUpOverlay?.remove();

    _rankUpOverlay = OverlayEntry(
      builder: (context) => RankUpCelebrationOverlay(
        oldRank: data['oldRank']!,
        newRank: data['newRank']!,
        onDismiss: () {
          _rankUpOverlay?.remove();
          _rankUpOverlay = null;
          _socketService.rankUpNotifier.value = null;
        },
      ),
    );

    Overlay.of(context).insert(_rankUpOverlay!);
  }

  // ==================== UPDATED: _showCrimeAlert ====================
void _showCrimeAlert() {
  final data = _socketService.crimeAlertNotifier.value;
  if (data == null) return;

  _crimeAlertOverlay?.remove();

  _crimeAlertOverlay = OverlayEntry(
    builder: (context) => CrimeAlertOverlay(
      message: data['message'] ?? '',
      perpetrator: data['perpetrator'] ?? '',           // NEW
      onIgnore: () {
        _crimeAlertOverlay?.remove();
        _crimeAlertOverlay = null;
        _socketService.crimeAlertNotifier.value = null;
      },
      onDeliverJustice: (perpetrator) {
        _crimeAlertOverlay?.remove();
        _crimeAlertOverlay = null;
        _socketService.crimeAlertNotifier.value = null;

        // Tell server we want to deliver justice
        _socketService.deliverJustice(perpetrator);
      },
    ),
  );

  Overlay.of(context).insert(_crimeAlertOverlay!);
}

// ==================== PETER THE BEGGAR AND BIG WINNER (bottom-right, see sighting_overlay.dart) ====================
void _showPeterSighting() {
  final data = _socketService.peterSightingNotifier.value;
  if (data == null) return;

  _addSighting(Sighting(
    kind: 'peter',
    title: 'Peter the Beggar',
    icon: Icons.person_outline_rounded,
    message: data['message'] ?? 'You see Peter the Beggar walking by...',
    footer: 'He walks by...',
  ));
}

void _showBigWin() {
  final data = _socketService.bigWinNotifier.value;
  if (data == null) return;

  _addSighting(Sighting(
    kind: 'big-win',
    title: 'Big winner',
    icon: Icons.emoji_events_outlined,
    message: data['message'],
  ));
}

// The newest goes last, so it shows at the bottom and pushes the others up.
void _addSighting(Sighting sighting) {
  _sightings.value = [..._sightings.value.where((s) => s.kind != sighting.kind), sighting];
}

void _updateSightingsOverlay() {
  if (_sightings.value.isEmpty) {
    _sightingsOverlay?.remove();
    _sightingsOverlay = null;
  } else if (_sightingsOverlay == null) {
    _sightingsOverlay = OverlayEntry(builder: (_) => SightingStack(sightings: _sightings));
    Overlay.of(context).insert(_sightingsOverlay!);
  }
}

  void _showDeliverJusticeOverlay({
  required bool isWinner,
  required int qualityScore,
  required String opponentName,
  required int witnessFinal,
  required int criminalFinal,
  required String witnessName,
  required String perpetratorName,
  // NEW optional debug parameters
  String? witnessArchetype,
  String? criminalArchetype,
  int? archetypeBonus,
  int? dominanceBonus,
  int? witnessInvestmentBonus,
  int? witnessRoll,
  int? criminalRoll,
  bool? viewerIsWitness,
  String? rpsWinner,
  int? criminalInvestmentBonus,
}) {
  _deliverJusticeOverlay?.remove();

  _deliverJusticeOverlay = OverlayEntry(
    builder: (context) => DeliverJusticeOverlay(
      isWinner: isWinner,
      qualityScore: qualityScore,
      opponentName: opponentName,
      witnessFinal: witnessFinal,
      criminalFinal: criminalFinal,
      witnessName: witnessName,
      perpetratorName: perpetratorName,
      witnessArchetype: witnessArchetype,
      criminalArchetype: criminalArchetype,
      archetypeBonus: archetypeBonus,
      dominanceBonus: dominanceBonus,
      witnessInvestmentBonus: witnessInvestmentBonus,
      witnessRoll: witnessRoll,
      criminalRoll: criminalRoll,
      viewerIsWitness: viewerIsWitness,
      rpsWinner: rpsWinner,
      criminalInvestmentBonus: criminalInvestmentBonus,
      onDismiss: () {
        _deliverJusticeOverlay?.remove();
        _deliverJusticeOverlay = null;
      },
    ),
  );

  Overlay.of(context).insert(_deliverJusticeOverlay!);
}

  // Developer Options need the developer password, checked by the server.
  Future<void> _showDeveloperOptions() async {
    if (!SocketService().devUnlocked.value) {
      final unlocked = await _askForDeveloperPassword();
      if (!unlocked || !mounted) return;
    }
    _showDeveloperOptionsSheet();
  }

  // Asks for the developer password and sends it to the server.
  // Returns true once the server accepts it.
  Future<bool> _askForDeveloperPassword() async {
    final result = await showDialog<bool>(
      context: context,
      builder: (_) => const _DeveloperPasswordDialog(),
    );
    return result == true;
  }

  void _showDeveloperOptionsSheet() {
    showModalBottomSheet(
      context: context,
      isScrollControlled: true, // let the sheet grow, then scroll, as buttons are added
      backgroundColor: Colors.grey[900],
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
      ),
      builder: (context) {
        return ConstrainedBox(
          constraints: BoxConstraints(maxHeight: MediaQuery.of(context).size.height * 0.85),
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(20),
            child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Text(
                'Developer Options',
                style: TextStyle(fontSize: 20, fontWeight: FontWeight.bold, color: Colors.white),
              ),
              const SizedBox(height: 20),

              // Test Buttons
              ElevatedButton(
                onPressed: () {
                  SocketService().addTestExp();
                  Navigator.pop(context);
                  ScaffoldMessenger.of(context).showSnackBar(
                    const SnackBar(content: Text('Test: +70 Experience')),
                  );
                },
                style: ElevatedButton.styleFrom(backgroundColor: Colors.purple),
                child: const Text('EXP +70'),
              ),
              const SizedBox(height: 10),

              ElevatedButton(
                onPressed: () {
                  SocketService().addTestExp(500);
                  Navigator.pop(context);
                  ScaffoldMessenger.of(context).showSnackBar(
                    const SnackBar(content: Text('Test: +500 Experience')),
                  );
                },
                style: ElevatedButton.styleFrom(backgroundColor: Colors.purple),
                child: const Text('EXP +500'),
              ),
              const SizedBox(height: 10),

              ElevatedButton(
                onPressed: () {
                  SocketService().addTestMoney(200);
                  Navigator.pop(context);
                  ScaffoldMessenger.of(context).showSnackBar(
                    const SnackBar(content: Text('Test: +\$200')),
                  );
                },
                style: ElevatedButton.styleFrom(backgroundColor: Colors.green),
                child: const Text('MONEY +\$200'),
              ),
              const SizedBox(height: 10),

              ElevatedButton(
                onPressed: () {
                  SocketService().addTestMoney(500000);
                  Navigator.pop(context);
                  ScaffoldMessenger.of(context).showSnackBar(
                    const SnackBar(content: Text('Test: +\$500,000')),
                  );
                },
                style: ElevatedButton.styleFrom(backgroundColor: Colors.green),
                child: const Text('MONEY +\$500K'),
              ),
              const SizedBox(height: 10),

              ElevatedButton(
                onPressed: () {
                  SocketService().addTestBullets(10000);
                  Navigator.pop(context);
                  ScaffoldMessenger.of(context).showSnackBar(
                    const SnackBar(content: Text('Test: +10,000 Bullets')),
                  );
                },
                style: ElevatedButton.styleFrom(backgroundColor: Colors.orange),
                child: const Text('BULLETS +10K'),
              ),
              const SizedBox(height: 10),

              for (final weapon in const ['M16A4', 'XM7', 'Remington SPC']) ...[
                ElevatedButton(
                  onPressed: () {
                    SocketService().giveTestWeapon(weapon);
                    Navigator.pop(context);
                    ScaffoldMessenger.of(context).showSnackBar(
                      SnackBar(content: Text('Test: $weapon added to inventory')),
                    );
                  },
                  style: ElevatedButton.styleFrom(backgroundColor: Colors.blueGrey),
                  child: Text('GIVE ${weapon.toUpperCase()}'),
                ),
                const SizedBox(height: 10),
              ],

              ElevatedButton(
                onPressed: () {
                  SocketService().socket?.emit('reset-martial-art');
                  Navigator.pop(context);
                  ScaffoldMessenger.of(context).showSnackBar(
                    const SnackBar(content: Text('Test: Martial Art Reset')),
                  );
                },
                style: ElevatedButton.styleFrom(backgroundColor: Colors.purple),
                child: const Text('RESET MARTIAL ART'),
              ),
              const SizedBox(height: 10),

              ElevatedButton(
                onPressed: () {
                  SocketService().socket?.emit('reset-special-op-cooldown');
                  Navigator.pop(context);
                  ScaffoldMessenger.of(context).showSnackBar(
                    const SnackBar(content: Text('Test: Special op cooldown reset')),
                  );
                },
                style: ElevatedButton.styleFrom(backgroundColor: Colors.teal),
                child: const Text('RESET SPECIAL OP COOLDOWN'),
              ),
              const SizedBox(height: 10),

              ElevatedButton(
                onPressed: () {
                  SocketService().socket?.emit('reset-peter-hunger'); // We will add this on server later
                  Navigator.pop(context);
                  ScaffoldMessenger.of(context).showSnackBar(
                    const SnackBar(content: Text('Peter hunger reset to 100')),
                  );
                },
                style: ElevatedButton.styleFrom(backgroundColor: Colors.brown),
                child: const Text('RESET PETER HUNGER'),
              ),
            ],
            ),
          ),
        );
      },
    );
  }

  // Ask the server to pay rent that is actually due.
  // Asks once, then waits. A lost reply is retried after 20 seconds, not every second.
  void _checkForDueIncome() {
    final currentStats = _socketService.statsNotifier.value;
    final freezeAt = currentStats['propertyTaxFreezeAt'] as int?;
    if (freezeAt != null && freezeAt <= _socketService.currentServerTime) {
      _incomeClaimWaiting = false;
      return;
    }

    final claims = currentStats['propertyClaims'] as List<dynamic>? ?? [];
    final nowMs = _socketService.currentServerTime;
    final interval = _socketService.claimIntervalMs;

    bool isDue = false;
    for (final claim in claims) {
      if (claim is! Map) continue;
      final lastClaim = (claim['lastClaim'] as num?)?.toInt() ?? 0;
      if (nowMs - lastClaim >= interval) {
        isDue = true;
        break;
      }
    }

    if (!isDue) {
      _incomeClaimWaiting = false;
      return;
    }

    final now = DateTime.now();
    if (_incomeClaimWaiting &&
        _lastIncomeClaimAttempt != null &&
        now.difference(_lastIncomeClaimAttempt!) < const Duration(seconds: 20)) {
      return;
    }

    _incomeClaimWaiting = true;
    _lastIncomeClaimAttempt = now;
    _socketService.claimIncome();
  }


  String _formatTxTime(dynamic ts) {
    DateTime dt;
    if (ts is Timestamp) {
      dt = ts.toDate();
    } else if (ts is int) {
      dt = DateTime.fromMillisecondsSinceEpoch(ts);
    } else {
      return '';
    }
    return DateFormat('MMM d, HH:mm').format(dt.toLocal());
  }

  String _formatTxDate(dynamic ts) {
    DateTime dt;
    if (ts is Timestamp) {
      dt = ts.toDate();
    } else if (ts is int) {
      dt = DateTime.fromMillisecondsSinceEpoch(ts);
    } else {
      return '';
    }
    return DateFormat('MMM d').format(dt.toLocal());
  }

  String _formatTxTimeOnly(dynamic ts) {
    DateTime dt;
    if (ts is Timestamp) {
      dt = ts.toDate();
    } else if (ts is int) {
      dt = DateTime.fromMillisecondsSinceEpoch(ts);
    } else {
      return '';
    }
    return DateFormat('HH:mm').format(dt.toLocal());
  }

  // The server has no character name for this living player (e.g. the old,
  // dead name was still saved on this device). Clear it and ask for a new one.
  Future<void> _handleNeedsNewName() async {
    if (!_socketService.needsNewName.value) return;
    _socketService.needsNewName.value = false;
    if (_startingNewLife) return; // the login screen asks for it
    await clearFirebaseDisplayName();
    if (!mounted) return;
    Navigator.pushReplacement(context, MaterialPageRoute(builder: (_) => SetDisplayNameScreen()));
  }

  @override
  void dispose() {
    _socketService.inGame.value = false;
    _socketService.loginStatus.removeListener(_onLoginStatus);
    _socketService.needsNewName.removeListener(_handleNeedsNewName);
    cooldownTimer?.cancel();
    // _socketService.disconnect();
    SocketService().stopGlobalHealingClaimer();
    _socketService.rescueNotifier.removeListener(_showRescueAnimation);
    _socketService.rankUpNotifier.removeListener(_showRankUpAnimation);
    _socketService.statsNotifier.removeListener(_showInnatePower);
    _socketService.loginStatus.removeListener(_showInnatePower);
    _socketService.specialOpResultNotifier.removeListener(_showSpecialOpResult);
    _socketService.specialOpJoinNoticeNotifier.removeListener(_showSpecialOpJoinNotice);
    _socketService.squadCommandNotifier.removeListener(_showSquadCommand);
    _socketService.squadCommandResultNotifier.removeListener(_showSquadCommandResult);
    _socketService.crimeAlertNotifier.removeListener(_showCrimeAlert);
    _socketService.peterSightingNotifier.removeListener(_showPeterSighting);
    _socketService.bigWinNotifier.removeListener(_showBigWin);
    _rescueOverlay?.remove();
    _rankUpOverlay?.remove();
    _crimeAlertOverlay?.remove();
    _sightingsOverlay?.remove();
    _deliverJusticeOverlay?.remove();
    _specialOpResultOverlay?.remove();
    _innatePowerOverlay?.remove();
    _squadCommandOverlay?.remove();
    WidgetsBinding.instance.removeObserver(this);
    _incomeTimer?.cancel();
    _globalIncomeTimer?.cancel();  // Cancel global timer
    _dashboardTimer?.cancel();
    _socketService.deathNotifier.removeListener(_onDeathChanged);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    super.didChangeAppLifecycleState(state);
    if (state == AppLifecycleState.resumed) {
      AudioService().resume();
      SocketService().claimIncome();  // Claim when app resumes
      // The app was left while still loading, or it disconnected in the background
      if (!_playerLoaded || !_socketService.isConnected.value) {
        _socketService.retryLogin();
      }
    } else if (state == AppLifecycleState.paused) {
      AudioService().pause();
      _socketService.socket?.disconnect();  // Force disconnect on background
    }
  }
}

// The developer password dialog. It owns its text controller and disposes it
// only once the dialog is gone (after its closing animation), so the text field
// never uses a disposed controller.
class _DeveloperPasswordDialog extends StatefulWidget {
  const _DeveloperPasswordDialog();

  @override
  State<_DeveloperPasswordDialog> createState() => _DeveloperPasswordDialogState();
}

class _DeveloperPasswordDialogState extends State<_DeveloperPasswordDialog> {
  final TextEditingController _controller = TextEditingController();
  String? _error;
  bool _checking = false;

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (_checking || _controller.text.isEmpty) return;
    setState(() {
      _checking = true;
      _error = null;
    });
    final failure = await SocketService().unlockDevTools(_controller.text);
    if (!mounted) return;
    if (failure == null) {
      Navigator.pop(context, true);
    } else {
      setState(() {
        _checking = false;
        _error = failure;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      backgroundColor: Colors.grey[900],
      title: const Text('Developer Options', style: TextStyle(color: Colors.white)),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          TextField(
            controller: _controller,
            obscureText: true,
            autofocus: true,
            enabled: !_checking,
            style: const TextStyle(color: Colors.white),
            decoration: const InputDecoration(
              labelText: 'Password',
              labelStyle: TextStyle(color: Colors.white70),
            ),
            onSubmitted: (_) => _submit(),
          ),
          if (_error != null) ...[
            const SizedBox(height: 10),
            Text(_error!, style: const TextStyle(color: Colors.redAccent)),
          ],
        ],
      ),
      actions: [
        TextButton(
          onPressed: _checking ? null : () => Navigator.pop(context, false),
          child: const Text('Cancel'),
        ),
        ElevatedButton(
          onPressed: _checking ? null : _submit,
          child: _checking
              ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
              : const Text('Unlock'),
        ),
      ],
    );
  }
}
