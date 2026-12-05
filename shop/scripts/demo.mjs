#!/usr/bin/env node
/**
 * The e-shop on this computer, filled with a sample fashion shop, to look at before going live:
 *
 *   npm ci && npm run shop:build      (once)
 *   npm run shop:demo                 → http://localhost:4100 and http://localhost:4100/admin
 *
 * No Docker and no database server: the built-in database, in shop-demo-data/ (delete it to
 * start over). The first run fills it: categories, 25 products with sizes, offers and photos
 * (free photos from Unsplash, downloaded now; without internet the products have no photos),
 * a shipping method, information pages and the "boutique" design. Later runs keep what is there.
 *
 * Options (environment): PORT (4100), DEMO_DIR (shop-demo-data), DEMO_TEMPLATE (boutique | atelier).
 * Only for looking around: it uses a sample administrator and is not for a public server.
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.PORT || 4100);
const DIR = path.resolve(ROOT, process.env.DEMO_DIR || 'shop-demo-data');
const TEMPLATE = process.env.DEMO_TEMPLATE === 'atelier' ? 'atelier' : 'boutique';
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN = { email: 'demo@example.com', password: 'Demo-Katastima-2026' };
const KEY = { id: 'wh-demo', secret: crypto.randomBytes(32).toString('base64url') };

for (const f of ['shop/dist/index.js', 'shop-web/dist/index.html'])
  if (!fs.existsSync(path.join(ROOT, f))) {
    console.error(`Λείπει το ${f}. Τρέξτε πρώτα: npm run shop:build`);
    process.exit(1);
  }

// ---- The sample shop --------------------------------------------------------------------------

/** Free photos (Unsplash License): the id of each, cropped to the shape the shop shows. */
const photo = (id, w = 1200, h = 1600) => `https://images.unsplash.com/photo-${id}?w=${w}&h=${h}&fit=crop&crop=faces,center&q=82&fm=jpg`;

const CATEGORIES = ['Φορέματα', 'Μπλούζες & πλεκτά', 'Πανωφόρια', 'Παντελόνια', 'Παπούτσια & τσάντες', 'Αξεσουάρ'];
const BRANDS = ['Ροδιά', 'Maison Elle', 'Atelier Noir', 'Luna & Co'];
const SIZES = ['XS', 'S', 'M', 'L'];

