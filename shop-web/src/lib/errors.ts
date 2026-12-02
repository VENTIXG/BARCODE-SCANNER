/**
 * The shop server answers in English with a code (shop/src/lib/errors.ts); customers and staff
 * read Greek. Known codes (and a few exact messages) become Greek here, in one place, for the
 * storefront and the admin. Anything unknown keeps the server's words.
 */

const BY_MESSAGE: Record<string, string> = {
  'The current password is wrong': 'Ο τωρινός κωδικός είναι λάθος.',
  'Order not found': 'Η παραγγελία δεν βρέθηκε.',
  'Product not found': 'Το προϊόν δεν βρέθηκε.',
  'Too many addresses': 'Έχετε αποθηκεύσει πολλές διευθύνσεις· διαγράψτε κάποια πρώτα.',
  'The category has subcategories': 'Η κατηγορία έχει υποκατηγορίες: μετακινήστε ή διαγράψτε τις πρώτα.',
  'Only shipped orders can be returned': 'Επιστροφή γίνεται μόνο σε παραγγελίες που έχουν σταλεί.',
  'Empty file': 'Το αρχείο είναι άδειο.',
  'The file has no sheets': 'Το αρχείο δεν έχει φύλλα.',
  'No title row found (a row with at least two column titles)': 'Δεν βρέθηκε γραμμή με τίτλους στηλών (μια γραμμή με τουλάχιστον δύο τίτλους).',
  'Unknown file type: use .xlsx, .xls, .csv or .xml': 'Άγνωστος τύπος αρχείου: χρησιμοποιήστε .xlsx, .xls, .csv ή .xml.',
  'XML: no repeated product elements found': 'Στο XML δεν βρέθηκαν επαναλαμβανόμενα στοιχεία προϊόντων.',
};

const BY_CODE: Record<string, string> = {
  // Signing in
  BAD_CREDENTIALS: 'Λάθος e-mail ή κωδικός.',
  LOCKED: 'Πολλές αποτυχημένες προσπάθειες. Δοκιμάστε ξανά σε λίγα λεπτά.',
  SESSION_EXPIRED: 'Η σύνδεση έληξε. Συνδεθείτε ξανά.',
  UNAUTHORIZED: 'Χρειάζεται σύνδεση.',
  FORBIDDEN: 'Δεν έχετε δικαίωμα για αυτή την ενέργεια.',
  PASSWORD_CHANGE_REQUIRED: 'Αλλάξτε πρώτα τον προσωρινό κωδικό.',
  EMAIL_TAKEN: 'Υπάρχει ήδη λογαριασμός με αυτό το e-mail. Συνδεθείτε ή ζητήστε νέο κωδικό.',
  BAD_TOKEN: 'Ο σύνδεσμος δεν ισχύει ή έχει λήξει.',
  BAD_CODE: 'Λάθος κωδικός. Ελέγξτε ότι η ώρα του κινητού είναι σωστή και δοκιμάστε τον επόμενο.',
  TICKET_EXPIRED: 'Η σύνδεση άργησε: βάλτε ξανά e-mail και κωδικό.',
  TWO_FACTOR_REQUIRED: 'Ρυθμίστε πρώτα τον διπλό έλεγχο σύνδεσης.',
  TWO_FACTOR_ON: 'Ο διπλός έλεγχος είναι ήδη ενεργός.',
  TWO_FACTOR_OFF: 'Ο διπλός έλεγχος δεν είναι ενεργός.',
  TWO_FACTOR_NOT_STARTED: 'Ξεκινήστε ξανά τη ρύθμιση.',
  TWO_FACTOR_SELF_FIRST: 'Ενεργοποιήστε πρώτα τον διπλό έλεγχο στον δικό σας λογαριασμό (Λογαριασμός, κάτω αριστερά).',
  TWO_FACTOR_MANDATORY: 'Ο διπλός έλεγχος είναι υποχρεωτικός για τους διαχειριστές και δεν απενεργοποιείται.',
  // Cart and checkout
  EMPTY_CART: 'Το καλάθι είναι άδειο.',
  PRICE_CHANGED: 'Οι τιμές άλλαξαν. Ελέγξτε το νέο σύνολο.',
  STOCK_PROBLEM: 'Κάποια προϊόντα δεν είναι διαθέσιμα στην ποσότητα που ζητήσατε.',
  PAYMENT_METHOD_DISABLED: 'Αυτός ο τρόπος πληρωμής δεν είναι διαθέσιμος.',
  PAYMENT_UNAVAILABLE: 'Η πληρωμή με κάρτα δεν είναι διαθέσιμη αυτή τη στιγμή. Επιλέξτε άλλο τρόπο πληρωμής.',
  CODE_USED_UP: 'Ο κωδικός έκπτωσης έχει εξαντληθεί.',
  INVALID_CODE: 'Ο κωδικός έκπτωσης δεν ισχύει.',
  BELOW_MINIMUM: 'Ο κωδικός έκπτωσης ισχύει για μεγαλύτερο ποσό αγοράς.',
  UNKNOWN_SHIPPING: 'Επιλέξτε τρόπο αποστολής.',
  COUNTRY_NOT_SERVED: 'Δεν γίνεται αποστολή σε αυτή τη χώρα με τον τρόπο που επιλέξατε.',
  COD_NOT_ALLOWED: 'Η αντικαταβολή δεν είναι διαθέσιμη με αυτόν τον τρόπο αποστολής.',
  // Orders
  ALREADY_SHIPPED: 'Η παραγγελία έχει ήδη σταλεί: γίνεται επιστροφή, όχι ακύρωση.',
  ALREADY_CLOSED: 'Η παραγγελία έχει ήδη κλείσει.',
  WAREHOUSE_BUSY: 'Η αποθήκη επεξεργάζεται αυτή την παραγγελία. Δοκιμάστε ξανά σε ένα λεπτό.',
  BAD_TRANSITION: 'Η ενέργεια δεν επιτρέπεται στην τωρινή κατάσταση της παραγγελίας.',
  STOCK_NOT_COMMITTED: 'Το απόθεμα δεν έχει βγει ακόμα από την αποθήκη.',
  NOT_PAID: 'Δεν υπάρχει πληρωμή για επιστροφή.',
  // Admin
  SLUG_TAKEN: 'Άλλο προϊόν έχει ήδη αυτή τη διεύθυνση.',
  BAD_IMAGE: 'Μόνο εικόνες JPEG, PNG, WebP ή GIF.',
  ALREADY_DONE: 'Αυτή η εισαγωγή έχει ήδη εφαρμοστεί.',
  ALREADY_RESOLVED: 'Έχει ήδη τακτοποιηθεί.',
  NO_KEY_COLUMN: 'Επιλέξτε τη στήλη με τον κωδικό (SKU) ή το barcode.',
  TOO_MANY_ROWS: 'Πάνω από 100.000 γραμμές: χωρίστε το αρχείο.',
  NO_BACKUP_DIR: 'Δεν έχει οριστεί φάκελος αντιγράφων στον server (SHOP_BACKUP_DIR).',
  OFFSITE_NOT_CONFIGURED: 'Τα αντίγραφα σε cloud δεν έχουν ρυθμιστεί στον server (sudo eshop offsite).',
  EMAIL_NOT_RESENDABLE: 'Το μήνυμα έχει ήδη σταλεί ή περιμένει να σταλεί.',
  // General
  TOO_LARGE: 'Το αρχείο ή τα στοιχεία είναι πολύ μεγάλα.',
  BAD_JSON: 'Μη έγκυρα στοιχεία.',
  INVALID_VALUE: 'Κάποια τιμή δεν είναι έγκυρη.',
  NOT_FOUND: 'Δεν βρέθηκε.',
};

