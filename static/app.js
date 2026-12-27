const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const link = (url, label) => url ? '<a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + esc(label) + ' ↗</a>' : '';
const empty = (text) => '<p class="empty">' + esc(text) + '</p>';
let state = {user:null, content:[], portfolios:[]};
let memberData = {}, adminData = {}, memberTab = 'community', adminTab = 'applications';
let inviteToken = '', unsubscribeToken = '', editContent = null, flashMessage = '';
let joinStep = 0, joinReceipt = '', lastView = '';
let aboutDeckLayout = null;

function setupAboutDeck() {
  const deck = $('[data-about-deck]');
  if (!deck) return;
  const section = deck.closest('.about-section');
  const stage = deck.querySelector('.about-stage');
  const cards = [...deck.querySelectorAll('.about-card')];
  if (!section || !stage || cards.length < 2) return;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const header = $('.header');
  const n = cards.length;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  let metrics = null, ticking = false, resizeTimer = 0;

  function clearDeck() {
    section.classList.remove('deck-on');
    deck.classList.remove('deck-ready');
    stage.setAttribute('tabindex', '0');
    cards.forEach(card => { card.style.transform = ''; card.style.opacity = ''; card.style.zIndex = ''; card.style.pointerEvents = ''; });
    ['--deck-w','--deck-h','--deck-top','--deck-step','--deck-n','--deck-pin'].forEach(prop => deck.style.removeProperty(prop));
  }

  function update() {
    if (!metrics || !deck.classList.contains('deck-ready')) return;
    const p = clamp((metrics.top - deck.getBoundingClientRect().top) / metrics.step, 0, n - 1);
    cards.forEach((card, i) => {
      const out = i < n - 1 ? clamp(p - i, 0, 1) : 0;
      const enter = i > 0 ? 1 - clamp(p - (i - 1), 0, 1) : 0;
      if (out >= 1) {
        card.style.transform = 'translate(-7%, -118%) rotate(-5.5deg) scale(.93)';
        card.style.opacity = '0';
        card.style.pointerEvents = 'none';
      } else if (out > 0) {
        card.style.transform = 'translate(' + (-out * 7).toFixed(2) + '%, ' + (-out * 118).toFixed(2) + '%) rotate(' + (-out * 5.5).toFixed(2) + 'deg) scale(' + (1 - out * 0.07).toFixed(3) + ')';
        card.style.opacity = (out > 0.7 ? clamp(1 - (out - 0.7) / 0.3, 0, 1) : 1).toFixed(3);
        card.style.pointerEvents = out > 0.5 ? 'none' : '';
      } else {
        card.style.transform = 'translateY(' + (enter * 26).toFixed(1) + 'px) scale(' + (1 - enter * 0.065).toFixed(3) + ')';
        card.style.opacity = '1';
        card.style.pointerEvents = '';
      }
      card.style.zIndex = String(n - i);
    });
  }

  function measure() {
    metrics = null;
    if (document.body.classList.contains('join-mode') || !deck.clientWidth) { clearDeck(); return; }
    section.classList.remove('deck-on');
    deck.classList.remove('deck-ready');
    cards.forEach(card => { card.style.transform = ''; card.style.opacity = ''; card.style.zIndex = ''; card.style.pointerEvents = ''; });
    const width = Math.min(Math.floor(deck.clientWidth), 560);
    deck.classList.add('deck-measure');
    deck.style.setProperty('--deck-w', width + 'px');
    let naturalH = 0;
    cards.forEach(card => { naturalH = Math.max(naturalH, Math.ceil(card.getBoundingClientRect().height)); });
    deck.classList.remove('deck-measure');
    const headerH = header ? header.getBoundingClientRect().height : 0;
    const minTop = Math.round(headerH + 10);
    const avail = innerHeight - minTop - 12;
    if (reduce.matches || innerHeight < 520 || naturalH > avail) { clearDeck(); return; }
    const top = Math.max(minTop, Math.round((innerHeight - naturalH) / 2));
    const step = Math.round(clamp(naturalH * 0.62, 230, 400));
    deck.style.setProperty('--deck-h', naturalH + 'px');
    deck.style.setProperty('--deck-top', top + 'px');
    deck.style.setProperty('--deck-step', step + 'px');
    deck.style.setProperty('--deck-n', String(n));
    deck.style.setProperty('--deck-pin', ((n - 1) * step + Math.round(step * 0.5)) + 'px');
    metrics = {top, step, h: naturalH, n};
    section.classList.add('deck-on');
    deck.classList.add('deck-ready');
    stage.removeAttribute('tabindex');
    update();
  }

  addEventListener('scroll', () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => { ticking = false; update(); });
  }, {passive:true});
  addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(measure, 120); });
  addEventListener('load', measure);
  reduce.addEventListener?.('change', measure);
  if (document.fonts?.ready) document.fonts.ready.then(measure).catch(() => {});
  aboutDeckLayout = measure;
  measure();
}

