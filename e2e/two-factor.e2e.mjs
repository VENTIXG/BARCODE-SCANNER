/**
 * Two-step sign-in in the warehouse app, in a real browser (in Greek, the default language):
 *   - an administrator turns it on from My account with the key under the QR code, and keeps
 *     the ten recovery codes;
 *   - signs in with a code (no button press needed) and with a recovery code;
 *   - requires it for managers: a manager can do nothing before setting it up, then works;
 *   - turns it off for a manager who lost the phone, from Users.
 *
 *   npm run e2e
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { apiLogin, createUser, launchBrowser, log, testServer } from './lib.mjs';
import { base32Decode, hotp } from '../server/src/lib/totp.ts';

const srv = testServer(Number(process.env.E2E_2FA_PORT ?? 4718));
const BASE = srv.base;
const stepAt = () => Math.floor(Date.now() / 30_000);
/** The code of the next time step: never the one used just before (each works once). */
const codeFor = (secret, offset = 1) => hotp(base32Decode(secret), stepAt() + offset);

let browser;
let adminSecret = '';
let adminRecovery = [];

before(async () => {
  await srv.start();
  const cookie = await apiLogin(BASE, 'admin', 'admin123');
  await createUser(BASE, cookie, { username: 'e2e_manager', fullName: 'Μαρία Υπεύθυνη', role: 'MANAGER', password: 'Manager-pass-123', isActive: true });
  browser = await launchBrowser();
});

after(async () => {
  await browser?.close();
  srv.cleanup();
});