const FIELDS: Record<string, string> = {
  email: 'τη διεύθυνση e-mail',
  phone: 'το τηλέφωνο',
  fullName: 'το ονοματεπώνυμο',
  postalCode: 'τον ταχυδρομικό κώδικα',
  street: 'τη διεύθυνση',
  city: 'την πόλη',
  quantity: 'την ποσότητα',
  host: 'τον διακομιστή',
  port: 'τη θύρα',
  username: 'το όνομα χρήστη',
  fromAddress: 'τη διεύθυνση αποστολέα',
  fromName: 'το όνομα αποστολέα',
  to: 'τη διεύθυνση e-mail',
  name: 'το όνομα',
  company: 'την επωνυμία',
  vatNumber: 'τον ΑΦΜ',
  taxOffice: 'τη ΔΟΥ',
  activity: 'τη δραστηριότητα',
};

/** The Greek text for an error answer, or the server's own message when none is known. */
export function greekMessage(status: number, code: string | undefined, message: string, details?: unknown): string {
  if (BY_MESSAGE[message]) return BY_MESSAGE[message];
  if (code === 'VALIDATION_ERROR') {
    const path = (Array.isArray(details) ? String((details[0] as { path?: string })?.path ?? '') : '').split('.');
    const last = path.at(-1) ?? '';
    if (/password/i.test(last)) return 'Ο κωδικός χρειάζεται τουλάχιστον 10 χαρακτήρες, με γράμματα και αριθμούς.';
    const field = FIELDS[last] ?? FIELDS[path[0]];
    return field ? `Ελέγξτε ${field}.` : 'Ελέγξτε τα στοιχεία που συμπληρώσατε.';
  }
  if (code === 'CONSTRAINT') return message.includes('unique') ? 'Υπάρχει ήδη εγγραφή με την ίδια τιμή.' : 'Η ενέργεια δεν επιτρέπεται από τα αποθηκευμένα στοιχεία.';
  if (code === 'BAD_XML' && message.startsWith('XML: ')) return `Το XML δεν διαβάζεται: ${message.slice(5)}`;
  if (code === 'FEED_UNREACHABLE') return `Το feed δεν διαβάζεται: ${message.replace(/^Could not read the feed: /, '')}`;
  if (code === 'REFUND_TOO_LARGE') {
    const amount = /At most ([\d.]+)/.exec(message)?.[1];
    return amount ? `Μπορούν να επιστραφούν έως ${amount.replace('.', ',')} €.` : 'Το ποσό είναι μεγαλύτερο από όσο μπορεί να επιστραφεί.';
  }
  if (code === 'OFFSITE_FAILED') return `Το ανέβασμα στο cloud απέτυχε: ${message.replace(/^The upload to the cloud failed: /, '')}`;
  if (code === 'REFUND_FAILED') return `Ο πάροχος πληρωμών αρνήθηκε την επιστροφή: ${message.replace(/^The payment provider refused the refund: /, '')}`;
  if (code && BY_CODE[code]) return BY_CODE[code];
  if (status === 429) return 'Πολλές προσπάθειες. Δοκιμάστε ξανά σε λίγα λεπτά.';
  if (status >= 500 && !code) return 'Κάτι πήγε στραβά. Δοκιμάστε ξανά σε λίγο.';
  return message;
}

