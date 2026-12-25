// termsOfUse.js
/**
 * The terms of use: https://<your-server>/terms
 * Players must agree before the server lets them into the game. Google Play requires
 * this in apps where players can chat or upload photos.
 *
 * Changed something important? Update the text and LAST_UPDATED, and raise
 * TERMS_VERSION by 1. Every player then has to agree again at their next login.
 *
 * Who agreed is saved in the "acceptedTerms" collection, one document per account.
 */

const { MINIMUM_AGE, contactHtml, developerName, listHtml, registerLegalPage } = require('./legalPage');

const TERMS_VERSION = 1;
const LAST_UPDATED = '25 December 2026';

// Shown in the app above the "I agree" button.
const SUMMARY = [
  `You must be at least ${MINIMUM_AGE} years old.`,
  'No harassment, hate speech or real threats.',
  'No sexual content, and nothing illegal.',
  'No spam, scams or sharing private information.',
  'No cheating, modified apps or selling accounts.',
  'Players who break the rules can lose their account.',
];

const FORBIDDEN_CONTENT = [
  'Harassment, bullying or stalking',
  'Hate speech, or attacks on people for things such as race, ethnicity, religion, disability, gender, age or sexual orientation',
  'Threats against real people, or encouraging violence, self-harm or terrorism',
  'Sexual content of any kind. Anything that sexualises or endangers children is reported to the authorities',
  'Graphic or shocking photos',
  'Illegal goods or activities in the real world',
  'Spam, advertising, scams or harmful links',
  "Someone's private information, such as their address, phone number or photo without permission",
  'Pretending to be someone else, or using content you have no right to use',
];

const FORBIDDEN_PLAY = [
  'Cheat, or use bots, scripts or a modified app',
  'Use bugs to gain an advantage instead of telling us about them',
  'Attack or overload the game, or try to get into data or accounts that are not yours',
  'Buy, sell or trade accounts, game money or items for real money',
  'Use a new account to get around a ban',
];

const buildBody = () => {
  const developer = developerName();
  return `
  <p>These terms are the rules for playing Squad Game${developer ? `, made by ${developer}` : ''}. "We" means the developer of Squad Game. You must agree to them before you can play. If you don't agree, please don't use the game.</p>

  <h2>Who can play</h2>
  <p>You must be at least ${MINIMUM_AGE} years old. If you are not an adult where you live, a parent or guardian must agree to these terms for you.</p>

  <h2>Your account</h2>
  <p>Keep your password secret and use your own email address. You are responsible for what happens on your account. You can <a href="/delete-account">delete your account</a> at any time.</p>

  <h2>What you write and upload</h2>
  <p>Squad Game is about crime, so attacking, robbing and placing bounties on other characters is part of the game. That never makes it okay to mistreat the real people behind them. The following is not allowed in chat, private messages, character names, squad names, photos or anywhere else in the game:</p>
  ${listHtml(FORBIDDEN_CONTENT)}
  <p>What you write and upload stays yours. You allow us to store it and show it to other players, as needed to run the game and keep it safe.</p>

  <h2>Fair play</h2>
  <p>You may not:</p>
  ${listHtml(FORBIDDEN_PLAY)}

  <h2>Reporting and blocking</h2>
  <p>You can report or block a player from the chat, the list of online players and their profile. We review reports and act on content and players that break these rules.</p>

  <h2>If you break the rules</h2>
  <p>We can remove content, take away things gained by cheating, and suspend or close your account. For serious cases we can do this without a warning. If you think we made a mistake, contact us.</p>

  <h2>Game money and items</h2>
  <p>Money, items, businesses and everything else in Squad Game exist only in the game. They have no real value and can't be exchanged for real money or prizes, and that includes blackjack winnings. Your character can die, and you can lose items and progress as a normal part of the game.</p>

  <h2>Ads</h2>
  <p>The game shows ads, and some of them give a reward. We are not responsible for the products or websites of advertisers.</p>

  <h2>Changes to the game</h2>
  <p>We can change, balance, pause or end the game or parts of it. Items, prices and progress can change because of this.</p>

  <h2>Our responsibility</h2>
  <p>We provide the game as it is and can't promise that it always works, has no mistakes or never loses data. As far as the law allows, we are not responsible for losses caused by using the game or by what other players do. Nothing in these terms takes away rights that the law gives you, including your rights as a consumer.</p>

  <h2>Your privacy</h2>
  <p>Our <a href="/privacy-policy">Privacy Policy</a> explains what data we collect and why.</p>

  <h2>Changes to these terms</h2>
  <p>If we change something important, the game asks you to agree again before you can continue playing.</p>

  <h2>Contact</h2>
  <p>For questions about these terms: ${contactHtml()}</p>`;
};

function registerTermsPage(app) {
  registerLegalPage(app, '/terms', { title: 'Squad Game Terms of Use', lastUpdated: LAST_UPDATED, body: buildBody() });
}

// ==================== AGREEING ====================
const termsRef = (db, email) => db.collection('acceptedTerms').doc(email);

// `answer` is the version the player just agreed to in the app, if any.
// Returns null if they may play, otherwise what the app has to show them.
async function getTermsToAccept(db, email, answer) {
  if (answer === TERMS_VERSION) return null;
  const doc = await termsRef(db, email).get();
  if (doc.exists && doc.data().version === TERMS_VERSION) return null;
  return { version: TERMS_VERSION, summary: SUMMARY, changed: doc.exists };
}

async function saveAcceptedTerms(db, email, answer) {
  if (answer !== TERMS_VERSION) return;
  await termsRef(db, email).set({ version: TERMS_VERSION, acceptedAt: new Date().toISOString() });
}

const forgetAcceptedTerms = (db, email) => termsRef(db, email).delete();

module.exports = { registerTermsPage, getTermsToAccept, saveAcceptedTerms, forgetAcceptedTerms };
