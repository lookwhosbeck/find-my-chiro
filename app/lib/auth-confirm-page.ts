import { safeNextPath } from './signup-pending';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <style>
    body { margin: 0; font-family: Georgia, "Times New Roman", serif; background: #f6f4ef; color: #1c1915; }
    main { max-width: 28rem; margin: 0 auto; padding: 3.5rem 1.25rem; }
    h1 { font-size: 1.75rem; font-weight: 500; line-height: 1.2; margin: 0 0 0.75rem; }
    p { font-family: system-ui, sans-serif; font-size: 0.95rem; line-height: 1.5; margin: 0 0 1rem; }
    button, .link {
      font-family: system-ui, sans-serif;
      display: inline-flex; align-items: center; justify-content: center;
      min-height: 2.75rem; padding: 0 1.1rem; border-radius: 999px;
      background: #1c1915; color: #fff; border: 0; font-size: 0.95rem; cursor: pointer;
      text-decoration: none;
    }
    .ghost { background: transparent; color: #1c1915; border: 1px solid #cfc8bc; margin-top: 0.75rem; }
    form { display: flex; flex-direction: column; align-items: flex-start; gap: 0.75rem; }
    input[type="email"] { font-family: system-ui, sans-serif; width: 100%; box-sizing: border-box; min-height: 2.75rem; border-radius: 0.6rem; border: 1px solid #cfc8bc; padding: 0 0.8rem; font-size: 1rem; }
    .note { color: #5c564c; }
  </style>
</head>
<body>
  <main>${body}</main>
</body>
</html>`;
}

export function renderConfirmInterstitial(args: {
  tokenHash: string;
  type: string;
  nextPath: string;
  ticket: string;
}): string {
  const next = safeNextPath(args.nextPath);
  return page(
    'Verify my email',
    `<h1>Verify my email</h1>
    <p>Email apps sometimes open links before you do. Tap the button to confirm this address and open your Movyn account.</p>
    <form method="post" action="/auth/confirm">
      <input type="hidden" name="token_hash" value="${escapeHtml(args.tokenHash)}" />
      <input type="hidden" name="type" value="${escapeHtml(args.type)}" />
      <input type="hidden" name="next" value="${escapeHtml(next)}" />
      <input type="hidden" name="ticket" value="${escapeHtml(args.ticket)}" />
      <button type="submit">Verify my email</button>
    </form>
    <p class="note">Already confirmed? <a href="/signin">Sign in</a>.</p>`,
  );
}

export function renderConfirmRecovery(message: string): string {
  return page(
    'Confirmation link',
    `<h1>This link did not confirm the email</h1>
    <p>${escapeHtml(message)}</p>
    <form method="post" action="/api/auth/resend-confirmation">
      <label for="email">Email</label>
      <input id="email" name="email" type="email" autocomplete="email" required placeholder="you@example.com" />
      <button type="submit">Send a new confirmation email</button>
    </form>
    <a class="link ghost" href="/signin">Back to sign in</a>`,
  );
}

export function renderResendResult(message: string): string {
  return page(
    'Confirmation email',
    `<h1>Check your inbox</h1>
    <p>${escapeHtml(message)}</p>
    <a class="link" href="/signin">Back to sign in</a>`,
  );
}
