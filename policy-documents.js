(() => {
  const definitions = {
    privacy: { title: 'Privacy Policy', panel: 'privacyPanel', file: '/privacy-policy.html' },
    terms: { title: 'Business Terms & Conditions', panel: 'termsPanel', file: '/business-terms.html' },
    returns: { title: 'Return & Refund Policy', panel: 'returnsPanel', file: '/return-policy.html' }
  };
  function inlineText(node) {
    if (node.nodeType === 3) return node.textContent;
    if (node.nodeType !== 1) return '';
    const text = Array.from(node.childNodes, inlineText).join('');
    if (node.tagName === 'A') {
      const href = node.getAttribute('href');
      if (href) return '[' + text.trim() + '](' + href + ')';
    }
    return text;
  }
  function readPanel(panel) {
    const title = panel.querySelector('h2')?.textContent.trim() || '';
    const blocks = Array.from(panel.children).filter(el => {
      if (el.tagName === 'H2') return false;
      return !/^Last updated:/i.test(el.textContent.trim());
    }).map(el => {
      const text = inlineText(el).replace(/\s+/g, ' ').trim();
      return el.tagName === 'H3' ? '## ' + text : text;
    }).filter(Boolean);
    return { title, body: blocks.join('\n\n') };
  }
  function appendInline(parent, text) {
    const pattern = /\[([^\]\n]+)\]\(([^)\s]+)\)/g;
    let last = 0;
    for (const match of text.matchAll(pattern)) {
      parent.append(document.createTextNode(text.slice(last, match.index)));
      let url;
      try { url = new URL(match[2], location.origin); } catch (_) {}
      if (url && ['https:', 'http:', 'mailto:', 'tel:'].includes(url.protocol)) {
        const a = document.createElement('a');
        a.className = 'contact-link';
        a.href = url.href;
        a.textContent = match[1];
        parent.append(a);
      } else parent.append(document.createTextNode(match[1]));
      last = match.index + match[0].length;
    }
    parent.append(document.createTextNode(text.slice(last)));
  }
  function render(panel, doc, updatedAt) {
    const heading = document.createElement('h2');
    heading.textContent = doc.title;
    const date = document.createElement('p');
    const strong = document.createElement('strong');
    const parsed = new Date(updatedAt);
    strong.textContent = 'Last updated: ' + (Number.isNaN(parsed.getTime()) ? '' :
      new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Colombo' }).format(parsed));
    date.append(strong);
    panel.replaceChildren(heading, date);
    for (const block of String(doc.body || '').trim().split(/\n\s*\n/)) {
      const text = block.trim();
      if (!text) continue;
      const isHeading = text.startsWith('## ');
      const el = document.createElement(isHeading ? 'h3' : 'p');
      if (!isHeading) el.className = 'clause';
      appendInline(el, isHeading ? text.slice(3).trim() : text);
      panel.append(el);
    }
  }
  async function loadRows(client) {
    const { data, error } = await client.from('site_promotions')
      .select('policy_key,title,policy_body,policy_updated_at').eq('placement', 'policy_document');
    if (error) throw error;
    return Object.fromEntries((data || []).filter(row => Object.hasOwn(definitions, row.policy_key))
      .map(row => [row.policy_key, { title: row.title, body: row.policy_body, updatedAt: row.policy_updated_at }]));
  }
  window.aleePolicyDocuments = { definitions, readPanel, render, loadRows };
  if (document.querySelector('.policy-panel') && window.aleeSupabase) {
    loadRows(window.aleeSupabase).then(rows => {
      for (const [key, doc] of Object.entries(rows)) {
        const panel = document.getElementById(definitions[key].panel);
        if (panel && doc.title && doc.body && doc.updatedAt) render(panel, doc, doc.updatedAt);
      }
    }).catch(() => { /* Keep the bundled policy visible if the content store is unavailable. */ });
  }
})();
