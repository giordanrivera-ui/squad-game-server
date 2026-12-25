// legalPage.js
/**
 * What the privacy policy and the terms of use pages share: the look, the
 * developer's name and the contact details.
 *
 * Settings on Render (Environment):
 *   PRIVACY_CONTACT_EMAIL   public address for questions. Without it, the pages
 *                           point to the contact details on Google Play.
 *   PRIVACY_DEVELOPER_NAME  optional: the developer name shown on Google Play.
 */

const MINIMUM_AGE = 13;

const escapeHtml = (text) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function contactHtml() {
  const email = (process.env.PRIVACY_CONTACT_EMAIL || '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return 'Use the developer contact details on the Squad Game page on Google Play.';
  }
  return `Email us at <a href="mailto:${escapeHtml(email)}">${escapeHtml(email)}</a>.`;
}

const developerName = () => escapeHtml((process.env.PRIVACY_DEVELOPER_NAME || '').trim());

const listHtml = (items) => `<ul>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>`;

// `body` is HTML.
function registerLegalPage(app, path, { title, lastUpdated, body }) {
  const page = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
  body { margin: 0; padding: 24px 16px 48px; background: #121212; color: #eee; font: 16px/1.6 system-ui, sans-serif; overflow-wrap: break-word; }
  main { max-width: 680px; margin: 0 auto; }
  h1 { font-size: 28px; line-height: 1.2; margin-bottom: 4px; }
  h2 { font-size: 20px; margin: 32px 0 8px; }
  ul { margin: 8px 0; padding-left: 22px; }
  li { margin-bottom: 6px; }
  a { color: #ffb74d; }
  a:focus-visible { outline: 3px solid #ff9800; outline-offset: 2px; }
  .date { color: #bbb; margin-top: 0; }
</style>
</head>
<body>
<main>
  <h1>${title}</h1>
  <p class="date">Last updated: ${lastUpdated}</p>
${body}
</main>
</body>
</html>`;
  app.get(path, (req, res) => {
    res.set({
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      'X-Content-Type-Options': 'nosniff',
    });
    res.type('html').send(page);
  });
}

module.exports = { MINIMUM_AGE, contactHtml, developerName, listHtml, registerLegalPage };