export const OFFLINE = 'Δεν υπάρχει σύνδεση με το κατάστημα. Ελέγξτε τη σύνδεσή σας στο internet.';

// ---- English (the storefront, when the visitor chooses it) -------------------------------------

const BY_CODE_EN: Record<string, string> = {
  BAD_CREDENTIALS: 'Wrong e-mail or password.',
  LOCKED: 'Too many failed attempts. Please try again in a few minutes.',
  SESSION_EXPIRED: 'Your session has expired. Please sign in again.',
  UNAUTHORIZED: 'Please sign in.',
  FORBIDDEN: 'You are not allowed to do this.',
  EMAIL_TAKEN: 'There is already an account with this e-mail. Sign in or ask for a new password.',
  BAD_TOKEN: 'This link is not valid or has expired.',
  EMPTY_CART: 'Your bag is empty.',
  PRICE_CHANGED: 'Prices have changed. Please check the new total.',
  STOCK_PROBLEM: 'Some products are not available in the quantity you asked for.',
  PAYMENT_METHOD_DISABLED: 'This payment method is not available.',
  PAYMENT_UNAVAILABLE: 'Card payment is not available right now. Please choose another way to pay.',
  CODE_USED_UP: 'This discount code has been used up.',
  INVALID_CODE: 'This discount code is not valid.',
  BELOW_MINIMUM: 'This discount code needs a larger order.',
  UNKNOWN_SHIPPING: 'Please choose a shipping method.',
  COUNTRY_NOT_SERVED: 'We do not ship to this country with the method you chose.',
  COD_NOT_ALLOWED: 'Cash on delivery is not available with this shipping method.',
  TOO_LARGE: 'The data is too large.',
  BAD_JSON: 'Invalid data.',
  INVALID_VALUE: 'Some value is not valid.',
  NOT_FOUND: 'Not found.',
};

const FIELDS_EN: Record<string, string> = {
  email: 'the e-mail address',
  phone: 'the phone number',
  fullName: 'the full name',
  postalCode: 'the postcode',
  street: 'the street address',
  city: 'the city',
  quantity: 'the quantity',
  company: 'the company name',
  vatNumber: 'the VAT number',
  taxOffice: 'the tax office',
  activity: 'the business activity',
};

export function englishMessage(status: number, code: string | undefined, message: string, details?: unknown): string {
  if (code === 'VALIDATION_ERROR') {
    const path = (Array.isArray(details) ? String((details[0] as { path?: string })?.path ?? '') : '').split('.');
    const last = path.at(-1) ?? '';
    if (/password/i.test(last)) return 'The password needs at least 10 characters, with letters and numbers.';
    const field = FIELDS_EN[last] ?? FIELDS_EN[path[0]];
    return field ? `Please check ${field}.` : 'Please check the details you entered.';
  }
  if (code && BY_CODE_EN[code]) return BY_CODE_EN[code];
  if (status === 429) return 'Too many attempts. Please try again in a few minutes.';
  if (status >= 500 && !code) return 'Something went wrong. Please try again shortly.';
  // The server's own words are English.
  return message;
}

export const OFFLINE_EN = 'Cannot reach the shop. Please check your internet connection.';

let language: 'el' | 'en' = 'el';
/** The storefront's language for error messages (the admin is always Greek). */
export function setMessageLanguage(l: 'el' | 'en') {
  language = l;
}
export const errorMessage = (status: number, code: string | undefined, message: string, details?: unknown) =>
  language === 'en' ? englishMessage(status, code, message, details) : greekMessage(status, code, message, details);
export const offlineMessage = () => (language === 'en' ? OFFLINE_EN : OFFLINE);
