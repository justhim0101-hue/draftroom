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

## Vercel deployment

Import this folder as a project using the Other framework preset. The included Node function handles the platform API. Connect a Supabase Postgres database and set `DATABASE_URL` to its transaction-pooler connection string in the project environment variables. Set `APP_BASE_URL` to the public HTTPS origin. For the first administrator, set `ADMIN_EMAIL` and `ADMIN_PASSWORD` (at least 12 characters), then log in with those details. The account is created on first login.

For hosted invitation emails, set `RESEND_API_KEY` and `MAIL_FROM` to your configured email provider values. Without these, the admin gets a private invitation link to share manually. Redeploy after changing environment variables.

The hosted database is separate from the local SQLite preview. Membership accounts are managed by the application. Supabase supplies Postgres storage. The Vercel function has not been tested against a live database or deployed. Test the complete application, invitation and publishing flow in a preview deployment before launch. Review privacy notices, data retention, moderation policy and operational requirements before collecting real applications.

## Scope

Learning, events, collaboration and agency entries are editorial updates with optional links. Dedicated course delivery, event registration, payments and collaboration messaging are future features. The portfolio editor currently accepts project links and descriptions.