// [sku, title, category, brand, price, sale price or null, sizes?, photo id, short description]
const PRODUCTS = [
  ['RD-1001', 'Σκισμένο τζιν Boyfriend', 'Παντελόνια', 'Luna & Co', '49.00', null, true, '1541099649105-f69ad21f3246', 'Χαλαρή γραμμή, ψηλός καβάλος, βαμβακερό denim με σκισίματα στα γόνατα.'],
  ['RD-1002', 'Παντελόνι jogger Blush', 'Παντελόνια', 'Maison Elle', '45.00', '35.00', true, '1594633312681-425c7b97ccd1', 'Ρευστό ύφασμα σε απαλό ροζ, λάστιχο στη μέση και στους αστραγάλους.'],
  ['RD-1003', 'Ριγέ παντελόνι Palazzo', 'Παντελόνια', 'Atelier Noir', '55.00', null, true, '1509631179647-0177331693ae', 'Φαρδιά μπατζάκια και ψηλή μέση, για βόλτες της πόλης και διακοπές.'],
  ['RD-1004', 'Σκουλαρίκια Sapphire', 'Αξεσουάρ', 'Ροδιά', '29.00', null, false, '1535632066927-ab7c9ab60908', 'Κρεμαστά σκουλαρίκια με μπλε πέτρες και κρύσταλλα.'],
  ['RD-1005', 'Κολιέ Luna', 'Αξεσουάρ', 'Luna & Co', '25.00', null, false, '1599643478518-a784e5dc4c8f', 'Λεπτή αλυσίδα με μισοφέγγαρο, επιχρυσωμένο ασήμι.'],
  ['RD-1006', 'Γυαλιά ηλίου Gold Round', 'Αξεσουάρ', 'Maison Elle', '35.00', '28.00', false, '1511499767150-a48a237f0083', 'Στρογγυλός χρυσός σκελετός, φακοί με προστασία UV400.'],
  ['RD-1007', 'Τσάντα χειρός Rosso', 'Παπούτσια & τσάντες', 'Atelier Noir', '99.00', null, false, '1584917865442-de89df76afd3', 'Δερμάτινη τσάντα με χερούλι και αποσπώμενο λουράκι ώμου.'],
  ['RD-1008', 'Γόβες Floral', 'Παπούτσια & τσάντες', 'Maison Elle', '79.00', '59.00', true, '1543163521-1bf539c55dd2', 'Μυτερές γόβες με λουλουδάτο ύφασμα και τακούνι 10 εκ.'],
  ['RD-1009', 'Λευκό φούτερ Cloud', 'Μπλούζες & πλεκτά', 'Luna & Co', '35.00', null, true, '1620799140408-edc6dcb6d633', 'Απαλό βαμβακερό φούτερ με χνουδωτό εσωτερικό.'],
  ['RD-1010', 'Τζιν πουκάμισο Indigo', 'Μπλούζες & πλεκτά', 'Atelier Noir', '42.00', null, true, '1596755094514-f87e34085b2c', 'Πουκάμισο από ελαφρύ denim με μικρά πουά.'],
  ['RD-1011', 'Πλεκτό πόντσο Cream', 'Μπλούζες & πλεκτά', 'Ροδιά', '39.00', null, false, '1434389677669-e08b4cac3105', 'Χειροποίητο πλεκτό με κρόσσια, σε κρεμ απόχρωση.'],
  ['RD-1012', 'Μπλούζα με βολάν Petal', 'Μπλούζες & πλεκτά', 'Maison Elle', '45.00', '36.00', true, '1581044777550-4cfa60707c03', 'Ρομαντική μπλούζα με έξω ώμους και βολάν στα μανίκια.'],
  ['RD-1013', 'Bomber Copper', 'Πανωφόρια', 'Luna & Co', '79.00', null, true, '1591047139829-d91aecb6caea', 'Σατέν μπουφάν bomber σε χάλκινη απόχρωση, με φερμουάρ.'],
  ['RD-1014', 'Γαλάζιο παλτό Milano', 'Πανωφόρια', 'Maison Elle', '129.00', null, true, '1539109136881-3be0616acf4b', 'Μακρύ μάλλινο παλτό με ζώνη, σε παστέλ γαλάζιο.'],
  ['RD-1015', 'Καρό παλτό Highland', 'Πανωφόρια', 'Atelier Noir', '139.00', '109.00', true, '1485968579580-b6d095142e6e', 'Καρό παλτό με ίσια γραμμή και κουμπιά, για τις κρύες μέρες.'],
  ['RD-1016', 'Φλοράλ κρουαζέ φόρεμα Garden', 'Φορέματα', 'Ροδιά', '65.00', null, true, '1496747611176-843222e1e57c', 'Κρουαζέ φόρεμα με λουλούδια και βολάν στο τελείωμα.'],
  ['RD-1017', 'Λευκό mini φόρεμα Santorini', 'Φορέματα', 'Luna & Co', '49.00', null, true, '1515372039744-b8f02a3ae446', 'Βαμβακερό mini φόρεμα με έξω ώμους, για το καλοκαίρι.'],
  ['RD-1018', 'Εφαρμοστό φόρεμα Grey Mist', 'Φορέματα', 'Maison Elle', '59.00', null, true, '1617922001439-4a2e6562f328', 'Ελαστικό πλεκτό που αγκαλιάζει τη σιλουέτα, μήκος ως το γόνατο.'],
  ['RD-1019', 'Κρουαζέ μάξι φόρεμα Azure', 'Φορέματα', 'Ροδιά', '79.00', '59.00', true, '1539008835657-9e8e9680c956', 'Αέρινο μάξι φόρεμα με σκίσιμο στο πλάι, σε απαλό γαλάζιο.'],
  ['RD-1022', 'Παλτό Bordeaux', 'Πανωφόρια', 'Ροδιά', '159.00', '119.00', true, '1483985988355-763728e1935b', 'Μάλλινο παλτό σε βαθύ μπορντό, με φαρδύ γιακά.'],
  ['RD-1020', 'Φλοράλ φόρεμα Rosa', 'Φορέματα', 'Maison Elle', '69.00', null, true, '1572804013309-59a88b7e92f1', 'Κλος φόρεμα με κόκκινα λουλούδια και ζώνη στη μέση.'],
  ['RD-1021', 'Μάξι φόρεμα Scarlet', 'Φορέματα', 'Atelier Noir', '99.00', '79.00', true, '1595777457583-95e059d581b8', 'Κόκκινο μάξι φόρεμα που κυματίζει σε κάθε βήμα.'],
  ['RD-1025', 'Δαντελένιο φόρεμα Noir', 'Φορέματα', 'Ροδιά', '89.00', null, true, '1551803091-e20673f15770', 'Δαντέλα σε βαθύ μπλε με ανοίγματα στη μέση και μακριά μανίκια.'],
  ['RD-1023', 'Βελούδινο φόρεμα Velvet Night', 'Φορέματα', 'Maison Elle', '119.00', null, true, '1566174053879-31528523f8ae', 'Βελούδινο φόρεμα με έξω ώμους, για τις γιορτινές βραδιές.'],
  ['RD-1024', 'Βραδινό φόρεμα Diva', 'Φορέματα', 'Atelier Noir', '149.00', null, true, '1612336307429-8a898d10e223', 'Κόκκινο βραδινό φόρεμα με ουρά και ένα ώμο.'],
];

