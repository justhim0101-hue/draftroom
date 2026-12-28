# The DraftRoom — first membership release

## Included

- Public homepage, membership application and admin-published content
- Application review, approval or rejection, and invitation-based account creation
- Member login, community discussions, creative directory and portfolio editor
- Member profile photo upload and one-time password recovery links
- Immediate ordinary discussions, with review for announcements and promotions
- Admin portfolio recommendations that control public visibility
- Admin publishing for homepage, learning, events, collaboration and agency updates
- Event and session management with multi-mentor assignments and confirmed attendance
- Delegated attendance access for selected active members

Portfolios are shared with members when saved. An admin can recommend one publicly. Editing a recommended portfolio removes its public recommendation until it is reviewed again. Members choose the post type. Links and common promotional terms also trigger review. Admins can hide published posts.

## Local preview

Run `py server.py --port 8765` from this folder with Python 3.10 or newer. Open http://127.0.0.1:8765/. The local database lives in `data/waitlist.sqlite3` and is excluded from the ZIP.

Create an administrator with `py server.py --create-admin your@email.com`. The command prompts for a name and password. Local invitation emails use SMTP when `SMTP_HOST`, `SMTP_PORT`, `SMTP_FROM` and, if needed, `SMTP_USER` and `SMTP_PASSWORD` are configured. Without email, the admin receives a link to share privately.

## Events, mentors and newsletter

The three supplied event records and posters are seeded into the content table when the database is initialized. Admins can edit or remove them and publish new events, dates, summaries and posters from Admin → Website content. Event changes update the homepage archive without a code change or redeploy.

Admins can add mentors, create online or in-person sessions, associate each session with an event and assign multiple mentors through the `mentor_event_attendance` junction table. Each assigned mentor receives an individual attendance record. Admins can grant an existing active member attendance access. That person can open the online meeting link, check who joined, and record present or absent. The record stores who confirmed it and when. Sessions remain manageable from the admin area.

The Newsletter page records opt-in subscriptions. Application email updates are optional and only enter the mailing list when the applicant checks the consent box. The application receipt itself does not add an address to the newsletter.

Member profile photos are resized in the browser and stored in the database as compressed JPEG data. Event posters use the same browser compression flow. No external image storage bucket is needed for these uploads.

For local email delivery, configure the SMTP variables described above. On Vercel, configure `RESEND_API_KEY`, `MAIL_FROM`, and `APP_BASE_URL`. Password recovery and invitation email delivery require a working provider and sender. Without email configuration, application review and manual invitation-link sharing remain available.

The admin dashboard shows registration, member and subscriber counts. The Newsletter tab lets an administrator compose and explicitly send the launch announcement in batches. Subscribers can unsubscribe using the link in their email. Sending is manual and is never triggered by deployment. Existing waitlist entries are not automatically added to the mailing list.

Membership approval and invitations remain manual. An admin approves each application and sends or privately shares the one-time account invitation.

Run the local newsletter tests with `py -3 -m unittest discover -s tests -v` from this folder. Tests use a temporary database and mocked email delivery.

## Security

Responses include a restrictive Content Security Policy, clickjacking, MIME-sniffing, referrer and permissions headers. API POST requests must be same-origin JSON, and public actions (applications, newsletter subscriptions, password resets, login and invitation acceptance) are rate-limited in the database (`dr_rate_limits`); the hosted API also throttles login attempts by email. Login uses a constant-work password check for unknown accounts. Newsletter and password reset responses do not reveal whether an address is on file. Unsubscribe and password reset tokens are random, single-purpose values. Reset links expire after 30 minutes and invalidate existing sessions when used.

## Vercel deployment

Import this folder as a project using the Other framework preset. The included Node function handles the platform API. Connect a Supabase Postgres database and set `DATABASE_URL` to its transaction-pooler connection string in the project environment variables. Set `APP_BASE_URL` to the public HTTPS origin. For the first administrator, set `ADMIN_EMAIL` and `ADMIN_PASSWORD` (at least 12 characters), then log in with those details. The account is created on first login.

For hosted invitation and password reset emails, set `RESEND_API_KEY` and `MAIL_FROM` to your configured email provider values. Without these, the admin gets a private invitation link to share manually, and users must contact an admin to recover an account. Redeploy after changing environment variables.

The hosted database is separate from the local SQLite preview. Membership accounts are managed by the application. Supabase supplies Postgres storage. The Vercel function has not been tested against a live database or deployed. Test the complete application, invitation and publishing flow in a preview deployment before launch. Review privacy notices, data retention, moderation policy and operational requirements before collecting real applications.

## Scope

Learning, collaboration and agency entries are editorial updates with optional links. Events can be linked to mentor-led sessions and attendance. Dedicated course delivery, event registration, payments and collaboration messaging are future features.
