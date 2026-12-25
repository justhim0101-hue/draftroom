const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const link = (url, label) => url ? '<a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + esc(label) + ' ↗</a>' : '';
const empty = (text) => '<p class="empty">' + esc(text) + '</p>';
let state = {user:null, content:[], portfolios:[]};
let memberData = {}, adminData = {}, memberTab = 'community', adminTab = 'applications';
let inviteToken = '', editContent = null, flashMessage = '';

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
    : '<a href="#login">Log in</a><a class="nav-join" href="#join">Join</a>';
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
  notice(flashMessage);
  flashMessage = '';
  const hash = location.hash.slice(1) || 'home';
  inviteToken = hash.startsWith('invite=') ? hash.slice(7) : '';
  let view = inviteToken ? 'invite' : hash;
  if (!['home','join','login','invite','member','admin'].includes(view)) view = 'home';
  if ((view === 'member' || view === 'admin') && !state.user) {
    location.hash = 'login'; return;
  }
  if (view === 'admin' && state.user?.role !== 'admin') { location.hash = 'member'; return; }
  document.querySelectorAll('[data-view]').forEach(el => { el.hidden = el.dataset.view !== view; });
  document.querySelectorAll('#nav a').forEach(a => {
    if (a.hash === '#' + view) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  window.scrollTo(0, 0);
  if (view === 'member') await loadMember();
  if (view === 'admin') await loadAdmin();
}
async function loadMember() {
  memberData = await api('member');
  renderMember();
}
function renderMember() {
  document.querySelectorAll('#member-tabs button').forEach(b => b.classList.toggle('selected', b.dataset.tab === memberTab));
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
  document.querySelectorAll('#admin-tabs button').forEach(b => b.classList.toggle('selected', b.dataset.tab === adminTab));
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
  } else {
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
  }
}
document.addEventListener('submit', async e => {
  const form = e.target;
  if (!form.dataset.form) return;
  e.preventDefault();
  if (!form.reportValidity()) return;
  const data = Object.fromEntries(new FormData(form));
  const button = form.querySelector('button:not([type="button"])');
  if (button) button.disabled = true;
  try {
    let result;
    switch (form.dataset.form) {
      case 'join':
        result = await api('join', data); form.reset(); flashMessage = result.message; location.hash = 'home'; break;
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
  } catch (error) { notice(error.message, true); }
  finally { if (button) button.disabled = false; }
});
document.addEventListener('click', async e => {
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
refresh().then(route).catch(e => notice(e.message, true));