const PAGES = {
  about:
    'Η Ροδιά ξεκίνησε το 2016 από ένα μικρό ατελιέ στο Κολωνάκι, με μια απλή ιδέα: ρούχα που φοριούνται ξανά και ξανά, ραμμένα με προσοχή και σε τιμές που αγγίζουν όλες.\n\nΚάθε σεζόν διαλέγουμε λίγα κομμάτια, από υφάσματα που αγαπάμε, και τα δοκιμάζουμε πρώτα εμείς. Η αποστολή γίνεται από την αποθήκη μας στην Αθήνα, συνήθως την ίδια μέρα.',
  shipping: 'Αποστολή σε όλη την Ελλάδα σε 1–3 εργάσιμες, δωρεάν για αγορές άνω των 50 €. Επιστροφές μέσα σε 14 ημέρες, με απλή αίτηση από τον λογαριασμό σας.',
  contact: 'Τηλέφωνο: 210 000 0000 (Δευτέρα–Παρασκευή, 10:00–18:00)\nE-mail: hello@rodia.example',
  faq: 'Πόσο κάνει η αποστολή; 3,90 €, δωρεάν πάνω από 50 €.\nΜπορώ να πληρώσω με αντικαταβολή; Ναι, με επιπλέον 2 €.',
  terms: 'Δείγμα όρων χρήσης για το demo. Στο πραγματικό κατάστημα τους γράφει ή τους ελέγχει νομικός.',
  privacy: 'Δείγμα πολιτικής απορρήτου για το demo.',
};

// ---- Talking to the shop ------------------------------------------------------------------------