async function newPage() {
  return (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
}

async function passwordStep(page, username, password) {
  await page.goto(`${BASE}/login`);
  await page.fill('input[autocomplete=username]', username);
  await page.fill('input[type=password]', password);
  await page.getByRole('button', { name: 'Σύνδεση' }).click();
}

/** Set-up from the password to the recovery codes; returns the secret and the codes. */
async function setUp(page, password) {
  await page.getByLabel('Ο κωδικός σας (για επιβεβαίωση)').fill(password);
  await page.getByRole('button', { name: 'Συνέχεια' }).click();
  await page.getByRole('img', { name: 'Κωδικός QR για την εφαρμογή επαλήθευσης' }).waitFor();
  const secret = (await page.getByTestId('totp-secret').innerText()).replace(/\s/g, '');
  assert.match(secret, /^[A-Z2-7]{32}$/);
  await page.locator('input[autocomplete=one-time-code]').fill(hotp(base32Decode(secret), stepAt()));
  await page.getByRole('button', { name: 'Ενεργοποίηση', exact: true }).click();
  const list = page.getByTestId('recovery-codes');
  await list.waitFor();
  const codes = await list.locator('li').allInnerTexts();
  assert.equal(codes.length, 10);
  await page.getByRole('button', { name: 'Τους φύλαξα' }).click();
  return { secret, codes };
}

describe('two-step sign-in in the browser', () => {
  it('an administrator turns it on from My account', async () => {
    const page = await newPage();
    await passwordStep(page, 'admin', 'admin123');
    await page.waitForURL(`${BASE}/`);
    await page.goto(`${BASE}/profile`);
    await page.getByRole('button', { name: 'Ενεργοποίηση διπλού ελέγχου' }).click();
    ({ secret: adminSecret, codes: adminRecovery } = await setUp(page, 'admin123'));
    await page.getByText('Απομένουν 10 κωδικοί ανάκτησης.').waitFor();
    log('2FA on for admin');
    await page.context().close();
  });

  it('signing in asks for the code after the password; six digits sign in by themselves', async () => {
    const page = await newPage();
    await passwordStep(page, 'admin', 'admin123');
    await page.getByRole('heading', { name: 'Διπλός έλεγχος σύνδεσης' }).waitFor();
    // A wrong code: an error in Greek, and the field is ready for the next try.
    await page.locator('input[autocomplete=one-time-code]').pressSequentially('000000');
    await page.getByText('Λάθος κωδικός.', { exact: false }).waitFor();
    assert.equal(await page.locator('input[autocomplete=one-time-code]').inputValue(), '');
    await page.locator('input[autocomplete=one-time-code]').pressSequentially(codeFor(adminSecret));
    await page.waitForURL(`${BASE}/`);
    await page.context().close();
  });

  it('a recovery code signs in when the phone is not at hand, once', async () => {
    const page = await newPage();
    await passwordStep(page, 'admin', 'admin123');
    await page.getByRole('button', { name: 'Χάσατε το κινητό; Κωδικός ανάκτησης' }).click();
    await page.getByLabel('Κωδικός ανάκτησης').fill(adminRecovery[0].toUpperCase());
    await page.getByRole('button', { name: 'Επιβεβαίωση' }).click();
    await page.waitForURL(`${BASE}/`);
    await page.goto(`${BASE}/profile`);
    await page.getByText('Απομένουν 9 κωδικοί ανάκτησης.').waitFor();
    await page.context().close();
  });

  it('required for managers: a manager sets it up before anything else', async () => {
    const admin = await newPage();
    // The codes of this half minute were used above (each works once): a recovery code then.
    await passwordStep(admin, 'admin', 'admin123');
    await admin.getByRole('button', { name: 'Χάσατε το κινητό; Κωδικός ανάκτησης' }).click();
    await admin.getByLabel('Κωδικός ανάκτησης').fill(adminRecovery[1]);
    await admin.getByRole('button', { name: 'Επιβεβαίωση' }).click();
    await admin.waitForURL(`${BASE}/`);
    await admin.goto(`${BASE}/settings`);
    await admin.getByLabel('Υποχρεωτικός για').selectOption('managers');
    // The card itself (data-slot, not a styling class: those change with the design).
    const security = admin.locator('[data-slot=card]').filter({ has: admin.getByRole('heading', { name: 'Ασφάλεια', exact: true }) }).last();
    await security.getByRole('button', { name: 'Αποθήκευση' }).click();
    await admin.getByText('Οι ρυθμίσεις αποθηκεύτηκαν').first().waitFor();

    const manager = await newPage();
    await passwordStep(manager, 'e2e_manager', 'Manager-pass-123');
    await manager.getByRole('heading', { name: 'Ρύθμιση διπλού ελέγχου σύνδεσης' }).waitFor();
    // Nothing else opens meanwhile, not even by typing the address.
    await manager.goto(`${BASE}/products`);
    await manager.getByRole('heading', { name: 'Ρύθμιση διπλού ελέγχου σύνδεσης' }).waitFor();
    await setUp(manager, 'Manager-pass-123');
    // Then the page asked for opens.
    await manager.getByRole('heading', { name: 'Προϊόντα', exact: true }).waitFor();
    await manager.context().close();

    // The manager lost the phone: the administrator turns it off from Users.
    await admin.goto(`${BASE}/users`);
    const row = admin.getByRole('row', { name: /e2e_manager/ });
    await row.getByText('2FA').waitFor();
    await row.getByRole('button', { name: 'Επεξεργασία' }).click();
    const dialog = admin.getByRole('dialog').last();
    await dialog.getByRole('button', { name: 'Απενεργοποίηση' }).click();
    await admin.getByRole('dialog').last().getByRole('button', { name: 'Απενεργοποίηση' }).click();
    await admin.getByText('Ο διπλός έλεγχος απενεργοποιήθηκε.', { exact: false }).waitFor();
    await admin.keyboard.press('Escape');
    await row.getByText('2FA').waitFor({ state: 'detached' });

    // Still required for managers: at the next sign-in the set-up comes first again.
    const again = await newPage();
    await passwordStep(again, 'e2e_manager', 'Manager-pass-123');
    await again.getByRole('heading', { name: 'Ρύθμιση διπλού ελέγχου σύνδεσης' }).waitFor();
    await again.context().close();
    await admin.context().close();
  });
});
