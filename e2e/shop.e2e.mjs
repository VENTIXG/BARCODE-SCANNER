/**
 * The e-shop in a real browser, with the real warehouse server and the real shop server:
 * a product made in the warehouse is edited, illustrated and published in the shop's admin,
 * bought by a customer in the storefront (cash on delivery), dispatched by the warehouse and
 * shipped by the staff, with the customer's e-mails going out through a mail server set in the
 * admin (a local one). Needs `npm run build -w server`, `npm run shop:build`.
 * SHOTS=<folder> keeps screenshots.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT, apiLogin, launchBrowser, log, testServer, uiLogin, until } from './lib.mjs';
import { fakeSmtp } from '../shop/tests/fakeSmtp.ts';
import { base32Decode, hotp } from '../shop/src/lib/totp.ts';

const SHOP_PORT = 4731;
const SHOP = `http://127.0.0.1:${SHOP_PORT}`;
const shots = process.env.SHOTS;
const shot = async (page, name) => shots && (await page.screenshot({ path: path.join(shots, `${name}.png`), fullPage: true }));

function shopServer() {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'shop-e2e-'));
  const child = spawn(process.execPath, ['shop/dist/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      SHOP_PORT: String(SHOP_PORT),
      SHOP_DATA_DIR: data,
      SHOP_JWT_SECRET: crypto.randomBytes(24).toString('hex'),
      SHOP_ADMIN_EMAIL: 'owner@example.com',
      SHOP_ADMIN_PASSWORD: 'Owner-Passw0rd',
      SHOP_DATABASE_URL: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', (d) => process.env.E2E_VERBOSE && process.stderr.write(d));
  return { child };
}

test('warehouse product → admin → storefront order → warehouse dispatch → shipped', async () => {
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const shop = shopServer();
  const mail = await fakeSmtp({ auth: { user: 'shop@atelier.test', pass: 'mail-pass-123' } });
  const mailTo = async (subject, label) => {
    await until(async () => mail.received.some((m) => m.subject === subject), label, 20000);
    return mail.received.find((m) => m.subject === subject);
  };
  await until(async () => (await fetch(`${SHOP}/health`).catch(() => null))?.ok, 'shop health', 30000);
  // The connection is made through the two screens below, not through the environment.
  process.env.SHOP_SYNC_INTERVAL = '2';
  const wh = testServer(4732);
  await wh.start();
  const browser = await launchBrowser();
  try {
    // The warehouse: a product with spaces in its SKU and a leading-zero barcode.
    const cookie = await apiLogin(wh.base, 'admin', process.env.ADMIN_PASSWORD ?? 'admin123');
    const created = await fetch(`${wh.base}/api/products`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ sku: 'E2E 100', barcode: '0012345678905', name: 'Μάλλινο πουλόβερ', purchasePrice: 18, sellingPrice: 59.9, initialQuantity: 3 }),
    });
    assert.equal(created.status, 201);
    const whId = (await created.json()).data.id;

    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    // ---- Admin ----
    await page.goto(`${SHOP}/admin/`);
    await page.getByLabel('E-mail').fill('owner@example.com');
    await page.getByLabel('Κωδικός').fill('Owner-Passw0rd');
    await page.getByRole('button', { name: 'Σύνδεση' }).click();
    await page.getByRole('heading', { name: 'Πίνακας' }).waitFor();

    // ---- Connecting: a key made in the shop's admin, entered in the warehouse's Settings ----
    await page.getByRole('link', { name: 'Συγχρονισμός αποθήκης' }).click();
    await page.getByLabel('Όνομα κλειδιού').fill('Κεντρική αποθήκη');
    await page.getByRole('button', { name: 'Νέο κλειδί' }).click();
    const dialog = page.getByRole('dialog');
    const shopAddress = await dialog.getByLabel('Διεύθυνση e-shop').inputValue();
    const keyId = await dialog.getByLabel('Κωδικός κλειδιού').inputValue();
    const secret = await dialog.getByLabel('Μυστικό').inputValue();
    assert.equal(shopAddress, SHOP);
    await shot(page, '00-admin-key');
    await dialog.getByRole('button', { name: 'Το αντέγραψα' }).click();
    const whPage = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await uiLogin(whPage, wh.base, 'admin', process.env.ADMIN_PASSWORD ?? 'admin123');
    await whPage.goto(`${wh.base}/settings`);
    await whPage.getByLabel('Διεύθυνση e-shop').fill(shopAddress);
    await whPage.getByLabel('Κωδικός κλειδιού').fill(keyId);
    await whPage.getByLabel('Μυστικό').fill(secret);
    await whPage.getByRole('button', { name: 'Έλεγχος σύνδεσης' }).click();
    await whPage.getByText(/Η σύνδεση λειτουργεί/).waitFor();
    await whPage.getByRole('button', { name: 'Σύνδεση', exact: true }).click();
    await whPage.getByText('Το e-shop συνδέθηκε. Τα προϊόντα στέλνονται.').waitFor();
    await whPage.getByText('Συνδεδεμένο', { exact: true }).first().waitFor();
    await shot(whPage, '00-warehouse-settings');
    await whPage.close();

    await page.getByRole('link', { name: 'Προϊόντα' }).first().click();
    // Arrives from the warehouse within seconds.
    await until(async () => {
      await page.reload();
      return (await page.getByRole('link', { name: 'Μάλλινο πουλόβερ' }).count()) > 0;
    }, 'product in admin', 20000);
    await shot(page, '01-admin-products');
    await page.getByRole('link', { name: 'Μάλλινο πουλόβερ' }).click();
    await page.getByLabel('Τίτλος', { exact: false }).first().fill('Πουλόβερ μάλλινο, ανθρακί');
    await page.getByLabel('Σύντομη περιγραφή').fill('Ζεστό πλεκτό από 100% μαλλί.');
    await page.getByRole('button', { name: 'Αποθήκευση' }).click();
    await page.getByText('Αποθηκεύτηκε').waitFor();
    // An image: a real PNG made by the browser.
    const png = await page.evaluate(async () => {
      const c = document.createElement('canvas');
      c.width = 400;
      c.height = 500;
      const g = c.getContext('2d');
      g.fillStyle = '#4a4f55';
      g.fillRect(0, 0, 400, 500);
      return Array.from(new Uint8Array(await (await new Promise((r) => c.toBlob(r, 'image/png'))).arrayBuffer()));
    });
    await page.locator('input[type=file]').setInputFiles({ name: 'sweater.png', mimeType: 'image/png', buffer: Buffer.from(png) });
    await page.locator('img[src^="/api/admin/images/"]').waitFor();
    await page.getByRole('button', { name: 'Δημοσίευση' }).click();
    await page.getByText('Δημοσιευμένο').first().waitFor();
    await shot(page, '02-admin-product');

    // Shipping method and payment settings; open the store.
    await page.goto(`${SHOP}/admin/commerce`);
    await page.getByRole('button', { name: 'Νέος τρόπος' }).click();
    await page.getByLabel('Όνομα').fill('Courier 1-3 ημέρες');
    await page.getByLabel('Κωδικός').fill('courier');
    await page.getByLabel('Κόστος €').fill('3,50');
    await page.getByLabel('Δωρεάν από €').fill('50');
    await page.getByLabel('Χρέωση αντικαταβολής €').fill('2');
    await page.getByRole('dialog').getByRole('button', { name: 'Αποθήκευση' }).click();
    await page.getByRole('cell', { name: /Courier 1-3/ }).waitFor();
    await page.goto(`${SHOP}/admin/settings`);
    await page.getByLabel('Όνομα καταστήματος').fill('Atelier Test');
    await page.getByLabel('E-mail καταστήματος').fill('info@atelier.test');
    await page.getByLabel('Δημόσια διεύθυνση καταστήματος').fill(SHOP);
    await page.getByLabel('Δημόσια σελίδα').selectOption('open');
    await page.getByLabel('Όροι χρήσης').fill('Όροι χρήσης του καταστήματος.');
    await page.getByRole('button', { name: 'Αποθήκευση', exact: true }).click();
    await page.getByText('Αποθηκεύτηκε').waitFor();

    // E-mail: the mail server is checked before it is saved, then a test message is sent.
    await page.getByLabel('Διακομιστής (SMTP server)').fill('127.0.0.1');
    await page.getByLabel('Ασφάλεια').selectOption('none');
    await page.getByLabel('Θύρα').fill(String(mail.port));
    await page.getByLabel('Όνομα χρήστη').fill('shop@atelier.test');
    await page.getByLabel('Κωδικός').fill('wrong-password');
    await page.getByLabel('Διεύθυνση αποστολέα').fill('shop@atelier.test');
    await page.getByRole('button', { name: 'Έλεγχος σύνδεσης & αποθήκευση' }).click();
    await page.getByText('Ο mail server δεν δέχτηκε το όνομα χρήστη ή τον κωδικό.', { exact: false }).waitFor();
    await page.getByLabel('Κωδικός').fill('mail-pass-123');
    await page.getByRole('button', { name: 'Έλεγχος σύνδεσης & αποθήκευση' }).click();
    await page.getByText('Ο mail server δέχτηκε τη σύνδεση. Τα e-mail στέλνονται από τώρα.').waitFor();
    await page.getByText('ενεργή', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Αποστολή δοκιμαστικού' }).click();
    await page.getByText('Στάλθηκε στο info@atelier.test', { exact: false }).waitFor();
    const testMail = await mailTo('Δοκιμαστικό μήνυμα από Atelier Test', 'test e-mail');
    assert.deepEqual(testMail.to, ['info@atelier.test']);
    await shot(page, '09-admin-email');

    // Backups: one made now, listed, and downloaded.
    await page.getByRole('button', { name: 'Αντίγραφο τώρα' }).click();
    await page.getByText('Έτοιμο:', { exact: false }).waitFor();
    const download = page.waitForEvent('download');
    await page.getByRole('link', { name: 'Λήψη' }).first().click();
    assert.match((await download).suggestedFilename(), /^eshop_\d{4}-\d{2}-\d{2}_\d{6}_manual\.jsonl\.gz$/);
    await shot(page, '11-admin-backups');

    // Two-step sign-in: set up from the account (QR code), then sign out and in with a code.
    await page.getByRole('button', { name: 'Λογαριασμός' }).click();
    const account = page.getByRole('dialog');
    await account.getByRole('button', { name: 'Ενεργοποίηση' }).click();
    await account.getByLabel('Ο κωδικός σας (για επιβεβαίωση)').fill('Owner-Passw0rd');
    await account.getByRole('button', { name: 'Συνέχεια' }).click();
    await account.getByAltText('Κωδικός QR για την εφαρμογή επαλήθευσης').waitFor();
    const totpSecret = (await account.locator('.font-mono.break-all').textContent()).replace(/\s/g, '');
    const step = Math.floor(Date.now() / 30_000);
    await account.getByLabel('Κωδικός από την εφαρμογή').fill(hotp(base32Decode(totpSecret), step));
    await account.getByRole('button', { name: 'Ενεργοποίηση' }).click();
    await account.getByText('Δεν θα ξαναεμφανιστούν', { exact: false }).waitFor();
    assert.equal(await account.locator('ol li').count(), 10);
    await shot(page, '12-admin-two-factor');
    await account.getByRole('button', { name: 'Τους φύλαξα' }).click();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Αποσύνδεση' }).click();
    await page.getByRole('heading', { name: 'Σύνδεση στη διαχείριση' }).waitFor();
    await page.getByLabel('E-mail').fill('owner@example.com');
    await page.getByLabel('Κωδικός').fill('Owner-Passw0rd');
    await page.getByRole('button', { name: 'Σύνδεση' }).click();
    await page.getByLabel('Κωδικός 6 ψηφίων').fill(hotp(base32Decode(totpSecret), step + 1));
    await page.getByRole('button', { name: 'Σύνδεση', exact: true }).click();
    await page.getByRole('heading', { name: 'Πίνακας' }).waitFor();

    // Import center: a CSV with a description for this product and a product the warehouse lacks.
    await page.goto(`${SHOP}/admin/imports`);
    const csv = 'Κωδικός;Περιγραφή;Μάρκα;Ποσότητα;Τιμή Πώλησης\nE2E 100;Πλεκτό από μαλλί μερινό.;Atelier;;\nNEW 200;Νέο;Atelier;5;39,90\n';
    await page.locator('input[type=file]').setInputFiles({ name: 'περιεχόμενο.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
    await page.getByText('2 γραμμές').waitFor();
    await page.getByRole('button', { name: 'Προεπισκόπηση' }).click();
    await page.getByText('1 νέα για την αποθήκη').waitFor();
    await page.getByRole('button', { name: 'Εφαρμογή' }).click();
    await page.getByText(/Ενημερώθηκαν 1 προϊόντα/).waitFor();
    await page.getByRole('cell', { name: 'NEW 200' }).waitFor();
    await page.getByRole('button', { name: 'Excel για την αποθήκη' }).waitFor();
    await shot(page, '08-admin-imports');

    // ---- Storefront (a different browser context: a customer) ----
    const customer = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true });
    const store = await customer.newPage();
    await store.goto(SHOP);
    await store.getByRole('heading', { name: 'Νέα προϊόντα' }).waitFor();
    await store.getByRole('link', { name: /Πουλόβερ μάλλινο/ }).first().click();
    // The product page's own heading (h1): the home page's product card has the same name (h3),
    // so a heading without its level is found before the product page has even opened.
    await store.waitForURL(/\/p\/[^/]+$/);
    await store.getByRole('heading', { level: 1, name: 'Πουλόβερ μάλλινο, ανθρακί' }).waitFor();
    assert.match(await store.title(), /Πουλόβερ μάλλινο, ανθρακί/);
    // Server-rendered SEO: structured data with price and availability.
    const html = await (await fetch(store.url())).text();
    assert.match(html, /"@type":"Product".*"price":"59.90".*InStock/);
    assert.doesNotMatch(html, /18\.00|purchase/i);
    await shot(store, '03-store-product');
    // A favourite: the heart, then the favourites page (kept in this browser).
    await store.getByRole('button', { name: 'Προσθήκη στα αγαπημένα: Πουλόβερ μάλλινο, ανθρακί' }).first().click();
    await store.getByRole('button', { name: 'Αφαίρεση από τα αγαπημένα: Πουλόβερ μάλλινο, ανθρακί' }).first().waitFor();
    await store.goto(`${SHOP}/wishlist`);
    await store.getByRole('heading', { level: 1, name: 'Αγαπημένα' }).waitFor();
    await store.getByRole('link', { name: 'Πουλόβερ μάλλινο, ανθρακί' }).first().click();
    await store.waitForURL(/\/p\/[^/]+$/);
    await store.getByRole('heading', { level: 1, name: 'Πουλόβερ μάλλινο, ανθρακί' }).waitFor();
    await store.getByRole('button', { name: 'Περισσότερα' }).click();
    await store.getByRole('button', { name: 'Προσθήκη στο καλάθι' }).click();
    await store.getByText('Προστέθηκε στο καλάθι').waitFor();
    await store.goto(`${SHOP}/cart`);
    await store.getByText('119,80 €').first().waitFor();
    await store.getByRole('button', { name: 'Ολοκλήρωση αγοράς' }).click();
    await store.getByLabel('E-mail').fill('maria@example.com');
    await store.getByLabel('Κινητό').fill('6900000000');
    await store.getByLabel('Ονοματεπώνυμο').fill('Μαρία Παπαδοπούλου');
    await store.getByLabel('Οδός και αριθμός').fill('Ερμού 10');
    await store.getByLabel('Πόλη').fill('Αθήνα');
    await store.getByLabel('Τ.Κ.').fill('10563');
    await store.getByLabel('Αντικαταβολή').check();
    // 2 × 59.90 = 119.80, free shipping over 50, + 2.00 cash on delivery
    await store.getByText('121,80 €').first().waitFor();
    await store.getByRole('checkbox', { name: /Αποδέχομαι/ }).check();
    await shot(store, '04-store-checkout');
    await store.getByRole('button', { name: 'Υποβολή παραγγελίας' }).click();
    await store.getByText('Λάβαμε την παραγγελία σας').waitFor();
    const number = (await store.getByRole('heading', { name: /Παραγγελία/ }).textContent()).replace('Παραγγελία ', '').trim();
    await shot(store, '05-store-order');
    log('order', number);

    // Customers read Greek, also when something is wrong.
    const signIn = await customer.newPage();
    await signIn.goto(`${SHOP}/account`);
    await signIn.getByLabel('E-mail').fill('maria@example.com');
    await signIn.getByLabel('Κωδικός').fill('wrong-password-1');
    await signIn.getByRole('button', { name: 'Σύνδεση', exact: true }).click();
    await signIn.getByRole('alert').getByText('Λάθος e-mail ή κωδικός.').waitFor();
    await signIn.close();

    // The order e-mail reaches the customer within seconds; its link opens the order.
    const received = await mailTo(`Λάβαμε την παραγγελία σας ${number}`, 'order e-mail');
    assert.deepEqual(received.to, ['maria@example.com']);
    assert.match(received.headers.from, /Atelier Test/);
    const link = /https?:\/\/\S+\/order\/\S+/.exec(received.text)?.[0];
    assert.ok(link?.startsWith(`${SHOP}/order/${number}?token=`), received.text);
    const fromMail = await customer.newPage();
    await fromMail.goto(link);
    await fromMail.getByText('121,80 €').first().waitFor();
    await fromMail.close();

    // ---- The warehouse makes the dispatch document by itself ----
    await until(async () => {
      const p = await (await fetch(`${wh.base}/api/products/${whId}`, { headers: { cookie } })).json();
      return p.data.quantity === 1;
    }, 'warehouse dispatch', 20000);

    // ---- Admin: the order, shipped ----
    await page.goto(`${SHOP}/admin/orders`);
    await page.getByRole('link', { name: number }).click();
    await until(async () => {
      await page.reload();
      return (await page.getByText('Βγήκε από την αποθήκη').count()) > 0;
    }, 'stock committed', 20000);
    await page.getByRole('button', { name: 'Αποστολή' }).click();
    await page.getByLabel('Courier').fill('ACS');
    await page.getByLabel('Αριθμός αποστολής').fill('ACS-998877');
    await page.getByRole('dialog').getByRole('button', { name: 'Καταχώρηση' }).click();
    await page.getByText('Απεστάλη').first().waitFor();
    await shot(page, '06-admin-order');
    const shipped = await mailTo(`Η παραγγελία ${number} στάλθηκε`, 'shipping e-mail');
    assert.match(shipped.text, /ACS-998877/);
    await page.goto(`${SHOP}/admin/messages`);
    await page.getByText(`Η παραγγελία ${number} στάλθηκε`, { exact: true }).waitFor();
    assert.equal(await page.getByText('δεν στάλθηκε', { exact: true }).count(), 0);
    await shot(page, '10-admin-messages');

    // The customer sees the tracking number; the dashboard counts the stock.
    await store.reload();
    await store.getByText('ACS-998877').waitFor();
    await page.goto(`${SHOP}/admin/`);
    await page.getByText('Τελευταίες κινήσεις αποθέματος').waitFor();
    await shot(page, '07-admin-dashboard');

    // The boutique design (Appearance): chosen in the admin, the storefront follows from the first paint.
    await page.goto(`${SHOP}/admin/appearance`);
    await page.getByText('Boutique', { exact: true }).click();
    await page.getByRole('button', { name: 'Αποθήκευση' }).click();
    await page.getByText(/Αποθηκεύτηκε/).waitFor();
    await store.goto(SHOP);
    assert.equal(await store.locator('html').getAttribute('data-template'), 'boutique');
    assert.match(await (await fetch(SHOP)).text(), /data-template="boutique"/);
    await store.getByRole('heading', { level: 1 }).first().waitFor();
    await store.getByRole('link', { name: 'Αγαπημένα, 1' }).waitFor();
    await shot(store, '11-store-boutique');
    await customer.close();
  } finally {
    await browser.close();
    wh.stop();
    shop.child.kill('SIGTERM');
    await mail.close();
  }
});
