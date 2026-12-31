(() => {
  const hostEmails = ['aleeshopping2026@gmail.com', 'aleeshopping@gmail.com'];
  const docs = window.aleePolicyDocuments;
  const el = id => document.getElementById(id);
  const status = el('status');
  const select = el('policySelect');
  const title = el('policyTitle');
  const body = el('policyBody');
  const client = window.aleeSupabase;
  let rows = {}, defaults = {}, current = 'privacy', baseline = '';
  function snapshot() { return JSON.stringify([title.value, body.value]); }
  function show(key) {
    const doc = rows[key] || defaults[key];
    current = key;
    title.value = doc?.title || docs.definitions[key].title;
    body.value = doc?.body || '';
    baseline = snapshot();
    el('preview').hidden = true;
  }
  async function start() {
    if (!client) throw Error('Could not load the ALEE account service.');
    const { data: sessionData, error: sessionError } = await client.auth.getSession();
    if (sessionError) throw sessionError;
    const email = String(sessionData?.session?.user?.email || '').toLowerCase();
    if (!hostEmails.includes(email)) {
      el('gateText').textContent = 'Sign in with an authorized ALEE admin account.';
      return;
    }
    try { rows = await docs.loadRows(client); }
    catch (_) { throw Error('Policy storage is not ready. Run policy-manager-schema.sql in Supabase first.'); }
    await Promise.all(Object.entries(docs.definitions).map(async ([key, def]) => {
      const response = await fetch(def.file);
      if (!response.ok) throw Error('Could not load ' + def.title);
      const page = new DOMParser().parseFromString(await response.text(), 'text/html');
      const panel = page.getElementById(def.panel);
      if (!panel) throw Error('Could not read ' + def.title);
      defaults[key] = docs.readPanel(panel);
    }));
    show(select.value);
    el('gate').hidden = true;
    el('workspace').hidden = false;
  }
  select.addEventListener('change', () => {
    if (snapshot() !== baseline && !confirm('Discard your unsaved changes?')) {
      select.value = current;
      return;
    }
    show(select.value);
    status.textContent = '';
  });
  el('resetPolicy').addEventListener('click', () => {
    if (snapshot() !== baseline && !confirm('Discard your unsaved changes?')) return;
    show(current);
    status.textContent = 'Loaded the saved version.';
  });
  el('previewPolicy').addEventListener('click', () => {
    docs.render(el('preview'), { title: title.value, body: body.value }, new Date().toISOString());
    el('preview').hidden = false;
  });
  el('savePolicy').addEventListener('click', async () => {
    if (!title.value.trim() || !body.value.trim()) {
      status.textContent = 'Enter a heading and policy text.';
      return;
    }
    if (!confirm('Publish this policy for all visitors now?')) return;
    const button = el('savePolicy');
    button.disabled = true;
    const key = current;
    const doc = { title: title.value.trim(), body: body.value.trim(), updatedAt: new Date().toISOString() };
    try {
      const { error } = await client.from('site_promotions').upsert({
        placement: 'policy_document', media_type: 'image', media_url: '/policies/?section=' + key,
        title: doc.title, alt: '', link: '', sort_order: 0, policy_key: key,
        policy_body: doc.body, policy_updated_at: doc.updatedAt
      }, { onConflict: 'policy_key' });
      if (error) throw error;
      rows[key] = doc;
      if (current === key) { title.value = doc.title; body.value = doc.body; baseline = snapshot(); }
      status.textContent = 'Published successfully.';
    } catch (error) {
      status.textContent = 'Could not publish. ' + String(error?.message || error);
    } finally { button.disabled = false; }
  });
  window.addEventListener('beforeunload', event => {
    if (!el('workspace').hidden && snapshot() !== baseline) { event.preventDefault(); event.returnValue = ''; }
  });
  start().catch(error => { el('gateText').textContent = error.message || 'Could not open the manager.'; });
})();
