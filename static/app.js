const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const link = (url, label) => url ? '<a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + esc(label) + ' ↗</a>' : '';
const empty = (text) => '<p class="empty">' + esc(text) + '</p>';
let state = {user:null, content:[], portfolios:[]};
let memberData = {}, adminData = {}, attendanceData = {}, memberTab = 'community', adminTab = 'applications';
let inviteToken = '', unsubscribeToken = '', resetToken = '', editContent = null, editSession = null, flashMessage = '';
let joinStep = 0, joinReceipt = '', lastView = '';
let aboutDeckLayout = null;
let postAttachments = [];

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
  next.innerHTML = joinStep === steps.length - 1 ? 'Apply to join <span aria-hidden="true">↘</span>' : 'Continue <span aria-hidden="true">→</span>';
  $('.journey-hint').textContent = joinStep === steps.length - 1 ? 'Review your answers before applying' : 'Press Enter to continue';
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
  const initial = String(p.name || '?').trim().slice(0,1).toUpperCase();
  const avatar = p.avatar_url ? '<img class="portfolio-avatar" src="' + esc(p.avatar_url) + '" alt="" width="64" height="64" loading="lazy">' :
    '<span class="portfolio-avatar portfolio-avatar-fallback" aria-hidden="true">' + esc(initial) + '</span>';
  return '<article class="tile portfolio-tile">' + avatar + '<div class="tag">' + esc(p.discipline) + '</div><h3>' + esc(p.name) +
    '</h3><p>' + esc(p.bio) + '</p><p><strong>Skills</strong> ' + esc(p.skills) + '</p>' +
    projects.map(x => '<div class="project"><strong>' + esc(x.title) + '</strong><p>' + esc(x.description) +
      '</p>' + link(x.url, 'View project') + '</div>').join('') + link(p.link, 'Portfolio link') + '</article>';
}
function contentCard(c) {
  const image = c.image_url ? '<img class="content-image" src="' + esc(c.image_url) + '" alt="' + esc(c.title) + '" loading="lazy">' : '';
  return '<article class="tile">' + image + '<div class="tag">' + esc(c.category) + '</div><h3>' + esc(c.title) +
    '</h3><p>' + esc(c.body) + '</p>' + link(c.link, 'Learn more') + '</article>';
}
function renderPostAttachment(att) {
  if (att.type === 'photo') {
    return '<div class="post-attachment photo"><img src="' + esc(att.url) + '" alt="' + esc(att.alt_text || 'Photo') + '" loading="lazy"></div>';
  }
  if (att.type === 'video') {
    return '<div class="post-attachment video"><a href="' + esc(att.url) + '" target="_blank" rel="noopener noreferrer">' +
      '<span class="attach-icon">▶</span><span>Watch video</span><span class="attach-url">' + esc(att.url) + '</span></a></div>';
  }
  return '<div class="post-attachment link"><a href="' + esc(att.url) + '" target="_blank" rel="noopener noreferrer">' +
    '<span class="attach-icon">🔗</span><span>' + esc(att.alt_text || 'Link') + '</span><span class="attach-url">' + esc(att.url) + '</span></a></div>';
}
function renderPostComment(c) {
  return '<div class="post-comment"><div class="comment-meta"><span class="comment-author">' + esc(c.author_name || 'Member') + '</span>' +
    '<span class="comment-time">' + esc(c.created.slice(0,16).replace('T',' ')) + '</span></div>' +
    '<p class="comment-body">' + esc(c.body) + '</p></div>';
}
function renderPost(p) {
  const isLiked = p.user_liked ? ' liked' : '';
  const attachments = (p.attachments || []).map(renderPostAttachment).join('');
  const comments = (p.comments || []).map(renderPostComment).join('');
  return '<article class="post-tile tile" data-post-id="' + p.id + '">' +
    '<div class="tag">' + esc(p.kind) + ' · ' + esc(p.author) + '</div>' +
    '<h3>' + esc(p.title) + '</h3>' +
    '<p>' + esc(p.body) + '</p>' +
    attachments +
    '<div class="post-actions">' +
    '<button type="button" data-action="toggle-like" data-id="' + p.id + '" class="like-btn' + isLiked + '">' +
    '<span>♥</span> <span class="like-count">' + (p.like_count || 0) + '</span></button>' +
    '<button type="button" data-action="add-comment" data-id="' + p.id + '">' +
    '<span>💬</span> <span class="comment-count">' + (p.comment_count || 0) + '</span></button>' +
    '<button type="button" data-action="share-post" data-id="' + p.id + '">' +
    '<span>↗</span> <span class="share-count">' + (p.share_count || 0) + '</span></button>' +
    '</div>' +
    '<div class="post-comments-list" id="comments-' + p.id + '">' + comments + '</div>' +
    '<div class="comment-input-box" id="comment-input-' + p.id + '" hidden>' +
    '<textarea name="comment-body" maxlength="1000" rows="2" placeholder="Write a comment..."></textarea>' +
    '<button type="button" data-action="submit-comment" data-id="' + p.id + '">Post</button>' +
    '<button type="button" data-action="cancel-comment" data-id="' + p.id + '" class="secondary">Cancel</button>' +
    '</div>' +
    '</article>';
}
const MAX_ATTACHMENT_BYTES = 650000;
function attachmentPayloadOK(atts) {
  return JSON.stringify(atts).length <= MAX_ATTACHMENT_BYTES;
}
function renderAttachmentChips() {
  const container = $('#post-attachments');
  if (!container) return;
  container.innerHTML = postAttachments.map((att, i) => {
    if (att.type === 'photo') {
      return '<span class="attach-chip attach-photo"><img src="' + esc(att.url) + '" alt="Attached photo preview">' +
        'Photo <button type="button" data-action="remove-attach" data-index="' + i + '" class="secondary" aria-label="Remove photo">✕</button></span>';
    }
    const icon = att.type === 'video' ? '▶' : '🔗';
    const label = att.type === 'video' ? 'Video' : 'Link';
    return '<span class="attach-chip">' + icon + ' ' + esc(label) +
      '<button type="button" data-action="remove-attach" data-index="' + i + '" class="secondary">✕</button></span>';
  }).join('');
}
function eventCard(c) {
  const date = c.event_date instanceof Date ? c.event_date.toISOString().slice(0,10) : String(c.event_date || '').slice(0,10);
  const displayDate = date ? new Intl.DateTimeFormat('en-GB', {day:'numeric',month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(date + 'T00:00:00Z')) : '';
  const image = c.image_url ? '<img src="' + esc(c.image_url) + '" alt="Event poster for ' + esc(c.title) + '" loading="lazy" width="828" height="1024">' : '';
  return '<article class="event-card">' + image + '<div class="event-copy"><time datetime="' + esc(date) + '">' + esc(displayDate) + '</time><h3>' + esc(c.title) + '</h3><p>' + esc(c.body) + '</p>' + link(c.link,'Event details') + '</div></article>';
}
function inputDateTime(value) {
  if (value instanceof Date) return value.toISOString().slice(0,16);
  return String(value || '').replace(' ','T').slice(0,16);
}
async function compressImage(file, maxSide, maxBytes, square = false) {
  if (!file) return '';
  if (!['image/jpeg','image/png','image/webp'].includes(file.type) || file.size > 10 * 1024 * 1024)
    throw new Error('Choose a JPG, PNG, or WebP image smaller than 10 MB.');
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1,maxSide/Math.max(bitmap.width,bitmap.height));
  const width = Math.max(1,Math.round(bitmap.width*scale)), height = Math.max(1,Math.round(bitmap.height*scale));
  const canvas = document.createElement('canvas'); canvas.width = square ? maxSide : width; canvas.height = square ? maxSide : height;
  const ctx = canvas.getContext('2d'); ctx.fillStyle = '#ffffff'; ctx.fillRect(0,0,canvas.width,canvas.height);
  if (square) {
    const side = Math.min(bitmap.width, bitmap.height), sx = (bitmap.width - side) / 2, sy = (bitmap.height - side) / 2;
    ctx.drawImage(bitmap,sx,sy,side,side,0,0,maxSide,maxSide);
  } else ctx.drawImage(bitmap,0,0,width,height);
  bitmap.close?.();
  let blob = null;
  for (const quality of [0.82,0.72,0.62,0.52]) {
    blob = await new Promise(resolve => canvas.toBlob(resolve,'image/jpeg',quality));
    if (blob && blob.size <= maxBytes) break;
  }
  if (!blob || blob.size > maxBytes) throw new Error('This image is too large after compression. Choose a smaller image.');
  return await new Promise((resolve,reject) => {
    const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(new Error('Could not read that photo.')); reader.readAsDataURL(blob);
  });
}
function renderPublicContent() {
  const all = state.content || [];
  const events = all.filter(c => c.category === 'events');
  const eventGrid = $('#public-events'), eventSection = $('#past-events');
  if (eventGrid) eventGrid.innerHTML = events.map(eventCard).join('');
  if (eventSection) eventSection.hidden = events.length === 0;
  document.querySelectorAll('a[href="#past-events"]').forEach(a => { a.hidden = events.length === 0; });
  for (const category of ['homepage','learning','collaboration','agency']) {
    const section = document.querySelector('[data-content-section="' + category + '"]');
    if (!section) continue;
    const items = all.filter(c => c.category === category);
    const grid = section.querySelector('.tiles');
    if (!grid) continue;
    grid.innerHTML = items.map(contentCard).join('');
    section.hidden = items.length === 0;
  }
}
async function refresh() {
  state = await api('bootstrap');
  $('#nav').innerHTML = state.user
    ? (state.user.role === 'attendance_manager' ? '<a class="nav-dashboard" href="#member">My dashboard</a><a class="nav-attendance" href="#attendance">Mentor attendance</a>' : '<a class="nav-dashboard" href="#member">My dashboard</a>') +
      (state.user.role === 'admin' ? '<a class="nav-admin" href="#admin">Admin</a>' : '') +
      '<button class="text-button nav-logout" data-action="logout">Log out</button>'
    : '<a href="#login">Log in</a><a class="nav-join" href="#join">Apply to join</a>';
  $('.header').classList.toggle('signed-in', Boolean(state.user));
  const join = $('.join-link');
  join.href = state.user ? '#member' : '#join';
  join.innerHTML = state.user ? 'My dashboard <span aria-hidden="true">↗</span>' : 'Apply to join <span aria-hidden="true">↘</span>';
  const portfolios = state.portfolios || [];
  const portfolioGrid = $('#public-portfolios'), portfolioSection = $('#public-portfolios-section');
  if (portfolioGrid) portfolioGrid.innerHTML = portfolios.map(portfolioCard).join('');
  if (portfolioSection) portfolioSection.hidden = portfolios.length === 0;
  renderPublicContent();
}
async function route() {
  setMenuOpen(false);
  notice(flashMessage);
  flashMessage = '';
  const hash = location.hash.slice(1) || 'home';
  inviteToken = hash.startsWith('invite=') ? hash.slice(7) : '';
  unsubscribeToken = hash.startsWith('unsubscribe=') ? hash.slice(12) : '';
  resetToken = hash.startsWith('reset=') ? hash.slice(6) : '';
  const section = ['about','past-events'].includes(hash) ? hash : '';
  const sharedPostId = hash.startsWith('post=') ? Number(hash.slice(5)) : 0;
  let view = inviteToken ? 'invite' : unsubscribeToken ? 'unsubscribe' : section ? 'home' : sharedPostId ? 'member' : hash;
  if (resetToken) view = 'reset-password';
  if (!['home','join','join-done','login','invite','member','admin','attendance','newsletter','unsubscribe','forgot-password','reset-password'].includes(view)) view = 'home';
  if (view === 'reset-password' && !resetToken) { location.hash = 'forgot-password'; return; }
  if (view === 'join-done' && !joinReceipt) { location.hash = 'join'; return; }
  if ((view === 'member' || view === 'admin') && !state.user) {
    location.hash = 'login'; return;
  }
  if (view === 'admin' && state.user?.role !== 'admin') { location.hash = state.user?.role === 'attendance_manager' ? 'attendance' : 'member'; return; }
  if (view === 'attendance' && !['admin','attendance_manager'].includes(state.user?.role)) { location.hash = 'member'; return; }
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
  if (view === 'member') {
    if (sharedPostId) memberTab = 'community';
    await loadMember();
    if (sharedPostId) {
      const el = document.querySelector('.post-tile[data-post-id="' + sharedPostId + '"]');
      if (el) { el.scrollIntoView({behavior:'smooth',block:'center'}); el.classList.add('post-highlight'); }
    }
  }
  if (view === 'admin') await loadAdmin();
  if (view === 'attendance') await loadAttendance();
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
      '<label>Title<input name="title" maxlength="150" required></label>' +
      '<label>Post<textarea name="body" maxlength="5000" rows="4" required></textarea></label>' +
      '<label>Showcase your work — add photos, videos, or links</label>' +
      '<div class="attachments-chip" id="post-attachments"></div>' +
      '<label>Photos / images <span class="optional">(optional, JPG, PNG, or WebP up to 10 MB each)</span>' +
      '<input name="photo_file" type="file" accept="image/jpeg,image/png,image/webp" multiple></label>' +
      '<label>Video link<input name="video_url" type="url" placeholder="https://youtube.com/watch?v=..."></label>' +
      '<div class="attachment-picker"><button type="button" data-action="add-video">▶ Add video link</button></div>' +
      '<label>Web link<input name="web_url" type="url" placeholder="https://your-portfolio.com"></label>' +
      '<div class="attachment-picker"><button type="button" data-action="add-link">🔗 Add web link</button></div>' +
      '<button>Publish or submit for review</button>' +
      '</form></div><div class="tiles" id="community-posts">' +
      (memberData.posts.map(renderPost).join('') || empty('No community posts yet.')) + '</div>';
  } else if (memberTab === 'portfolios') {
    panel.innerHTML = '<h3>Creative directory</h3><p>Portfolios shared with members appear here.</p><div class="tiles">' +
      (memberData.portfolios.map(portfolioCard).join('') || empty('No member portfolios yet.')) + '</div>';
  } else {
    const p = memberData.mine[0] || {bio:'',skills:'',link:'',projects:[]};
    panel.innerHTML = '<div class="panel"><h3>My portfolio</h3><p>Saving makes your portfolio visible to members. Public display requires an admin recommendation.</p>' +
      '<form data-form="portfolio"><label>Biography<textarea name="bio" maxlength="1500" rows="4">' + esc(p.bio) +
      '</textarea></label><label>Skills<input name="skills" maxlength="500" value="' + esc(p.skills) +
      '"></label><input type="hidden" name="avatar_url" value="' + esc(p.avatar_url) + '"><label>Profile photo <span class="optional">(optional, JPG, PNG, or WebP up to 10 MB)</span><input name="avatar_file" type="file" accept="image/jpeg,image/png,image/webp"></label>' +
      (p.avatar_url ? '<img class="profile-photo-preview" data-avatar-preview src="' + esc(p.avatar_url) + '" alt="Current profile photo" width="96" height="96">' : '<div class="profile-photo-preview avatar-placeholder" data-avatar-placeholder aria-hidden="true">' + esc(String(state.user?.name || '?').trim().slice(0,1).toUpperCase()) + '</div>') +
      '<label>Portfolio or contact link<input name="link" type="url" value="' + esc(p.link) +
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
async function loadAttendance() {
  attendanceData = state.user?.role === 'admin' ? {sessions:adminData.sessions || [],attendance:adminData.attendance || []} : await api('attendance');
  renderAttendance();
}
function attendanceRows(rows) {
  return rows.map(a => '<article class="attendance-row"><div class="attendance-person"><strong>' + esc(a.mentor_name) +
    '</strong><span>' + esc(a.mentor_email) + '</span></div><div class="attendance-state"><span class="tag">' + esc(a.status) + '</span>' +
    (a.confirmed_at ? '<small>Confirmed by ' + esc(a.confirmer_name || 'staff') + ' · ' + esc(a.confirmed_at) + '</small>' : '<small>Awaiting confirmation</small>') +
    '</div><div class="actions"><button type="button" data-action="attendance-mark" data-id="' + a.id + '" data-status="present">Present</button>' +
    '<button type="button" class="secondary" data-action="attendance-mark" data-id="' + a.id + '" data-status="absent">Absent</button>' +
    (a.status !== 'assigned' ? '<button type="button" class="secondary" data-action="attendance-mark" data-id="' + a.id + '" data-status="assigned">Clear</button>' : '') +
    '</div></article>').join('');
}
function renderAttendance() {
  const panel = $('#attendance-panel');
  if (!attendanceData.sessions?.length) { panel.innerHTML = empty('No sessions have been scheduled yet.'); return; }
  panel.innerHTML = attendanceData.sessions.map(s => {
    const rows = attendanceData.attendance.filter(a => Number(a.session_id) === Number(s.id));
    return '<section class="attendance-session"><div class="attendance-session-heading"><div><div class="eyebrow">' + esc(s.mode) + (s.event_title ? ' · ' + esc(s.event_title) : '') +
      '</div><h3>' + esc(s.title) + '</h3><p>' + esc(s.starts_at) + (s.mode === 'in-person' && s.location ? ' · ' + esc(s.location) : '') + '</p></div>' + (s.mode === 'online' && s.meeting_url ? link(s.meeting_url,'Open meeting') : '') +
      '</div><div class="attendance-list">' + (rows.length ? attendanceRows(rows) : empty('No mentors are assigned to this session yet.')) + '</div></section>';
  }).join('');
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
      '</div><h3>' + esc(p.title) + '</h3><p>' + esc(p.body) + '</p>' +
      (p.attachments || []).map(renderPostAttachment).join('') + '<div class="actions">' +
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
      '<form data-form="content"><label>Category<select name="category" data-content-category>' +
      ['homepage','learning','events','collaboration','agency'].map(x => '<option' + (c.category === x ? ' selected' : '') +
        '>' + x + '</option>').join('') + '</select></label><label>Title<input name="title" maxlength="150" required value="' +
      esc(c.title) + '"></label><label>Body<textarea name="body" maxlength="5000" rows="4" required>' + esc(c.body) +
      '</textarea></label><label>Link (optional)<input name="link" type="url" value="' + esc(c.link) +
      '"></label><input type="hidden" name="image_url" value="' + esc(c.image_url) +
      '"><label>Image <span class="optional">(optional, JPG, PNG, or WebP up to 10 MB — appears on the card)</span><input name="event_image_file" type="file" accept="image/jpeg,image/png,image/webp"></label>' +
      '<div class="image-preview-wrap"' + (c.image_url ? '' : ' hidden') + '>' +
      (c.image_url ? '<img class="event-image-preview" data-event-image-preview src="' + esc(c.image_url) +
        '" alt="Current image preview" width="160" height="200">' : '') +
      '<button type="button" class="secondary" data-action="remove-content-image">Remove image</button></div>' +
      '<div class="event-fields" data-event-fields' + (c.category === 'events' ? '' : ' hidden') +
      '><label>Event date<input name="event_date" type="date" value="' + esc(c.event_date) + '"' + (c.category === 'events' ? ' required' : '') +
      '></label></div><label class="consent"><input type="checkbox" name="published"' + (c.published ? ' checked' : '') +
      '><span>Publish on the public homepage</span></label><button>Save content</button>' +
      (c.id ? '<button type="button" class="secondary" data-action="cancel-edit">Cancel edit</button>' : '') + '</form></div>' +
      '<div class="tiles">' + (adminData.content.map(x => '<article class="tile">' +
      (x.image_url ? '<img class="content-image" src="' + esc(x.image_url) + '" alt="' + esc(x.title) + '" loading="lazy">' : '') +
      '<div class="tag">' + esc(x.category + (x.published ? ' · Published' : ' · Draft')) + '</div><h3>' + esc(x.title) +
      '</h3><p>' + esc(x.body) + '</p>' + (x.event_date ? '<p><strong>Event date</strong> ' + esc(x.event_date) + '</p>' : '') +
      '<div class="actions"><button class="secondary" data-action="edit-content" data-id="' + x.id +
      '">Edit</button><button class="danger-button" data-action="delete-content" data-id="' + x.id +
      '">Remove</button></div></article>').join('') || empty('No content added yet.')) + '</div>';
  } else if (adminTab === 'attendance') {
    const activeMentors = adminData.mentors.filter(m => m.active);
    const sessions = adminData.sessions || [];
    const events = adminData.content.filter(c => c.category === 'events');
    const members = adminData.accounts || [];
    const managers = members.filter(a => a.role === 'attendance_manager');
    const currentSession = editSession || {};
    panel.innerHTML = '<div class="attendance-admin-grid"><div class="panel"><h3>Add a mentor</h3><form data-form="mentor"><label>Name<input name="name" maxlength="100" required></label><label>Email address<input name="email" type="email" autocomplete="email" maxlength="254" required></label><label>Creative focus<input name="focus" maxlength="150" placeholder="e.g. Film and photography" autocomplete="off"></label><button>Add mentor</button></form></div>' +
      '<div class="panel"><h3>' + (currentSession.id ? 'Edit a session' : 'Create a session') + '</h3><form data-form="session"><label>Session title<input name="title" maxlength="150" required value="' + esc(currentSession.title) + '"></label><label>Related event <span class="optional">(optional)</span><select name="event_id"><option value="">No linked event</option>' +
      events.map(x => '<option value="' + x.id + '"' + (Number(currentSession.event_id) === Number(x.id) ? ' selected' : '') + '>' + esc(x.title) + '</option>').join('') + '</select></label><label>Date and time<input name="starts_at" type="datetime-local" value="' + esc(inputDateTime(currentSession.starts_at)) + '" required></label><label>Session format<select name="mode" data-session-mode><option value="online"' + (currentSession.mode !== 'in-person' ? ' selected' : '') + '>Online</option><option value="in-person"' + (currentSession.mode === 'in-person' ? ' selected' : '') + '>In person</option></select></label><div data-meeting-fields' + (currentSession.mode === 'in-person' ? ' hidden' : '') + '><label>Meeting link<input name="meeting_url" type="url" placeholder="https://" value="' + esc(currentSession.meeting_url) + '"' + (currentSession.mode === 'in-person' ? '' : ' required') + '></label></div><div data-location-fields' + (currentSession.mode === 'in-person' ? '' : ' hidden') + '><label>Location<input name="location" maxlength="200" autocomplete="off" value="' + esc(currentSession.location) + '"' + (currentSession.mode === 'in-person' ? ' required' : '') + '></label></div><button>' + (currentSession.id ? 'Save session' : 'Create session') + '</button>' + (currentSession.id ? '<button type="button" class="secondary" data-action="cancel-session-edit">Cancel edit</button>' : '') + '</form></div></div>' +
      '<div class="panel"><h3>Attendance access</h3><p>Grant an existing active member permission to confirm mentor attendance.</p><form data-form="attendance-access"><label>Member<select name="account_id" required><option value="">Choose a member</option>' +
      members.map(a => '<option value="' + a.id + '">' + esc(a.name + ' · ' + a.email + (a.role === 'attendance_manager' ? ' · has access' : '')) + '</option>').join('') +
      '</select></label><div class="actions"><button name="enabled" value="true">Grant access</button><button type="button" class="secondary" data-action="revoke-attendance-access">Remove access</button></div></form>' +
      (managers.length ? '<p class="access-list"><strong>Current checkers</strong> ' + managers.map(a => esc(a.name)).join(', ') + '</p>' : '') + '</div>' +
      '<div class="panel"><h3>Mentor list</h3>' + (adminData.mentors.length ? '<div class="stack">' + adminData.mentors.map(m => '<article class="mentor-row"><div><strong>' + esc(m.name) + '</strong><span>' + esc(m.email) + (m.focus ? ' · ' + esc(m.focus) : '') + '</span></div><span class="tag">' + (m.active ? 'Active' : 'Inactive') + '</span><button type="button" class="secondary" data-action="toggle-mentor" data-id="' + m.id + '" data-active="' + (m.active ? '0' : '1') + '">' + (m.active ? 'Deactivate' : 'Reactivate') + '</button></article>').join('') + '</div>' : empty('Add mentors before creating assignments.')) + '</div>' +
      '<div class="panel"><h3>Sessions and mentor assignments</h3>' + (sessions.length ? '<div class="stack">' + sessions.map(s => {
        const assigned = (adminData.attendance || []).filter(a => Number(a.session_id) === Number(s.id));
        return '<article class="tile session-admin-card"><div class="tag">' + esc(s.mode) + '</div><h3>' + esc(s.title) + '</h3><p>' + esc(s.starts_at) + (s.event_title ? ' · ' + esc(s.event_title) : '') + '</p><button type="button" class="secondary" data-action="edit-session" data-id="' + s.id + '">Edit session</button><form data-form="assign-mentors" data-session-id="' + s.id + '"><fieldset><legend>Assign mentors</legend>' +
          (activeMentors.map(m => '<label class="mentor-choice"><input type="checkbox" name="mentor_id" value="' + m.id + '"' + (assigned.some(a => Number(a.mentor_id) === Number(m.id)) ? ' checked' : '') + '><span>' + esc(m.name) + '</span></label>').join('') || '<p class="empty">Add an active mentor first.</p>') +
          '<button' + (activeMentors.length ? '' : ' disabled') + '>Save mentor assignments</button></form><div class="attendance-list">' + (assigned.length ? attendanceRows(assigned) : empty('No attendance records yet.')) + '</div></article>';
      }).join('') + '</div>' : empty('Create a session to start assigning mentors.')) + '</div>';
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
    const steps = [...form.querySelectorAll('.journey-step')];
    if (joinStep < steps.length - 1) { setJoinStep(joinStep + 1); return; }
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
        result = await api('login', data); await refresh();
        if (!location.hash.startsWith('#post=')) location.hash = state.user.role === 'admin' ? 'admin' : 'member';
        else await route();
        break;
      case 'password-reset-request':
        result = await api('password-reset/request', data); form.reset(); break;
      case 'password-reset':
        if (data.password !== data.confirm) throw new Error('Passwords do not match.');
        result = await api('password-reset/complete', {token:resetToken,password:data.password});
        form.reset(); location.hash = 'login'; break;
      case 'invite':
        if (data.password !== data.confirm) throw new Error('Passwords do not match.');
        result = await api('invite/accept', {token:inviteToken,password:data.password});
        await refresh(); location.hash = 'member'; break;
      case 'post': {
        const atts = [...postAttachments];
        for (const file of [...(form.elements.photo_file?.files || [])]) {
          atts.push({type:'photo',url:await compressImage(file,1200,360000,false),alt_text:''});
        }
        if (atts.length > 8 || !attachmentPayloadOK(atts)) throw new Error('Attachments exceed the limit for a post.');
        data.attachments = JSON.stringify(atts);
        delete data.photo_file;
        result = await api('posts', data);
        postAttachments = [];
        renderAttachmentChips();
        await loadMember(); break;
      }
      case 'portfolio':
        data.avatar_url = await compressImage(form.elements.avatar_file.files[0],512,300000,true) || data.avatar_url || '';
        delete data.avatar_file;
        data.projects = [...form.querySelectorAll('.project-fields')].map(el => ({
          title:el.querySelector('[name="project-title"]').value,
          description:el.querySelector('[name="project-description"]').value,
          url:el.querySelector('[name="project-url"]').value
        }));
        result = await api('portfolio', data); await loadMember(); break;
      case 'content':
        data.published = data.published === 'on'; if (editContent) data.id = editContent.id;
        data.image_url = await compressImage(form.elements.event_image_file?.files?.[0],1280,360000,false) || data.image_url || '';
        delete data.event_image_file;
        if (data.category !== 'events') data.event_date = '';
        result = await api('admin/content', data); editContent = null; await loadAdmin(); await refresh(); break;
      case 'mentor':
        result = await api('admin/mentor', data); await loadAdmin(); break;
      case 'session':
        if (editSession) data.id = editSession.id;
        result = await api('admin/session', data); editSession = null; await loadAdmin(); break;
      case 'assign-mentors':
        data.session_id = form.dataset.sessionId;
        data.mentor_ids = [...form.querySelectorAll('[name="mentor_id"]:checked')].map(input => input.value);
        result = await api('admin/session/mentors', data); await loadAdmin(); break;
      case 'attendance-access':
        result = await api('admin/attendance-access', {account_id:data.account_id,enabled:data.enabled === 'true'}); await loadAdmin(); break;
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
document.addEventListener('change', e => {
  if (e.target.matches('[data-content-category]')) {
    const form = e.target.closest('form'), isEvent = e.target.value === 'events';
    const fields = form.querySelector('[data-event-fields]');
    fields.hidden = !isEvent;
    form.elements.event_date.required = isEvent;
  }
  if (e.target.matches('[data-session-mode]')) {
    const form = e.target.closest('form'), online = e.target.value === 'online';
    form.querySelector('[data-meeting-fields]').hidden = !online;
    form.querySelector('[data-location-fields]').hidden = online;
    form.elements.meeting_url.required = online;
    form.elements.location.required = !online;
  }
  if (e.target.matches('[name="avatar_file"], [name="event_image_file"]') && e.target.files[0]) {
    const file = e.target.files[0];
    if (!['image/jpeg','image/png','image/webp'].includes(file.type) || file.size > 10 * 1024 * 1024) {
      e.target.value = ''; notice('Choose a JPG, PNG, or WebP image smaller than 10 MB.', true); return;
    }
    const isAvatar = e.target.name === 'avatar_file';
    if (isAvatar) {
      const preview = e.target.form.querySelector('[data-avatar-preview], [data-avatar-placeholder]');
      if (preview) {
        const image = document.createElement('img'); image.className = 'profile-photo-preview';
        image.dataset.avatarPreview = ''; image.alt = 'Selected profile photo preview';
        image.width = 96; image.height = 96; image.src = URL.createObjectURL(file); preview.replaceWith(image);
      }
    } else {
      const wrap = e.target.form.querySelector('.image-preview-wrap');
      if (wrap) {
        let image = wrap.querySelector('[data-event-image-preview]');
        if (!image) {
          image = document.createElement('img'); image.className = 'event-image-preview'; image.dataset.eventImagePreview = '';
          wrap.prepend(image);
        }
        image.alt = 'Selected image preview'; image.width = 160; image.height = 200; image.src = URL.createObjectURL(file);
        wrap.hidden = false;
      }
    }
  }
  if (e.target.name === 'photo_file' && e.target.files.length) {
    const files = [...e.target.files];
    e.target.value = '';
    (async () => {
      for (const file of files) {
        if (!['image/jpeg','image/png','image/webp'].includes(file.type) || file.size > 10 * 1024 * 1024) {
          notice('Choose a JPG, PNG, or WebP image smaller than 10 MB.', true); continue;
        }
        if (postAttachments.length >= 8) { notice('You can add up to 8 attachments per post.', true); break; }
        const dataUrl = await compressImage(file, 1200, 360000, false);
        const next = [...postAttachments, {type:'photo',url:dataUrl,alt_text:''}];
        if (!attachmentPayloadOK(next)) { notice('Attachments exceed the size limit for a post. Try fewer or smaller photos.', true); break; }
        postAttachments = next;
        renderAttachmentChips();
      }
    })().catch(err => notice(err.message, true));
  }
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
    else { adminTab = tab.dataset.tab; editContent = null; editSession = null; renderAdmin(); }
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
    if (action === 'edit-session') { editSession = adminData.sessions.find(s => Number(s.id) === id); adminTab = 'attendance'; renderAdmin(); return; }
    if (action === 'cancel-session-edit') { editSession = null; renderAdmin(); return; }
    if (action === 'delete-content') {
      if (!window.confirm('Remove this content from DraftRoom? This cannot be undone.')) return;
      result = await api('admin/content/delete', {id});
      if (editContent?.id === id) editContent = null;
    }
    if (action === 'attendance-mark') result = await api('attendance/mark', {attendance_id:id,status:b.dataset.status});
    if (action === 'toggle-mentor') {
      const mentor = adminData.mentors.find(m => Number(m.id) === id);
      if (mentor) result = await api('admin/mentor', {...mentor,active:b.dataset.active === '1'});
    }
    if (action === 'revoke-attendance-access') {
      const accountId = Number(b.form.elements.account_id.value);
      if (!accountId) throw new Error('Choose a member first.');
      result = await api('admin/attendance-access', {account_id:accountId,enabled:false});
    }
    if (action === 'approve' || action === 'reject') result = await api('admin/application', {id,status:action === 'approve' ? 'approved' : 'rejected'});
    if (['publish-post','reject-post','hide-post'].includes(action)) result = await api('admin/post', {id,status:action === 'publish-post' ? 'published' : action === 'reject-post' ? 'rejected' : 'hidden'});
    if (action === 'recommend') result = await api('admin/portfolio', {account_id:id,recommended:b.dataset.value === '1'});
    if (action === 'remove-content-image') {
      const form = b.closest('form[data-form="content"]');
      if (form) {
        form.elements.image_url.value = '';
        if (form.elements.event_image_file) form.elements.event_image_file.value = '';
        const wrap = form.querySelector('.image-preview-wrap');
        if (wrap) {
          const img = wrap.querySelector('[data-event-image-preview]');
          if (img) img.remove();
          wrap.hidden = true;
        }
      }
      return;
    }
    if (action === 'add-photo') { document.querySelector('form[data-form="post"] input[name="photo_file"]')?.click(); return; }
    if (action === 'remove-attach') { postAttachments.splice(Number(b.dataset.index), 1); renderAttachmentChips(); return; }
    if (action === 'add-video' || action === 'add-link') {
      const input = document.querySelector('form[data-form="post"] input[name="' + (action === 'add-video' ? 'video_url' : 'web_url') + '"]');
      const url = (input?.value || '').trim();
      if (!/^https?:\/\/\S+$/i.test(url) || url.length > 2048) { notice('Enter a valid http(s) link.', true); return; }
      if (postAttachments.length >= 8) { notice('You can add up to 8 attachments per post.', true); return; }
      const next = [...postAttachments, {type:action === 'add-video' ? 'video' : 'link',url,alt_text:''}];
      if (!attachmentPayloadOK(next)) { notice('Attachments exceed the size limit for a post.', true); return; }
      postAttachments = next;
      input.value = '';
      renderAttachmentChips(); return;
    }
    if (action === 'toggle-like') {
      const el = b.closest('.post-tile'); const postId = Number(el?.dataset.postId || id);
      result = await api('posts/like', {post_id: postId});
      if (result && result.liked !== undefined) {
        const likeBtn = el.querySelector('.like-btn'); likeBtn.classList.toggle('liked', result.liked);
        const likeCount = likeBtn.querySelector('.like-count');
        likeCount.textContent = String(Number(likeCount.textContent || 0) + (result.liked ? 1 : -1));
      }
      return;
    }
    if (action === 'add-comment') {
      const box = document.getElementById('comment-input-' + id);
      if (box) { box.hidden = !box.hidden; if (!box.hidden) box.querySelector('textarea').focus(); }
      return;
    }
    if (action === 'submit-comment') {
      const box = document.getElementById('comment-input-' + id);
      const textarea = box?.querySelector('textarea'); const body = textarea?.value?.trim();
      if (!body) return;
      result = await api('posts/comment', {post_id: id, body});
      if (result) { textarea.value = ''; box.hidden = true; await loadMember(); }
      return;
    }
    if (action === 'cancel-comment') {
      const box = document.getElementById('comment-input-' + id);
      if (box) { box.querySelector('textarea').value = ''; box.hidden = true; }
      return;
    }
    if (action === 'share-post') {
      result = await api('posts/share', {post_id: id});
      if (result) {
        const shareCount = b.querySelector('.share-count');
        shareCount.textContent = String(Number(shareCount.textContent || 0) + 1);
        const url = location.origin + location.pathname + '#post=' + id;
        try { await navigator.clipboard.writeText(url); notice('Link copied to clipboard.'); }
        catch { prompt('Copy this link:', url); }
      }
      return;
    }
    if (result) {
      if (state.user?.role === 'admin') await loadAdmin();
      else if (state.user?.role === 'attendance_manager') await loadAttendance();
      await refresh(); notice(result.message);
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
