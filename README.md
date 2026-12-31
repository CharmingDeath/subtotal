# Subtotal

Subtotal is a minimal subscription tracker with personal accounts. Each person signs up with their email and sees only their own subscriptions: monthly and yearly totals, the next payment, and each subscription in its own currency.

## How it works

- `index.html` is the whole website: one static page, with no build step.
- Accounts and data use [Supabase](https://supabase.com) (free tier), which handles email sign-up, email confirmation, password resets and sessions.
- `supabase/schema.sql` creates the tables. Row level security means each account can only read and change its own rows, so the public key in `index.html` is safe to publish.
- The feature tour ("See how it works") is part of `index.html`: a phone that loops through nine features, with a box for each; a tapped box holds and replays until it is tapped again. On wide screens it sits on the welcome page; on phones, and from the account sheet once logged in, it opens as a sheet. Its pictures are real screenshots of the app in `assets/tour/` and are fetched only when the tour shows them. On a Mac the tour shows the Mac app's own window on a display (`assets/tour/mac-*.jpg`), with the picked-out parts moved to where they sit in that window; an iPad that calls itself a Mac keeps the phone tour, and so does every other computer.
- `faq.html` answers common questions and is the only page with the owner's contact email. `privacy.html` is the privacy notice.
- `stats.html` is the owner-only stats page (visits, sign-ups, active users, and a support list of accounts). It sends everyone else to the home page, refreshes every 5 seconds, and is reached from the owner's account sheet.
- `supabase/stats.sql` adds what the stats page needs: an anonymous daily visit tally (no cookies or IP addresses), each profile's last active date, and the owner-only `get_stats()` and `get_accounts()` functions. Run it after `schema.sql`.
- `vendor/supabase-2.45.4.js` is the Supabase client library, served from this site rather than a CDN (MIT licence in `vendor/supabase-LICENSE`).
- Until the keys are added, the page runs in preview mode with sample data in the browser.

## Account safeguards

- Real email accounts with email confirmation and password-reset emails (Supabase Auth).
- Strong passwords required: 10+ characters, letters and numbers, upper and lower case.
- "Remember me": on keeps you logged in on that device; off logs you out when the browser closes.
- Row level security on every table, no access for signed-out visitors, rows can't be moved to another account, and at most 500 subscriptions per account.
- Login errors never reveal whether an email has an account, and the reset form gives the same answer either way.
- Content Security Policy, no third-party scripts, and all user text escaped before display.

## Hosting: GitHub Pages and your own domain

The site is plain static files, so GitHub Pages hosts it for free. No other platform is needed.

1. **Turn on Pages:** in the repo open *Settings > Pages*, set *Source* to *Deploy from a branch*, choose branch `main` and folder `/ (root)`, and save. The site appears at `https://<username>.github.io/<repo>/` within a minute or two.
2. **Buy the domain** (for example on Cloudflare Registrar).
3. **Point the domain at GitHub** (Cloudflare: *DNS > Records*), with the proxy set to *DNS only* (grey cloud) while GitHub issues the HTTPS certificate:
   - `A` records for the bare domain (`@`): `185.199.108.153`, `185.199.109.153`, `185.199.110.153`, `185.199.111.153`
   - `CNAME` for `www`: `<username>.github.io`
4. **Tell GitHub the domain:** add a file named `CNAME` at the repo root containing just the domain (for example `subtotal.app`), or type it under *Settings > Pages > Custom domain*. When the check passes, tick *Enforce HTTPS*.

## Accounts: Supabase (about 10 minutes)

1. **Create a Supabase project** at supabase.com (free). Pick a strong database password and the region nearest you.
2. **Create the tables:** in Supabase open *SQL Editor*, paste all of `supabase/schema.sql`, and press *Run*. Then do the same with `supabase/stats.sql` (change `owner_email` in it to your own address first).
3. **Copy the keys:** in *Project Settings > API*, copy the *Project URL* and the *anon public* key into the two lines at the top of the script in `index.html` (`SUPABASE_URL`, `SUPABASE_ANON_KEY`). Never use the *service_role* key in the page.
4. **Set the site address:** in *Authentication > URL Configuration*, set *Site URL* to your domain (for example `https://subtotal.app`) and add it under *Redirect URLs*.
5. **Recommended settings** (*Authentication > Providers > Email*): keep *Confirm email* on and set the minimum password length to 10. Under *Authentication > Emails*, change the templates' wording to say Subtotal.

- Email links that no longer work (31 December 2026): a dead link does not say what it was for. A dead confirmation link, which is what someone gets when they sign up with an email that already has an account, now opens the log in screen with a note that names "Forgot password?"; a dead reset link still opens the reset request screen. The sign-up "check your inbox" text also says the link will not work if the email already has an account. The site still never says whether an email is registered. Checked by `website-tests/deadlink.js`.
