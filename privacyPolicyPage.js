// privacyPolicyPage.js
/**
 * The public privacy policy: https://<your-server>/privacy-policy
 * Google Play needs this link in Play Console, and the app links to it from the
 * login screen and the Profile tab.
 *
 * The policy must match what the game really does. If you collect something new,
 * add a new service, or change how ads work, update the text AND the date below
 * (and the Data safety form in Play Console).
 * The look, the contact email and the developer name are in legalPage.js.
 */

const { MINIMUM_AGE, contactHtml, developerName, registerLegalPage } = require('./legalPage');

const LAST_UPDATED = '25 December 2026';

const buildBody = () => {
  const developer = developerName();
  return `
  <p>This policy explains what data the online game Squad Game${developer ? `, made by ${developer},` : ''} collects, why, who receives it and how you can delete it. "We" means the developer of Squad Game.</p>

  <h2>What we collect</h2>
  <ul>
    <li><b>Account:</b> your email address, a user ID and your password. Google Firebase handles your password; we can't see it. We also save when you agreed to our <a href="/terms">Terms of Use</a>.</li>
    <li><b>Profile:</b> your character name and, if you add one, a profile photo. The photo is stored as you upload it, including any details saved inside the file, such as where it was taken.</li>
    <li><b>Game activity:</b> your progress, items, money, history and other actions in the game. All money in Squad Game is game money.</li>
    <li><b>Messages:</b> private messages are saved in the inboxes of the sender and the receiver. Public chat is sent to the players who are online. Our server only remembers the latest messages for a short time, so they can be checked if someone reports them.</li>
    <li><b>Reports and blocks:</b> if you report a player, we save the report with both players' names and email addresses, the reported player's photo and recent messages. For a private chat, that includes the latest messages between the two of you. We also save which players you blocked. Other players can't see who reported or blocked them.</li>
    <li><b>Notifications:</b> a code that lets us send notifications to your device.</li>
    <li><b>Rewarded ads:</b> which ad rewards you claimed and when, so they can't be claimed twice.</li>
    <li><b>Technical data:</b> your IP address and basic connection and device details, which are sent whenever you use the app, and server logs, which can include your email address and character name.</li>
  </ul>
  <p>We don't ask for your contacts, precise location, microphone or camera. The app only gets the photo you choose.</p>

  <h2>Why we use it</h2>
  <ul>
    <li>To run the game, save your progress and let you log in</li>
    <li>To let players find, message and play with each other</li>
    <li>To send notifications, if you allow them</li>
    <li>To show ads and give you their rewards</li>
    <li>To fix problems and stop cheating and abuse</li>
  </ul>
  <p>Where the law asks for a legal reason, ours are: providing the game you signed up for, our interest in keeping it safe and working, and your permission for notifications.</p>

  <h2>What other players can see</h2>
  <p>Your profile is public inside the game. Other players can see details such as your character name, photo, rank, power, equipment, squad and whether you are online. You can hide your equipped weapon and armor in your profile.</p>
  <p>Private messages are not end-to-end encrypted. Please don't share passwords, addresses or other sensitive information in the game.</p>

  <h2>Ads</h2>
  <p>Ads are provided by Google AdMob. To show ads, measure them and prevent fraud, Google automatically collects your IP address (which can show your approximate location), your device's advertising ID and other device identifiers, how you interact with the app and ads, and technical information such as crashes and performance.</p>
  <ul>
    <li><a href="https://policies.google.com/technologies/partner-sites">How Google uses data from apps that use its services</a></li>
    <li>You can reset or delete your advertising ID in your device's settings, usually under Privacy &gt; Ads.</li>
  </ul>

  <h2>Who receives your data</h2>
  <p>We don't sell your data for money. It is handled by the companies that help us run the game:</p>
  <ul>
    <li><b>Google</b> (Firebase, AdMob and Google Fonts): login, database, photo storage, notifications, app security, ads and fonts. See <a href="https://policies.google.com/privacy">Google's Privacy Policy</a>.</li>
    <li><b>Render:</b> runs our game server. See <a href="https://render.com/privacy">Render's Privacy Policy</a>.</li>
    <li><b>Our Redis database provider:</b> temporarily stores business income data, linked to your email address.</li>
  </ul>
  <p>We may also share data when the law requires it. These companies may process data in other countries, including the United States.</p>

  <h2>How we protect it</h2>
  <p>Data is encrypted while it travels between the app and our services. Players must confirm their email address before they can play. No online service can promise perfect security.</p>

  <h2>How long we keep it</h2>
  <p>We keep your data until you delete your account. Server logs and our providers' backup copies can last for a limited time after that.</p>

  <h2>Deleting your account</h2>
  <p>You can delete your account in the app, at the bottom of your Profile, or on our <a href="/delete-account">account deletion page</a>. This permanently deletes your login, character, progress, photo, inbox and transaction history. We keep:</p>
  <ul>
    <li>Your character names, without your email, so nobody else can use them</li>
    <li>Messages you sent, in the inboxes of the players you sent them to</li>
    <li>Reports about you or made by you, without your email</li>
    <li>Mentions of your character name in other players' histories</li>
    <li>Money you put in a squad bank</li>
    <li>Profiles of some older characters that were killed by other players, because they weren't linked to an account. Contact us with the character name to have one removed.</li>
  </ul>

  <h2>Your rights</h2>
  <p>Depending on where you live, you may have the right to see, correct, receive or delete your data, or to object to how it is used. Contact us to use these rights. You can also complain to your local data protection authority. You can turn off notifications in your device's settings at any time.</p>

  <h2>Children</h2>
  <p>Squad Game is not meant for children under ${MINIMUM_AGE}, and we don't knowingly collect their data. If you think a child has given us data, contact us and we will delete it.</p>

  <h2>Changes</h2>
  <p>If this policy changes, we will update this page and the date at the top.</p>

  <h2>Contact</h2>
  <p>For questions about your privacy or your data: ${contactHtml()}</p>`;
};

function registerPrivacyPolicyPage(app) {
  registerLegalPage(app, '/privacy-policy', { title: 'Squad Game Privacy Policy', lastUpdated: LAST_UPDATED, body: buildBody() });
}

module.exports = { registerPrivacyPolicyPage };
