(() => {
  const db = window.aleeSupabase;
  const bellButtons = [...document.querySelectorAll('.site-notification-button')];
  if (!bellButtons.length) return;

  let activeUser = null;
  let channel = null;
  let notifications = [];
  let panel = null;
  let panelList = null;
  let statusLine = null;

  const escapeText = (value) => String(value ?? '');
  const notificationIcon = (kind) => ({
    message: ['fa-regular fa-comments', 'message'],
    order: ['fa-solid fa-bag-shopping', 'order'],
    order_update: ['fa-solid fa-truck-fast', 'order'],
    follow: ['fa-solid fa-user-plus', 'follow'],
    shop: ['fa-solid fa-store', 'shop'],
    announcement: ['fa-solid fa-bullhorn', 'announcement'],
  }[kind] || ['fa-regular fa-bell', 'announcement']);

  function setBadge() {
    const unread = notifications.reduce((count, item) => count + (item.is_read ? 0 : 1), 0);
    bellButtons.forEach((button) => {
      const badge = button.querySelector('.site-notification-count');
      if (!badge) return;
      badge.textContent = unread > 99 ? '99+' : String(unread);
      badge.hidden = unread === 0;
      button.setAttribute('aria-label', unread ? `Notifications, ${unread} unread` : 'Notifications');
    });
  }

  function relativeTime(value) {
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return '';
    const seconds = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
    if (seconds < 45) return 'Just now';
    if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
    if (seconds < 86400) return `${Math.floor(seconds / 3600)} hr ago`;
    if (seconds < 604800) return `${Math.floor(seconds / 86400)} days ago`;
    return new Intl.DateTimeFormat('en-LK', { dateStyle: 'medium' }).format(date);
  }

  function ensurePanel() {
    if (panel) return panel;
    panel = document.createElement('section');
    panel.className = 'site-notification-panel';
    panel.id = 'siteNotificationPanel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Notifications');
    panel.hidden = true;
    panel.innerHTML = `
      <header class="site-notification-header">
        <div><h2>Notifications</h2><p>Messages, orders and shop activity</p></div>
        <button type="button" class="site-notification-close" aria-label="Close notifications"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
      </header>
      <div class="site-notification-toolbar"><span class="site-notification-status" aria-live="polite"></span><button type="button" class="site-notification-read-all">Mark all read</button></div>
      <div class="site-notification-list" role="list"></div>
      <footer class="site-notification-footer"><i class="fa-solid fa-shield-halved" aria-hidden="true"></i> Your account notifications</footer>`;
    document.body.appendChild(panel);
    panelList = panel.querySelector('.site-notification-list');
    statusLine = panel.querySelector('.site-notification-status');
    panel.querySelector('.site-notification-close').addEventListener('click', closePanel);
    panel.querySelector('.site-notification-read-all').addEventListener('click', markAllRead);
    panelList.addEventListener('click', onNotificationClick);
    document.addEventListener('pointerdown', (event) => {
      if (panel.hidden || panel.contains(event.target) || event.target.closest('.site-notification-button')) return;
      closePanel();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !panel.hidden) closePanel();
    });
    window.addEventListener('resize', positionPanel, { passive: true });
    window.addEventListener('scroll', positionPanel, { passive: true, capture: true });
    return panel;
  }

  function render() {
    if (!panelList) return;
    panelList.replaceChildren();
    const readAll = panel.querySelector('.site-notification-read-all');
    readAll.disabled = !notifications.some((item) => !item.is_read) || !activeUser;
    setBadge();
    if (!activeUser) {
      const empty = document.createElement('div');
      empty.className = 'site-notification-empty';
      empty.innerHTML = '<span class="site-notification-empty-icon"><i class="fa-regular fa-bell" aria-hidden="true"></i></span><strong>Sign in to see your notifications</strong><p>Messages and order updates will appear here.</p>';
      panelList.appendChild(empty);
      return;
    }
    if (!notifications.length) {
      const empty = document.createElement('div');
      empty.className = 'site-notification-empty';
      empty.innerHTML = '<span class="site-notification-empty-icon"><i class="fa-regular fa-bell" aria-hidden="true"></i></span><strong>You’re all caught up</strong><p>Messages, orders and shop updates will show up here.</p>';
      panelList.appendChild(empty);
      return;
    }
    notifications.forEach((item) => {
      const [icon, iconKind] = notificationIcon(item.kind);
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `site-notification-item${item.is_read ? '' : ' is-unread'}`;
      button.dataset.notificationId = item.id;
      button.setAttribute('role', 'listitem');
      const iconWrap = document.createElement('span');
      iconWrap.className = `site-notification-item-icon ${iconKind}`;
      const iconElement = document.createElement('i');
      iconElement.className = icon;
      iconElement.setAttribute('aria-hidden', 'true');
      iconWrap.appendChild(iconElement);
      const copy = document.createElement('span');
      copy.className = 'site-notification-copy';
      const title = document.createElement('strong');
      title.textContent = escapeText(item.title);
      const body = document.createElement('span');
      body.textContent = escapeText(item.body);
      const time = document.createElement('small');
      time.textContent = relativeTime(item.created_at);
      copy.append(title, body, time);
      button.append(iconWrap, copy);
      if (!item.is_read) {
        const dot = document.createElement('span');
        dot.className = 'site-notification-unread-dot';
        dot.setAttribute('aria-label', 'Unread');
        button.appendChild(dot);
      }
      panelList.appendChild(button);
    });
  }

  function positionPanel() {
    if (!panel || panel.hidden) return;
    const button = bellButtons.find((item) => item.getClientRects().length) || bellButtons[0];
    const rect = button.getBoundingClientRect();
    const width = Math.min(390, window.innerWidth - 20);
    const left = Math.max(10, Math.min(rect.right - width, window.innerWidth - width - 10));
    const top = Math.min(rect.bottom + 10, window.innerHeight - 130);
    panel.style.left = `${left}px`;
    panel.style.top = `${Math.max(10, top)}px`;
    panel.style.width = `${width}px`;
  }

  function closePanel() {
    if (!panel) return;
    panel.hidden = true;
    bellButtons.forEach((button) => button.setAttribute('aria-expanded', 'false'));
  }

  async function loadNotifications() {
    if (!db || !activeUser) {
      notifications = [];
      render();
      return;
    }
    statusLine.textContent = 'Loading…';
    const { data, error } = await db.from('site_notifications')
      .select('id,kind,title,body,href,conversation_id,order_id,is_read,created_at')
      .eq('user_id', activeUser.id)
      .order('created_at', { ascending: false })
      .limit(60);
    if (error) {
      notifications = [];
      statusLine.textContent = 'Setup needed';
      render();
      const help = document.createElement('p');
      help.className = 'site-notification-setup-note';
      help.textContent = 'Run site-notifications-schema.sql in Supabase SQL Editor to turn on your notification inbox.';
      panelList.replaceChildren(help);
      return;
    }
    statusLine.textContent = data?.length ? `${data.filter((item) => !item.is_read).length} unread` : 'Recent activity';
    notifications = data || [];
    render();
  }

  function connectRealtime(user) {
    if (!db || !user?.id || channel?.userId === user.id) return;
    if (channel) db.removeChannel(channel);
    channel = db.channel(`site-notifications-${user.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'site_notifications', filter: `user_id=eq.${user.id}` }, (payload) => {
        if (payload.eventType === 'INSERT') {
          notifications = [payload.new, ...notifications.filter((item) => item.id !== payload.new.id)].slice(0, 60);
        } else if (payload.eventType === 'UPDATE') {
          notifications = notifications.map((item) => item.id === payload.new.id ? payload.new : item);
        }
        statusLine.textContent = `${notifications.filter((item) => !item.is_read).length} unread`;
        render();
      }).subscribe();
    channel.userId = user.id;
  }

  async function markRead(id) {
    if (!db || !activeUser || !id) return;
    const { error } = await db.from('site_notifications').update({ is_read: true }).eq('id', id).eq('user_id', activeUser.id);
    if (error) return;
    notifications = notifications.map((item) => item.id === id ? { ...item, is_read: true } : item);
    render();
  }

  async function markAllRead() {
    if (!db || !activeUser) return;
    const unreadIds = notifications.filter((item) => !item.is_read).map((item) => item.id);
    if (!unreadIds.length) return;
    const { error } = await db.from('site_notifications').update({ is_read: true }).in('id', unreadIds).eq('user_id', activeUser.id);
    if (error) {
      statusLine.textContent = 'Could not update. Try again.';
      return;
    }
    notifications = notifications.map((item) => ({ ...item, is_read: true }));
    statusLine.textContent = 'All caught up';
    render();
  }

  async function onNotificationClick(event) {
    const button = event.target.closest('[data-notification-id]');
    if (!button) return;
    const item = notifications.find((row) => row.id === button.dataset.notificationId);
    if (!item) return;
    await markRead(item.id);
    closePanel();
    if (item.conversation_id && window.aleeChat?.openConversation) {
      await window.aleeChat.openConversation(item.conversation_id, activeUser);
      return;
    }
    const destination = new URL(item.href || 'index.html', location.href);
    if (destination.origin === location.origin) location.href = destination.href;
  }

  async function togglePanel(event) {
    const clickedButton = event.currentTarget;
    ensurePanel();
    if (!panel.hidden) {
      closePanel();
      return;
    }
    bellButtons.forEach((button) => button.setAttribute('aria-expanded', String(button === clickedButton)));
    panel.hidden = false;
    positionPanel();
    if (!db) {
      activeUser = null;
      statusLine.textContent = 'Sign in required';
      render();
      return;
    }
    const { data } = await db.auth.getUser();
    activeUser = data?.user || null;
    if (!activeUser) {
      statusLine.textContent = 'Sign in to continue';
      render();
      return;
    }
    connectRealtime(activeUser);
    await loadNotifications();
  }

  bellButtons.forEach((button) => {
    button.setAttribute('aria-haspopup', 'dialog');
    button.setAttribute('aria-expanded', 'false');
    button.setAttribute('aria-controls', 'siteNotificationPanel');
    button.addEventListener('click', togglePanel);
  });

  if (db?.auth) {
    db.auth.getSession().then(({ data }) => {
      activeUser = data?.session?.user || null;
      if (activeUser) {
        connectRealtime(activeUser);
        ensurePanel();
        loadNotifications();
      } else setBadge();
    }).catch(() => setBadge());
    db.auth.onAuthStateChange((_event, session) => {
      window.setTimeout(() => {
        const nextUser = session?.user || null;
        if (nextUser?.id !== activeUser?.id) {
          if (channel) db.removeChannel(channel);
          channel = null;
          notifications = [];
          activeUser = nextUser;
          setBadge();
          if (activeUser) {
            ensurePanel();
            connectRealtime(activeUser);
            loadNotifications();
          }
          if (panel && !panel.hidden) render();
        }
      }, 0);
    });
  } else setBadge();
})();
