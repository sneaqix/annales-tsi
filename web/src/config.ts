// Public configuration. The publishable key is meant to be shipped to browsers:
// access control is enforced by row level security, not by hiding this key.
export const SUPABASE_URL = 'https://clblmzgeqxizzfvtynmi.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_RPUkugnuVsia1-nW3GnCMQ_qKzmIoJq';

// Accounts use a username; Supabase Auth needs an email, so we derive a fake one.
export const ACCOUNT_EMAIL_DOMAIN = 'comptes.annales-tsi.fr';