function setMenuOpen(open) {
  const toggle = $('.menu-toggle');
  $('.header').classList.toggle('menu-open', open);
  toggle.setAttribute('aria-expanded', String(open));
  toggle.setAttribute('aria-label', open ? 'Close navigation menu' : 'Open navigation menu');
}

async function api(path, data) {
  const response = await fetch('/api/platform?route=' + encodeURIComponent(path), data === undefined ? {} : {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data)
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.message || 'Something went wrong.');
  return result;
}
function notice(message, error = false) {
  const el = $('#notice');
  el.textContent = message || '';
  el.className = message ? (error ? 'notice error' : 'notice success') : '';
}
function setJoinStep(index, focus = true, direction = 'forward') {
  const form = $('#waitlist');
  const steps = [...form.querySelectorAll('.journey-step')];
  joinStep = Math.max(0, Math.min(index, steps.length - 1));
  form.dataset.direction = direction;
  steps.forEach((step, i) => { step.hidden = i !== joinStep; });
  $('#join-count').textContent = (joinStep + 1) + ' of ' + steps.length;
  $('.journey-track').setAttribute('aria-valuenow', String(joinStep + 1));
  $('#join-progress').style.width = ((joinStep + 1) / steps.length * 100) + '%';
  $('[data-join-back]').hidden = joinStep === 0;
  const next = form.querySelector('.journey-next');
  next.innerHTML = joinStep === steps.length - 1 ? 'Submit application <span aria-hidden="true">↗</span>' : 'Continue <span aria-hidden="true">→</span>';
  $('.journey-hint').textContent = joinStep === steps.length - 1 ? 'Review your answers before submitting' : joinStep === 4 ? 'Use Continue when you’re ready' : 'Press Enter to continue';
  $('#journey-error').hidden = true;
  if (focus) {
    const step = steps[joinStep];
    const field = step.querySelector('input:not([type="checkbox"]), textarea');
    (field && matchMedia('(pointer:fine)').matches ? field : step.querySelector('h2')).focus({preventScroll:true});
  }
}
function validateJoin(all = false) {
  const steps = [...$('#waitlist').querySelectorAll('.journey-step')];
  const indices = all ? steps.map((_, i) => i) : [joinStep];
  for (const i of indices) {
    const invalid = [...steps[i].querySelectorAll('input, textarea')].find(field => !field.checkValidity());
    if (invalid) {
      if (i !== joinStep) setJoinStep(i, false);
      invalid.reportValidity();
      return false;
    }
  }
  return true;
}
function setupReveals() {
  if (!('IntersectionObserver' in window) || matchMedia('(prefers-reduced-motion:reduce)').matches) return;
  const observer = new IntersectionObserver(entries => {
    entries.forEach(entry => {
      if (entry.isIntersecting) { entry.target.classList.add('is-visible'); observer.unobserve(entry.target); }
    });
  }, {threshold:0.08});
  document.querySelectorAll('.public-section').forEach(section => {
    section.classList.add('reveal-ready');
    observer.observe(section);
  });
}
function portfolioCard(p) {
  const projects = p.projects || [];
  return '<article class="tile"><div class="tag">' + esc(p.discipline) + '</div><h3>' + esc(p.name) +
    '</h3><p>' + esc(p.bio) + '</p><p><strong>Skills</strong> ' + esc(p.skills) + '</p>' +
    projects.map(x => '<div class="project"><strong>' + esc(x.title) + '</strong><p>' + esc(x.description) +
      '</p>' + link(x.url, 'View project') + '</div>').join('') + link(p.link, 'Portfolio link') + '</article>';
}
function contentCard(c) {
  return '<article class="tile"><div class="tag">' + esc(c.category) + '</div><h3>' + esc(c.title) +
    '</h3><p>' + esc(c.body) + '</p>' + link(c.link, 'Learn more') + '</article>';
}
async function refresh() {
  state = await api('bootstrap');
  $('#nav').innerHTML = state.user
    ? '<a class="nav-dashboard" href="#member">My dashboard</a>' + (state.user.role === 'admin' ? '<a class="nav-admin" href="#admin">Admin</a>' : '') +
      '<button class="text-button nav-logout" data-action="logout">Log out</button>'
    : '<a href="#login">Log in</a><a class="nav-join" href="#join">Join the waitlist</a>';
  $('.header').classList.toggle('signed-in', Boolean(state.user));
  const join = $('.join-link');
  join.href = state.user ? '#member' : '#join';
  join.innerHTML = state.user ? 'My dashboard <span aria-hidden="true">↗</span>' : 'Join the waitlist <span aria-hidden="true">↘</span>';
  $('#public-portfolios').innerHTML = state.portfolios.map(portfolioCard).join('') || empty('Recommended creative portfolios will appear here.');
  const categories = ['homepage','learning','events','collaboration','agency'];
  $('#public-content').innerHTML = state.content.map(contentCard).join('') ||
    categories.slice(1).map(c => '<article class="tile"><div class="tag">Coming soon</div><h3>' +
      esc(c[0].toUpperCase() + c.slice(1)) + '</h3><p>Updates will appear here when available.</p></article>').join('');
}
async function route() {
  setMenuOpen(false);
  notice(flashMessage);
  flashMessage = '';
  const hash = location.hash.slice(1) || 'home';
  inviteToken = hash.startsWith('invite=') ? hash.slice(7) : '';
  unsubscribeToken = hash.startsWith('unsubscribe=') ? hash.slice(12) : '';
  const section = ['about','past-events'].includes(hash) ? hash : '';
  let view = inviteToken ? 'invite' : unsubscribeToken ? 'unsubscribe' : section ? 'home' : hash;
  if (!['home','join','join-done','login','invite','member','admin','newsletter','unsubscribe'].includes(view)) view = 'home';
  if (view === 'join-done' && !joinReceipt) { location.hash = 'join'; return; }
  if ((view === 'member' || view === 'admin') && !state.user) {
    location.hash = 'login'; return;
  }
  if (view === 'admin' && state.user?.role !== 'admin') { location.hash = 'member'; return; }
  document.querySelectorAll('[data-view]').forEach(el => { el.hidden = el.dataset.view !== view; });
  document.body.classList.toggle('join-mode', view === 'join' || view === 'join-done');
  aboutDeckLayout?.();
  if (view === 'join' && lastView !== 'join') setJoinStep(0, false);
  if (view === 'join-done') $('#join-receipt').textContent = joinReceipt;
  lastView = view;
  document.querySelectorAll('#nav a').forEach(a => {
    if (a.hash === '#' + view) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  if (section) document.getElementById(section)?.scrollIntoView();
  else window.scrollTo(0, 0);
  if (view === 'member') await loadMember();
  if (view === 'admin') await loadAdmin();
}
async function loadMember() {
  memberData = await api('member');
  renderMember();
}
function renderMember() {
  document.querySelectorAll('#member-tabs button').forEach(b => {
    const selected = b.dataset.tab === memberTab;
    b.classList.toggle('selected', selected);
    b.setAttribute('aria-selected', String(selected));
  });
  const panel = $('#member-panel');
  if (memberTab === 'community') {
    panel.innerHTML = '<div class="panel"><h3>Community discussion</h3><form data-form="post">' +
      '<label>Post type<select name="kind"><option value="discussion">Normal discussion · publishes immediately</option>' +
      '<option value="announcement">Announcement · admin review</option><option value="promotion">Advertisement or upcoming programme · admin review</option></select></label>' +
      '<p>Posts containing links or common promotional terms are also sent for review.</p>' +
      '<label>Title<input name="title" maxlength="150" required></label><label>Post<textarea name="body" maxlength="5000" rows="4" required></textarea></label>' +
      '<button>Publish or submit for review</button></form></div><div class="tiles">' +
      (memberData.posts.map(p => '<article class="tile"><div class="tag">' + esc(p.kind) + ' · ' + esc(p.author) +
        '</div><h3>' + esc(p.title) + '</h3><p>' + esc(p.body) + '</p></article>').join('') || empty('No community posts yet.')) + '</div>';
  } else if (memberTab === 'portfolios') {
    panel.innerHTML = '<h3>Creative directory</h3><p>Portfolios shared with members appear here.</p><div class="tiles">' +
      (memberData.portfolios.map(portfolioCard).join('') || empty('No member portfolios yet.')) + '</div>';
  } else {
    const p = memberData.mine[0] || {bio:'',skills:'',link:'',projects:[]};
    panel.innerHTML = '<div class="panel"><h3>My portfolio</h3><p>Saving makes your portfolio visible to members. Public display requires an admin recommendation.</p>' +
      '<form data-form="portfolio"><label>Biography<textarea name="bio" maxlength="1500" rows="4">' + esc(p.bio) +
      '</textarea></label><label>Skills<input name="skills" maxlength="500" value="' + esc(p.skills) +
      '"></label><label>Portfolio or contact link<input name="link" type="url" value="' + esc(p.link) +
      '"></label><div id="projects">' + p.projects.map(projectFields).join('') +
      '</div><button type="button" class="secondary" data-action="add-project">Add project</button><button>Save portfolio</button></form></div>';
  }
}
function projectFields(p = {}) {
  return '<fieldset class="project-fields"><legend>Project</legend><label>Title<input name="project-title" maxlength="150" value="' +
    esc(p.title) + '" required></label><label>Description<textarea name="project-description" maxlength="1500">' +
    esc(p.description) + '</textarea></label><label>Project link<input name="project-url" type="url" value="' +
    esc(p.url) + '"></label><button type="button" class="secondary" data-action="remove-project">Remove project</button></fieldset>';
}
async function loadAdmin() {
  adminData = await api('admin');
  renderAdmin();
}
function renderAdmin() {
  const stats = adminData.stats || {};
  $('#admin-stats').innerHTML = [['registrations','Waitlist registrations'],['members','Active members'],['subscribers','Newsletter & launch subscribers']]
    .map(([key,label]) => '<div class="stat-card"><span>' + esc(label) + '</span><strong>' +
      Number(stats[key] || 0).toLocaleString() + '</strong></div>').join('');
  document.querySelectorAll('#admin-tabs button').forEach(b => {
    const selected = b.dataset.tab === adminTab;
    b.classList.toggle('selected', selected);
    b.setAttribute('aria-selected', String(selected));
  });
  const panel = $('#admin-panel');
  if (adminTab === 'applications') {
    panel.innerHTML = '<h3>Membership applications</h3><div class="stack">' +
      (adminData.applications.map(a => '<article class="tile"><div class="tag">' + esc(a.status) + '</div><h3>' + esc(a.name) +
        '</h3><p>' + esc(a.email) + ' · ' + esc(a.phone) + '</p><p><strong>Discipline</strong> ' + esc(a.discipline) +
        '</p><p><strong>Why join</strong> ' + esc(a.reason) + '</p><p><strong>Creative journey</strong> ' + esc(a.journey) +
        '</p>' + link(a.portfolio, 'Portfolio') + '<div class="actions">' +
        (a.status !== 'active' ? '<button data-action="approve" data-id="' + a.id + '">' +
          (a.status === 'approved' ? 'Resend invitation' : 'Approve & invite') + '</button><button class="secondary" data-action="reject" data-id="' +
          a.id + '">Reject</button>' : '') + '</div></article>').join('') || empty('Applications will appear here.')) + '</div>';
  } else if (adminTab === 'moderation') {
    panel.innerHTML = '<h3>Post moderation</h3><div class="stack">' + (adminData.posts.map(p =>
      '<article class="tile"><div class="tag">' + esc(p.status + ' · ' + p.kind + ' · ' + p.author) +
      '</div><h3>' + esc(p.title) + '</h3><p>' + esc(p.body) + '</p><div class="actions">' +
      (p.status === 'pending' ? '<button data-action="publish-post" data-id="' + p.id +
        '">Approve</button><button class="secondary" data-action="reject-post" data-id="' + p.id + '">Reject</button>' : '') +
      (p.status === 'published' ? '<button class="secondary" data-action="hide-post" data-id="' + p.id + '">Hide post</button>' : '') +
      '</div></article>').join('') || empty('No posts to review.')) + '</div>';
  } else if (adminTab === 'recommendations') {
    panel.innerHTML = '<h3>Portfolio recommendations</h3><p>Recommended portfolios appear on the public homepage.</p><div class="tiles">' +
      (adminData.portfolios.map(p => portfolioCard(p).replace('</article>',
        '<button class="secondary" data-action="recommend" data-id="' + p.account_id + '" data-value="' +
        (p.recommended ? '0' : '1') + '">' + (p.recommended ? 'Remove recommendation' : 'Recommend publicly') + '</button></article>')).join('') ||
      empty('Member portfolios will appear here.')) + '</div>';
  } else if (adminTab === 'content') {
    const c = editContent || {};
    panel.innerHTML = '<div class="panel"><h3>' + (c.id ? 'Edit website content' : 'Add website content') + '</h3>' +
      '<form data-form="content"><label>Category<select name="category">' +
      ['homepage','learning','events','collaboration','agency'].map(x => '<option' + (c.category === x ? ' selected' : '') +
        '>' + x + '</option>').join('') + '</select></label><label>Title<input name="title" maxlength="150" required value="' +
      esc(c.title) + '"></label><label>Body<textarea name="body" maxlength="5000" rows="4" required>' + esc(c.body) +
      '</textarea></label><label>Link (optional)<input name="link" type="url" value="' + esc(c.link) +
      '"></label><label class="consent"><input type="checkbox" name="published"' + (c.published ? ' checked' : '') +
      '><span>Publish on the public homepage</span></label><button>Save content</button>' +
      (c.id ? '<button type="button" class="secondary" data-action="cancel-edit">Cancel edit</button>' : '') + '</form></div>' +
      '<div class="tiles">' + (adminData.content.map(x => '<article class="tile"><div class="tag">' +
      esc(x.category + (x.published ? ' · Published' : ' · Draft')) + '</div><h3>' + esc(x.title) +
      '</h3><p>' + esc(x.body) + '</p><button class="secondary" data-action="edit-content" data-id="' + x.id +
      '">Edit</button></article>').join('') || empty('No content added yet.')) + '</div>';
  } else {
    panel.innerHTML = '<div class="panel"><h3>Launch newsletter</h3><p>Send one launch announcement to active subscribers. Each recipient is sent the announcement once.</p>' +
      (adminData.mailReady ? '' : '<p class="empty">Email delivery is not configured. Set up the email provider before sending.</p>') +
      '<form data-form="launch"><label>Subject<input name="subject" maxlength="150" required value="DraftRoom has launched"></label>' +
      '<label>Message<textarea name="body" maxlength="10000" rows="6" required>DraftRoom is now live. Visit the community to explore what is available.</textarea></label>' +
      '<button' + (adminData.mailReady ? '' : ' disabled') + '>Send launch announcement</button></form></div>';
  }
}
document.addEventListener('submit', async e => {
  const form = e.target;
  if (!form.dataset.form) return;
  e.preventDefault();
  if (form.dataset.form === 'join') {
    if (!validateJoin()) return;
    if (joinStep < 5) { setJoinStep(joinStep + 1); return; }
    if (!validateJoin(true)) return;
  } else if (!form.reportValidity()) return;
  const data = Object.fromEntries(new FormData(form));
  const button = form.querySelector('button:not([type="button"])');
  if (button) button.disabled = true;
  try {
    let result;
    switch (form.dataset.form) {
      case 'join':
        result = await api('join', data); form.reset(); joinReceipt = result.message; location.hash = 'join-done'; break;
      case 'newsletter':
        result = await api('newsletter/subscribe', data); form.reset(); break;
      case 'unsubscribe':
        result = await api('newsletter/unsubscribe', {token:unsubscribeToken}); form.reset(); break;
      case 'launch': {
        if (!window.confirm('Send this launch announcement to all active subscribers?')) return;
        let sent = 0;
        while (true) {
          const batch = await api('admin/launch', data);
          sent += batch.sent;
          notice('Sent ' + sent + '. ' + batch.remaining + ' remaining.');
          if (!batch.remaining || batch.failed || !batch.sent) {
            result = {message:'Sent ' + sent + '. ' + batch.remaining + ' remaining. Retry later if needed.'};
            break;
          }
        }
        break;
      }
      case 'login':
        result = await api('login', data); await refresh(); location.hash = state.user.role === 'admin' ? 'admin' : 'member'; break;
      case 'invite':
        if (data.password !== data.confirm) throw new Error('Passwords do not match.');
        result = await api('invite/accept', {token:inviteToken,password:data.password});
        await refresh(); location.hash = 'member'; break;
      case 'post':
        result = await api('posts', data); await loadMember(); break;
      case 'portfolio':
        data.projects = [...form.querySelectorAll('.project-fields')].map(el => ({
          title:el.querySelector('[name="project-title"]').value,
          description:el.querySelector('[name="project-description"]').value,
          url:el.querySelector('[name="project-url"]').value
        }));
        result = await api('portfolio', data); await loadMember(); break;
      case 'content':
        data.published = data.published === 'on'; if (editContent) data.id = editContent.id;
        result = await api('admin/content', data); editContent = null; await loadAdmin(); await refresh(); break;
    }
    if (result && form.dataset.form !== 'join') notice(result.message);
  } catch (error) {
    if (form.dataset.form === 'join') { const el = $('#journey-error'); el.textContent = error.message; el.hidden = false; }
    else notice(error.message, true);
  }
  finally { if (button) button.disabled = false; }
});
document.addEventListener('input', e => {
  if (e.target.id !== 'join-discipline') return;
  document.querySelectorAll('[data-discipline]').forEach(b => {
    const selected = b.dataset.discipline === e.target.value;
    b.classList.toggle('selected', selected);
    b.setAttribute('aria-pressed', String(selected));
  });
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && $('.header').classList.contains('menu-open')) {
    setMenuOpen(false); $('.menu-toggle').focus();
  }
});
document.addEventListener('click', async e => {
  if (e.target.closest('.skip-link')) { e.preventDefault(); $('#main-content').focus(); return; }
  if (e.target.closest('.menu-toggle')) { setMenuOpen(!$('.header').classList.contains('menu-open')); return; }
  if (e.target.closest('.header-menu a') || !e.target.closest('.header')) setMenuOpen(false);
  if (e.target.closest('[data-join-back]')) { setJoinStep(joinStep - 1, true, 'back'); return; }
  const suggestion = e.target.closest('[data-discipline]');
  if (suggestion) {
    const field = $('#join-discipline'); field.value = suggestion.dataset.discipline;
    document.querySelectorAll('[data-discipline]').forEach(b => { b.classList.toggle('selected', b === suggestion); b.setAttribute('aria-pressed', String(b === suggestion)); });
    if (matchMedia('(pointer:fine)').matches) field.focus({preventScroll:true}); return;
  }
  const tab = e.target.closest('[data-tab]');
  if (tab) {
    if (tab.closest('#member-tabs')) { memberTab = tab.dataset.tab; renderMember(); }
    else { adminTab = tab.dataset.tab; editContent = null; renderAdmin(); }
    notice(''); return;
  }
  const b = e.target.closest('[data-action]');
  if (!b) return;
  const action = b.dataset.action, id = Number(b.dataset.id);
  try {
    let result;
    if (action === 'logout') {
      await api('logout', {}); await refresh(); location.hash = 'home'; return;
    }
    if (action === 'add-project') { $('#projects').insertAdjacentHTML('beforeend', projectFields()); return; }
    if (action === 'remove-project') { b.closest('fieldset').remove(); return; }
    if (action === 'edit-content') { editContent = adminData.content.find(c => c.id === id); renderAdmin(); return; }
    if (action === 'cancel-edit') { editContent = null; renderAdmin(); return; }
    if (action === 'approve' || action === 'reject') result = await api('admin/application', {id,status:action === 'approve' ? 'approved' : 'rejected'});
    if (['publish-post','reject-post','hide-post'].includes(action)) result = await api('admin/post', {id,status:action === 'publish-post' ? 'published' : action === 'reject-post' ? 'rejected' : 'hidden'});
    if (action === 'recommend') result = await api('admin/portfolio', {account_id:id,recommended:b.dataset.value === '1'});
    if (result) {
      await loadAdmin(); await refresh(); notice(result.message);
      if (result.invite_link) {
        const input = document.createElement('input'); input.readOnly = true; input.value = result.invite_link;
        input.setAttribute('aria-label','Invitation link to share privately'); $('#notice').appendChild(input); input.select();
      }
    }
  } catch (error) { notice(error.message, true); }
});
window.addEventListener('hashchange', () => route().catch(e => notice(e.message, true)));
setupReveals();
setupAboutDeck();
refresh().then(route).catch(e => notice(e.message, true));
