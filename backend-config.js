// Public browser configuration only. Never put a Supabase secret key here.
const ALEE_SUPABASE_URL = 'https://derjgoyscmkwnmpblchy.supabase.co';
const ALEE_SUPABASE_ANON_KEY = 'sb_publishable_jciYZSmbB8EVt60die2Grg__nSgGoxK';

const ALEE_AUTH_OPTIONS = {
  autoRefreshToken: true,
  persistSession: true,
  detectSessionInUrl: true
};
try { ALEE_AUTH_OPTIONS.storage = window.localStorage; } catch (_) {}

if (window.supabase?.createClient && ALEE_SUPABASE_URL && ALEE_SUPABASE_ANON_KEY) {
  window.aleeSupabase = window.supabase.createClient(ALEE_SUPABASE_URL, ALEE_SUPABASE_ANON_KEY, { auth: ALEE_AUTH_OPTIONS });
} else {
  window.aleeSupabase = null;
}

// Keep database/schema diagnostics out of ordinary users' screens. Admins can
// still see the database detail needed to fix a failed setup or query.
window.aleeIsAdminEmail = function (userEmail) {
  return ['aleeshopping2026@gmail.com', 'aleeshopping@gmail.com'].includes(String(userEmail || '').trim().toLowerCase());
};
const ALEE_DATABASE_ERROR_DEDUPE = new Map();

window.aleeLogDatabaseError = async function (error, publicMessage, adminHint = '') {
  if (!error || !window.aleeSupabase) return;
  try {
    const client = window.aleeSupabase;
    const { data } = await client.auth.getSession();
    const user = data?.session?.user;
    if (!user?.id) return;
    const scrub = value => String(value || '')
      .replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g, '[email]')
      .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]')
      .replace(/\+?\d[\d\s().-]{6,}\d/g, '[phone]')
      .replace(/\s+/g, ' ').trim();
    const message = scrub(error?.message || error).slice(0, 500);
    const action = scrub(publicMessage).slice(0, 160) || 'Database operation';
    const schemaHint = scrub(adminHint).slice(0, 200);
    const key = [location.pathname, action, error?.code || '', message].join('|');
    const now = Date.now();
    if ((ALEE_DATABASE_ERROR_DEDUPE.get(key) || 0) > now - 30000) return;
    ALEE_DATABASE_ERROR_DEDUPE.set(key, now);
    if (ALEE_DATABASE_ERROR_DEDUPE.size > 200) {
      for (const [entry, time] of ALEE_DATABASE_ERROR_DEDUPE) {
        if (time < now - 60000) ALEE_DATABASE_ERROR_DEDUPE.delete(entry);
      }
    }
    await client.from('admin_database_error_logs').insert({
      user_id: user.id,
      page_path: String(location.pathname || '/').slice(0, 200),
      action,
      error_code: String(error?.code || '').slice(0, 50),
      error_message: message || 'Database request failed',
      schema_hint: schemaHint
    });
  } catch (_) {
    // The log table may not be installed yet; never interrupt the user flow.
  }
};

window.aleeDatabaseErrorText = function (error, publicMessage, userEmail, adminHint = '') {
  if (error) void window.aleeLogDatabaseError(error, publicMessage, adminHint);
  // Diagnostics are shown only in the RLS-protected admin profile panel.
  return publicMessage;
};
