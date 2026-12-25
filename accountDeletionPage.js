// accountDeletionPage.js
/**
 * The public web page for deleting an account: https://<your-server>/delete-account
 * This is the link Google Play asks for ("Delete account URL" in Play Console).
 *
 * The page sends the email and password straight to Firebase, never to this server.
 * Firebase answers with a login token, and only that token is sent here.
 */

const express = require('express');
const { AccountError, verifyRecentLogin, deleteAccount, messageFor } = require('./accountDeletion');

// The app's public web key (also in the app, lib/firebase_options.dart). Not a secret.
const FIREBASE_WEB_KEY = 'AIzaSyBORGcBRzeMGsLm30vdSMiAjbFbi30olJE';

const PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Delete your Squad Game account</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; padding: 24px 16px; background: #121212; color: #eee; font: 16px/1.5 system-ui, sans-serif; }
  main { max-width: 480px; margin: 0 auto; }
  h1 { font-size: 26px; line-height: 1.2; }
  h2 { font-size: 18px; margin: 24px 0 4px; }
  ul { margin: 0; padding-left: 20px; }
  form { margin-top: 24px; padding: 20px; background: #212121; border: 1px solid #444; border-radius: 16px; }
  label { display: block; margin-bottom: 14px; }
  input[type=email], input[type=password] { width: 100%; margin-top: 4px; padding: 12px; font-size: 16px; color: #fff; background: #111; border: 1px solid #666; border-radius: 10px; }
  .check { display: flex; gap: 10px; align-items: flex-start; }
  .check input { width: 20px; height: 20px; flex: none; margin-top: 2px; }
  button { width: 100%; min-height: 48px; font-size: 16px; font-weight: bold; border: 0; border-radius: 10px; cursor: pointer; }
  #delete { color: #fff; background: #c62828; }
  #forgot { margin-top: 10px; color: #ffb74d; background: transparent; }
  button:disabled { opacity: .5; cursor: default; }
  :focus-visible { outline: 3px solid #ff9800; outline-offset: 2px; }
  #message { margin: 16px 0 0; }
  a { color: #ffb74d; }
  .error { color: #ef9a9a; }
  .good { color: #a5d6a7; }
</style>
</head>
<body>
<main>
  <h1>Delete your Squad Game account</h1>
  <p>This permanently deletes your account. It can't be undone, and nothing can be restored.</p>
  <p>You can also do this in the app: open your <b>Profile</b> and tap <b>Delete account</b> at the bottom.</p>

  <h2>What is deleted</h2>
  <ul>
    <li>Your login and email address</li>
    <li>Your character, money, items, businesses and progress</li>
    <li>Your profile photo, inbox and transaction history</li>
    <li>The profiles of your dead characters</li>
  </ul>

  <h2>What is kept</h2>
  <ul>
    <li>Your character names, without your email, so nobody else can use them</li>
    <li>Messages you sent, in the inboxes of the players you sent them to</li>
    <li>Reports about you or made by you, without your email</li>
    <li>Mentions of your character name in other players' histories</li>
    <li>Money you put in a squad bank</li>
    <li>Profiles of some older characters that were killed by other players, because they weren't linked to an account</li>
  </ul>
  <p>Read more in our <a href="/privacy-policy">Privacy Policy</a>.</p>

  <form id="form">
    <label>Email
      <input type="email" id="email" autocomplete="username" required>
    </label>
    <label>Password
      <input type="password" id="password" autocomplete="current-password" required>
    </label>
    <label class="check">
      <input type="checkbox" id="sure" required>
      <span>I understand that my account will be permanently deleted.</span>
    </label>
    <button id="delete" type="submit">Delete my account</button>
    <button id="forgot" type="button">Forgot password?</button>
  </form>
  <p id="message" role="status" aria-live="polite"></p>
</main>
<script>
  const $ = id => document.getElementById(id);
  const show = (text, good) => { $('message').textContent = text; $('message').className = good ? 'good' : 'error'; };
  const busy = on => { $('delete').disabled = on; $('forgot').disabled = on; };
  const firebase = async (action, body) => {
    const res = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:' + action + '?key=${FIREBASE_WEB_KEY}', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    const data = await res.json();
    if (res.ok) return data;
    const code = String((data.error && data.error.message) || '');
    if (/PASSWORD|EMAIL_NOT_FOUND|CREDENTIALS|INVALID_EMAIL/.test(code)) throw new Error('Wrong email or password.');
    if (/TOO_MANY/.test(code)) throw new Error('Too many attempts. Wait a few minutes and try again.');
    throw new Error('Something went wrong. Please try again.');
  };
  const fail = err => show(err instanceof TypeError ? 'No connection. Check your internet and try again.' : err.message);

  $('form').addEventListener('submit', async event => {
    event.preventDefault();
    busy(true);
    show('Deleting your account. This can take up to a minute...', true);
    try {
      const login = await firebase('signInWithPassword', {
        email: $('email').value.trim(), password: $('password').value, returnSecureToken: true
      });
      const res = await fetch('/delete-account', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken: login.idToken })
      });
      const result = await res.json();
      if (!result.success) throw new Error(result.message);
      $('form').remove();
      show('Your account has been deleted.', true);
    } catch (err) {
      fail(err);
      busy(false);
    }
  });

  $('forgot').addEventListener('click', async () => {
    const email = $('email').value.trim();
    if (!email) { show('Enter your email first.'); $('email').focus(); return; }
    busy(true);
    try {
      await firebase('sendOobCode', { requestType: 'PASSWORD_RESET', email });
      show('If this email has an account, a link to reset the password is on its way.', true);
    } catch (err) {
      fail(err);
    }
    busy(false);
  });
</script>
</body>
</html>`;

function registerAccountDeletionPage(app, deps) {
  app.get('/delete-account', (req, res) => {
    res.set({
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; "
        + "connect-src 'self' https://identitytoolkit.googleapis.com; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    });
    res.type('html').send(PAGE);
  });

  app.post('/delete-account', express.json({ limit: '10kb' }), async (req, res) => {
    try {
      await deleteAccount(deps, await verifyRecentLogin(req.body?.idToken));
      res.json({ success: true });
    } catch (err) {
      res.status(err instanceof AccountError ? 400 : 500).json({ success: false, message: messageFor(err) });
    }
  });
}

module.exports = { registerAccountDeletionPage };