let cookie = '';
async function call(method, p, body, raw) {
  const res = await fetch(BASE + p, {
    method,
    headers: { 'x-shop-csrf': '1', ...(cookie && { cookie }), ...(body !== undefined && !raw && { 'content-type': 'application/json' }) },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new Error(`${method} ${p}: ${res.status} ${text.slice(0, 300)}`);
  return data?.data;
}

/** A signed request, as the warehouse app sends it (docs/shop/WAREHOUSE_INTEGRATION.md). */
async function warehouse(events) {
  const body = JSON.stringify({ events });
  const ts = String(Math.floor(Date.now() / 1000));
  const rid = crypto.randomUUID();
  const sig = `v1=${crypto.createHmac('sha256', KEY.secret).update(`${ts}.${rid}.`).update(body).digest('hex')}`;
  const res = await fetch(`${BASE}/api/v1/integrations/warehouse/events`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-warehouse-key-id': KEY.id, 'x-warehouse-timestamp': ts, 'x-warehouse-request-id': rid, 'x-warehouse-signature': sig },
    body,
  });
  if (!res.ok) throw new Error(`warehouse: ${res.status} ${(await res.text()).slice(0, 300)}`);
}

async function download(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    return res.ok ? Buffer.from(await res.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

async function seed() {
  console.log('Γέμισμα με το δείγμα καταστήματος (μία φορά)…');
  await call('PUT', '/api/admin/settings', {
    storeName: 'Ροδιά',
    storeEmail: 'hello@rodia.example',
    storeMode: 'open',
    publicUrl: `http://localhost:${PORT}`,
    paymentMethods: { card: false, bank_transfer: true, cod: true },
    bankDetails: 'IBAN: GR00 0000 0000 0000 0000 0000 000 (δείγμα)',
    pages: PAGES,
  });
  const methods = await call('GET', '/api/admin/shipping-methods');
  if (!methods?.length)
    await call('POST', '/api/admin/shipping-methods', { code: 'courier', name: 'Courier σε όλη την Ελλάδα', kind: 'flat', price: '3.90', freeOver: '50.00', countries: 'GR', codAllowed: true, codFee: '2.00', active: true, sort: 1, carrier: 'ACS', trackingUrl: null });
  const look = await call('GET', '/api/admin/appearance');
  await call('PUT', '/api/admin/appearance', {
    ...look.appearance,
    accent: TEMPLATE === 'boutique' ? '#5a0b0b' : '#1f5c4b',
    template: TEMPLATE,
    headline: 'Γιορτινές εμφανίσεις',
    subheadline: 'Βελούδα, δαντέλες και βαθιά κόκκινα για τις βραδιές του Δεκεμβρίου. Δωρεάν αποστολή από 50 €.',
    cta: 'Η νέα συλλογή',
    announcement: '−20% σε επιλεγμένα φορέματα, μόνο αυτή την εβδομάδα',
    instagram: 'https://www.instagram.com/rodia.boutique',
  });
  const cat = {};
  for (const [sort, name] of CATEGORIES.entries()) cat[name] = (await call('POST', '/api/admin/categories', { name, sort })).id;
  const brand = {};
  for (const name of BRANDS) brand[name] = (await call('POST', '/api/admin/brands', { name })).id;

  // The products, as the warehouse sends them (stock, prices, sizes).
  let version = Date.now();
  const events = [];
  for (const [sku, title, , , price, , sized] of PRODUCTS) {
    events.push({ id: crypto.randomUUID(), type: 'product.updated', version: version++, product: { externalId: sku, sku, barcode: null, name: title, sellingPrice: price, quantity: sized ? 0 : 12, status: 'ACTIVE', unit: 'pcs' } });
    if (sized)
      SIZES.forEach((size, i) =>
        events.push({ id: crypto.randomUUID(), type: 'product.updated', version: version++, product: { externalId: `${sku}-${size}`, parentExternalId: sku, sku: `${sku}-${size}`, barcode: null, name: `${title} ${size}`, size, sellingPrice: price, quantity: [3, 8, 10, 4][i], status: 'ACTIVE', unit: 'pcs' } }),
      );
  }
  await warehouse(events);

  const list = await call('GET', '/api/admin/products?pageSize=200');
  const idOf = Object.fromEntries((list.items ?? list).map((p) => [p.sku, p.id]));
  let photos = 0;
  for (const [i, [sku, title, category, b, , sale, , photoId, short]] of PRODUCTS.entries()) {
    const id = idOf[sku];
    if (!id) throw new Error(`product ${sku} did not arrive`);
    await call('PATCH', `/api/admin/products/${id}`, { title, shortDescription: short, description: `${short}\n\nΣύνθεση και φροντίδα: δείτε την ετικέτα. Το μοντέλο φοράει μέγεθος S.`, categoryId: cat[category], brandId: brand[b], discountPrice: sale });
    const img = await download(photo(photoId));
    if (img) {
      await call('POST', `/api/admin/products/${id}/images?alt=${encodeURIComponent(title)}`, undefined, img);
      photos++;
    }
    await call('POST', `/api/admin/products/${id}/publish`);
    process.stdout.write(`\r  προϊόντα: ${i + 1}/${PRODUCTS.length}, φωτογραφίες: ${photos}`);
  }
  console.log('');
  const hero = await download(photo('1483985988355-763728e1935b', 2400, 1350));
  if (hero) await call('POST', '/api/admin/site-images/hero', undefined, hero);
  if (!photos) console.log('Χωρίς σύνδεση στο internet: τα προϊόντα δεν έχουν φωτογραφίες.');
}

// ---- Start ------------------------------------------------------------------------------------

fs.mkdirSync(DIR, { recursive: true });
const log = fs.openSync(path.join(DIR, 'shop.log'), 'a');
const child = spawn(process.execPath, ['shop/dist/index.js'], {
  cwd: ROOT,
  stdio: ['ignore', log, log],
  env: {
    ...process.env,
    NODE_ENV: 'development',
    SHOP_PORT: String(PORT),
    SHOP_DATA_DIR: DIR,
    SHOP_DATABASE_URL: '',
    SHOP_ADMIN_EMAIL: ADMIN.email,
    SHOP_ADMIN_PASSWORD: ADMIN.password,
    WAREHOUSE_KEYS: `${KEY.id}:${KEY.secret}`,
    SHOP_RATE_LIMIT_PER_MINUTE: '100000',
  },
});
const stop = () => {
  child.kill('SIGTERM');
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
child.on('exit', (code) => {
  console.error(`Το κατάστημα σταμάτησε (${code}). Δείτε το ${path.join(DIR, 'shop.log')}`);
  process.exit(1);
});

let up = false;
for (let i = 0; i < 120 && !up; i++) {
  up = await fetch(`${BASE}/health`).then((r) => r.ok, () => false);
  if (!up) await new Promise((r) => setTimeout(r, 500));
}
if (!up) {
  console.error(`Το κατάστημα δεν ξεκίνησε. Δείτε το ${path.join(DIR, 'shop.log')}`);
  stop();
}
try {
  await call('POST', '/api/admin/auth/login', ADMIN);
  const products = await call('GET', '/api/admin/products?pageSize=1');
  if (!(products.total ?? products.items?.length ?? 0)) await seed();
} catch (e) {
  console.error(`Το γέμισμα απέτυχε: ${e.message}`);
}
console.log(`
  Κατάστημα:   http://localhost:${PORT}
  Διαχείριση:  http://localhost:${PORT}/admin   (${ADMIN.email} / ${ADMIN.password})
  Δεδομένα:    ${DIR}

  Ctrl+C για τερματισμό.`);
