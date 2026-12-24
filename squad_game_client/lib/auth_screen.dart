import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:google_fonts/google_fonts.dart';
import 'main.dart';
import 'privacy_policy_link.dart';

// ==================== SETTINGS (adjust these) ====================
const int _minPasswordLength = 6; // Firebase refuses anything shorter
const int _resendWaitSeconds = 30; // between verification emails

// ==================== SHARED LOOK ====================
// Used by the login, sign-up and display name screens. Matches LoadingView.

/// Background, big title, a line under it, and a dark card with [child].
class AuthLayout extends StatelessWidget {
  final String subtitle;
  final Widget child;

  const AuthLayout({super.key, required this.subtitle, required this.child});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.black,
      body: Container(
        width: double.infinity,
        height: double.infinity,
        decoration: const BoxDecoration(
          image: DecorationImage(image: AssetImage('assets/background.jpg'), fit: BoxFit.cover),
        ),
        child: ColoredBox(
          color: Colors.black.withValues(alpha: 0.45),
          child: SafeArea(
            child: Center(
              child: SingleChildScrollView(
                padding: const EdgeInsets.all(20),
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 420),
                  child: Column(
                    children: [
                      FittedBox(
                        fit: BoxFit.scaleDown,
                        child: Text(
                          'SQUAD GAME',
                          style: GoogleFonts.bebasNeue(fontSize: 56, color: Colors.white, letterSpacing: 3),
                        ),
                      ),
                      Text(
                        subtitle,
                        textAlign: TextAlign.center,
                        style: const TextStyle(color: Colors.white70, fontSize: 16),
                      ),
                      const SizedBox(height: 24),
                      Container(
                        width: double.infinity,
                        padding: const EdgeInsets.all(20),
                        decoration: BoxDecoration(
                          color: const Color(0xE6212121),
                          borderRadius: BorderRadius.circular(16),
                          border: Border.all(color: Colors.white24),
                        ),
                        child: child,
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

InputDecoration authInputDecoration(String label, IconData icon, {String? helper, Widget? suffix}) {
  OutlineInputBorder border(Color color, [double width = 1]) => OutlineInputBorder(
        borderRadius: BorderRadius.circular(10),
        borderSide: BorderSide(color: color, width: width),
      );
  return InputDecoration(
    labelText: label,
    labelStyle: const TextStyle(color: Colors.white70),
    floatingLabelStyle: const TextStyle(color: Colors.orange),
    helperText: helper,
    helperMaxLines: 3,
    helperStyle: const TextStyle(color: Colors.white60),
    counterStyle: const TextStyle(color: Colors.white60),
    prefixIcon: Icon(icon, color: Colors.white60),
    suffixIcon: suffix,
    filled: true,
    fillColor: Colors.black45,
    enabledBorder: border(Colors.white30),
    disabledBorder: border(Colors.white12),
    focusedBorder: border(Colors.orange, 2),
  );
}

/// The main orange button. Shows a spinner and can't be tapped while [loading].
class AuthButton extends StatelessWidget {
  final String label;
  final bool loading;
  final VoidCallback onPressed;

  const AuthButton({super.key, required this.label, required this.loading, required this.onPressed});

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      width: double.infinity,
      child: ElevatedButton(
        onPressed: loading ? null : onPressed,
        style: ElevatedButton.styleFrom(
          backgroundColor: Colors.orange,
          foregroundColor: Colors.black87,
          disabledBackgroundColor: Colors.orange.withValues(alpha: 0.35),
          minimumSize: const Size(0, 50),
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
        ),
        child: loading
            ? const SizedBox(
                width: 22,
                height: 22,
                child: CircularProgressIndicator(strokeWidth: 2.5, color: Colors.orange, semanticsLabel: 'Loading'),
              )
            : Text(
                label,
                textAlign: TextAlign.center,
                style: const TextStyle(fontSize: 16, fontWeight: FontWeight.bold),
              ),
      ),
    );
  }
}

/// Red for errors, green for good news.
class AuthMessage extends StatelessWidget {
  final String text;
  final bool isError;

  const AuthMessage(this.text, {super.key, this.isError = true});

  @override
  Widget build(BuildContext context) {
    final color = isError ? const Color(0xFFEF9A9A) : const Color(0xFFA5D6A7);
    return Semantics(
      liveRegion: true,
      child: Padding(
        padding: const EdgeInsets.only(bottom: 16),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Icon(isError ? Icons.error_outline : Icons.check_circle_outline, color: color, size: 20),
            const SizedBox(width: 8),
            Expanded(child: Text(text, style: TextStyle(color: color, fontSize: 14))),
          ],
        ),
      ),
    );
  }
}

// ==================== FIREBASE ====================
/// Everything the login screens ask of Firebase, so tests can replace it.
class AuthService {
  const AuthService();

  FirebaseAuth get _auth => FirebaseAuth.instance;

  /// The email of an account that is logged in but not verified yet, or null.
  String? get unverifiedEmail {
    final user = _auth.currentUser;
    return user == null || user.emailVerified ? null : user.email;
  }

  bool get isVerified => _auth.currentUser?.emailVerified ?? false;

  Future<void> logIn(String email, String password) =>
      _auth.signInWithEmailAndPassword(email: email, password: password);

  Future<void> signUp(String email, String password) =>
      _auth.createUserWithEmailAndPassword(email: email, password: password);

  Future<void> sendVerification() async => _auth.currentUser?.sendEmailVerification();

  /// Asks Firebase again whether the player clicked the link in the email.
  Future<void> refresh() async => _auth.currentUser?.reload();

  Future<void> resetPassword(String email) => _auth.sendPasswordResetEmail(email: email);

  Future<void> logOut() => _auth.signOut();

  /// The screen for a verified player: the game, or choosing a name first.
  Widget nextScreen() {
    final name = _auth.currentUser?.displayName;
    return name == null || name.isEmpty ? SetDisplayNameScreen() : GameScreen();
  }
}

String authErrorText(Object error) {
  final code = error is FirebaseAuthException ? error.code : '';
  return switch (code) {
    'invalid-credential' || 'wrong-password' || 'user-not-found' || 'INVALID_LOGIN_CREDENTIALS' =>
      'Wrong email or password.',
    'invalid-email' => 'That email address is not valid.',
    'email-already-in-use' => 'This email already has an account. Log in instead.',
    'weak-password' => 'That password is too weak. Try a longer one.',
    'user-disabled' => 'This account has been disabled.',
    'too-many-requests' => 'Too many attempts. Wait a few minutes and try again.',
    'network-request-failed' => 'No internet connection. Check it and try again.',
    _ => 'Something went wrong. Please try again.',
  };
}

// ==================== LOGIN / SIGN UP ====================
enum _AuthPage { logIn, signUp, verify }

class AuthScreen extends StatefulWidget {
  final AuthService service;

  const AuthScreen({super.key, this.service = const AuthService()});

  @override
  State<AuthScreen> createState() => _AuthScreenState();
}

class _AuthScreenState extends State<AuthScreen> {
  final _email = TextEditingController();
  final _password = TextEditingController();
  final _confirm = TextEditingController();

  _AuthPage _page = _AuthPage.logIn;
  bool _loading = false;
  bool _showPassword = false;
  String? _message;
  bool _isError = true;
  String _verifyEmail = '';

  Timer? _resendTimer;
  int _resendIn = 0; // seconds until another verification email can be sent

  @override
  void initState() {
    super.initState();
    // The app was closed before the email was verified
    final waiting = widget.service.unverifiedEmail;
    if (waiting != null) {
      _page = _AuthPage.verify;
      _verifyEmail = waiting;
    }
  }

  @override
  void dispose() {
    _resendTimer?.cancel();
    _email.dispose();
    _password.dispose();
    _confirm.dispose();
    super.dispose();
  }

  void _say(String? text, {bool isError = true}) {
    if (!mounted) return;
    setState(() {
      _message = text;
      _isError = isError;
    });
  }

  void _open(_AuthPage page) {
    setState(() {
      _page = page;
      _message = null;
      _confirm.clear();
      _showPassword = false;
    });
  }

  /// Runs one action at a time. The button always comes back afterwards,
  /// whether the action worked or not.
  Future<void> _run(Future<void> Function() action) async {
    if (_loading) return;
    FocusScope.of(context).unfocus();
    setState(() {
      _loading = true;
      _message = null;
    });
    try {
      await action();
    } catch (e) {
      debugPrint('[AUTH] $e');
      _say(authErrorText(e));
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  String? _checkInput({required bool signingUp}) {
    final password = _password.text.trim();
    if (_email.text.trim().isEmpty) return 'Enter your email.';
    if (password.isEmpty) return 'Enter your password.';
    if (!signingUp) return null;
    if (password.length < _minPasswordLength) return 'Your password needs at least $_minPasswordLength characters.';
    if (password != _confirm.text.trim()) return 'The passwords do not match.';
    return null;
  }

  Future<void> _submit() async {
    if (_loading) return;
    final signingUp = _page == _AuthPage.signUp;
    final problem = _checkInput(signingUp: signingUp);
    if (problem != null) return _say(problem);

    final email = _email.text.trim();
    final password = _password.text.trim();
    await _run(() async {
      if (signingUp) {
        await widget.service.signUp(email, password);
        TextInput.finishAutofillContext();
        if (!mounted) return;
        _verifyEmail = email;
        _open(_AuthPage.verify);
        await _sendVerification();
      } else {
        await widget.service.logIn(email, password);
        TextInput.finishAutofillContext();
        if (widget.service.isVerified) return _enterGame();
        if (!mounted) return;
        _verifyEmail = email;
        _open(_AuthPage.verify);
      }
    });
  }

  Future<void> _enterGame() async {
    // At app start, AuthWrapper sees the login too and opens the next screen
    // itself. Then this screen is gone, and must not open it a second time.
    await WidgetsBinding.instance.endOfFrame;
    if (!mounted) return;
    Navigator.pushReplacement(context, MaterialPageRoute(builder: (_) => widget.service.nextScreen()));
  }

  Future<void> _forgotPassword() async {
    final email = _email.text.trim();
    if (email.isEmpty) return _say('Enter your email above first, then tap "Forgot password?" again.');
    await _run(() async {
      try {
        await widget.service.resetPassword(email);
      } on FirebaseAuthException catch (e) {
        // Don't reveal whether an email has an account
        if (e.code != 'user-not-found') rethrow;
      }
      _say('If $email has an account, a link to reset the password is on its way.', isError: false);
    });
  }

  Future<void> _sendVerification() async {
    await widget.service.sendVerification();
    if (!mounted) return;
    _resendTimer?.cancel();
    setState(() => _resendIn = _resendWaitSeconds);
    _resendTimer = Timer.periodic(const Duration(seconds: 1), (timer) {
      setState(() => _resendIn--);
      if (_resendIn <= 0) timer.cancel();
    });
  }

  Future<void> _resend() => _run(() async {
        await _sendVerification();
        _say('Email sent again.', isError: false);
      });

  Future<void> _checkVerified() => _run(() async {
        await widget.service.refresh();
        if (widget.service.isVerified) return _enterGame();
        _say('Your email is not verified yet. Click the link in the email first.');
      });

  Future<void> _backToLogin() => _run(() async {
        await widget.service.logOut();
        if (!mounted) return;
        _resendTimer?.cancel();
        _resendIn = 0;
        _password.clear();
        _open(_AuthPage.logIn);
      });

  // ==================== LAYOUT ====================
  @override
  Widget build(BuildContext context) {
    return AuthLayout(
      subtitle: switch (_page) {
        _AuthPage.logIn => 'Welcome back',
        _AuthPage.signUp => 'Start your criminal career',
        _AuthPage.verify => 'One last step',
      },
      child: _page == _AuthPage.verify ? _verifyCard() : _formCard(),
    );
  }

  Widget _tab(String label, _AuthPage page) {
    final selected = _page == page;
    return Expanded(
      child: Semantics(
        selected: selected,
        button: true,
        child: InkWell(
          onTap: _loading || selected ? null : () => _open(page),
          child: Container(
            constraints: const BoxConstraints(minHeight: 48),
            alignment: Alignment.center,
            decoration: BoxDecoration(
              border: Border(
                bottom: BorderSide(color: selected ? Colors.orange : Colors.white24, width: selected ? 3 : 1),
              ),
            ),
            child: Text(
              label,
              style: TextStyle(
                fontSize: 16,
                fontWeight: FontWeight.bold,
                color: selected ? Colors.orange : Colors.white70,
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _link(String label, VoidCallback? onPressed, {Color color = Colors.orange}) {
    return TextButton(
      onPressed: _loading ? null : onPressed,
      style: TextButton.styleFrom(
        foregroundColor: color,
        disabledForegroundColor: Colors.white54,
        minimumSize: const Size(0, 48),
      ),
      child: Text(label, textAlign: TextAlign.center),
    );
  }

  Widget _formCard() {
    final signingUp = _page == _AuthPage.signUp;
    const inputStyle = TextStyle(color: Colors.white);
    return Material(
      type: MaterialType.transparency,
      child: AutofillGroup(
        child: Column(
          children: [
            Row(children: [_tab('Log in', _AuthPage.logIn), _tab('Sign up', _AuthPage.signUp)]),
            const SizedBox(height: 20),
            TextField(
              controller: _email,
              enabled: !_loading,
              style: inputStyle,
              cursorColor: Colors.orange,
              keyboardType: TextInputType.emailAddress,
              textInputAction: TextInputAction.next,
              autocorrect: false,
              autofillHints: const [AutofillHints.email],
              decoration: authInputDecoration('Email', Icons.mail_outline),
            ),
            const SizedBox(height: 14),
            TextField(
              controller: _password,
              enabled: !_loading,
              style: inputStyle,
              cursorColor: Colors.orange,
              obscureText: !_showPassword,
              textInputAction: signingUp ? TextInputAction.next : TextInputAction.done,
              autofillHints: [signingUp ? AutofillHints.newPassword : AutofillHints.password],
              onSubmitted: signingUp ? null : (_) => _submit(),
              decoration: authInputDecoration(
                'Password',
                Icons.lock_outline,
                helper: signingUp ? 'At least $_minPasswordLength characters' : null,
                suffix: IconButton(
                  tooltip: _showPassword ? 'Hide password' : 'Show password',
                  icon: Icon(_showPassword ? Icons.visibility_off : Icons.visibility, color: Colors.white60),
                  onPressed: () => setState(() => _showPassword = !_showPassword),
                ),
              ),
            ),
            if (signingUp) ...[
              const SizedBox(height: 14),
              TextField(
                controller: _confirm,
                enabled: !_loading,
                style: inputStyle,
                cursorColor: Colors.orange,
                obscureText: !_showPassword,
                textInputAction: TextInputAction.done,
                autofillHints: const [AutofillHints.newPassword],
                onSubmitted: (_) => _submit(),
                decoration: authInputDecoration('Confirm password', Icons.lock_outline),
              ),
            ],
            const SizedBox(height: 20),
            if (_message != null) AuthMessage(_message!, isError: _isError),
            AuthButton(label: signingUp ? 'Create account' : 'Log in', loading: _loading, onPressed: _submit),
            if (!signingUp) ...[
              const SizedBox(height: 4),
              _link('Forgot password?', _forgotPassword),
            ],
            const PrivacyPolicyLink(),
          ],
        ),
      ),
    );
  }

  Widget _verifyCard() {
    return Column(
      children: [
        const Icon(Icons.mark_email_unread_outlined, size: 48, color: Colors.orange),
        const SizedBox(height: 12),
        const Text(
          'Check your email',
          textAlign: TextAlign.center,
          style: TextStyle(color: Colors.white, fontSize: 20, fontWeight: FontWeight.bold),
        ),
        const SizedBox(height: 8),
        Text.rich(
          TextSpan(
            text: 'Click the verification link we sent to ',
            children: [
              TextSpan(
                text: _verifyEmail,
                style: const TextStyle(color: Colors.white, fontWeight: FontWeight.bold),
              ),
              const TextSpan(text: '. Check your spam folder too.'),
            ],
          ),
          textAlign: TextAlign.center,
          style: const TextStyle(color: Colors.white70, fontSize: 15, height: 1.4),
        ),
        const SizedBox(height: 20),
        if (_message != null) AuthMessage(_message!, isError: _isError),
        AuthButton(label: "I've verified my email", loading: _loading, onPressed: _checkVerified),
        const SizedBox(height: 4),
        _link(
          _resendIn > 0 ? 'Send the email again (${_resendIn}s)' : 'Send the email again',
          _resendIn > 0 ? null : _resend,
        ),
        _link('Back to log in', _backToLogin, color: Colors.white70),
      ],
    );
  }
}
