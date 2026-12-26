# The DraftRoom — first membership release

## Included

- Public homepage, membership application and admin-published content
- Application review, approval or rejection, and invitation-based account creation
- Member login, community discussions, creative directory and portfolio editor
- Immediate ordinary discussions, with review for announcements and promotions
- Admin portfolio recommendations that control public visibility
- Admin publishing for homepage, learning, events, collaboration and agency updates

Portfolios are shared with members when saved. An admin can recommend one publicly. Editing a recommended portfolio removes its public recommendation until it is reviewed again. Members choose the post type. Links and common promotional terms also trigger review. Admins can hide published posts.

## Local preview

Run `py server.py --port 8765` from this folder with Python 3.10 or newer. Open http://127.0.0.1:8765/. The local database lives in `data/waitlist.sqlite3` and is excluded from the ZIP.

Create an administrator with `py server.py --create-admin your@email.com`. The command prompts for a name and password. Local invitation emails use SMTP when `SMTP_HOST`, `SMTP_PORT`, `SMTP_FROM` and, if needed, `SMTP_USER` and `SMTP_PASSWORD` are configured. Without email, the admin receives a link to share privately.

## Community archive and newsletter

The homepage includes the three supplied event posters and an About DraftRoom section. The Newsletter page records opt-in subscriptions. New waitlist registrations also opt in to confirmation and launch emails through the application consent checkbox.

For local email delivery, configure the SMTP variables described above. On Vercel, configure `RESEND_API_KEY`, `MAIL_FROM`, and `APP_BASE_URL`. Without a mail provider, registrations and subscriptions are still recorded and the interface reports that confirmation delivery is unavailable.

The admin dashboard shows registration, member and subscriber counts. The Newsletter tab lets an administrator compose and explicitly send the launch announcement in batches. Subscribers can unsubscribe using the link in their email. Sending is manual and is never triggered by deployment. Existing waitlist entries are not automatically added to the mailing list.

Membership approval and invitations remain manual in this release. Automatic member activation is not implemented.

Run the local newsletter tests with `py -3 -m unittest discover -s tests -v` from this folder. Tests use a temporary database and mocked email delivery.

## Security

Responses include a restrictive Content Security Policy, clickjacking, MIME-sniffing, referrer and permissions headers. API POST requests must be same-origin JSON, and public actions (waitlist join, newsletter subscribe/unsubscribe, login and invitation acceptance) are rate-limited in the database (`dr_rate_limits`); the hosted API also throttles login attempts by email. Login uses a constant-work password check for unknown accounts, and waitlist/newsletter responses do not reveal whether an address is already on file. Unsubscribe tokens are random, single-purpose values sent only in email links.

## Vercel deployment

Import this folder as a project using the Other framework preset. The included Node function handles the platform API. Connect a Supabase Postgres database and set `DATABASE_URL` to its transaction-pooler connection string in the project environment variables. Set `APP_BASE_URL` to the public HTTPS origin. For the first administrator, set `ADMIN_EMAIL` and `ADMIN_PASSWORD` (at least 12 characters), then log in with those details. The account is created on first login.

For hosted invitation emails, set `RESEND_API_KEY` and `MAIL_FROM` to your configured email provider values. Without these, the admin gets a private invitation link to share manually. Redeploy after changing environment variables.

The hosted database is separate from the local SQLite preview. Membership accounts are managed by the application. Supabase supplies Postgres storage. The Vercel function has not been tested against a live database or deployed. Test the complete application, invitation and publishing flow in a preview deployment before launch. Review privacy notices, data retention, moderation policy and operational requirements before collecting real applications.

## Scope

Learning, events, collaboration and agency entries are editorial updates with optional links. Dedicated course delivery, event registration, payments and collaboration messaging are future features. The portfolio editor currently accepts project links and descriptions.
