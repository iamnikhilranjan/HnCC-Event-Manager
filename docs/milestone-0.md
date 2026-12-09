# M0 Foundation

Run `npm ci` and `npm run dev` to open the Code Camp 2K26 shell locally.
Run `npm run typecheck`, `npm test`, and `npm run build` for the same web
checks as GitHub Actions. The build output is in `apps/web/dist`.

## Verified

- [x] The staging shell, manifest and service worker respond over HTTPS at
  `https://hncc-event-manager-staging.vercel.app`.
- [x] The staging Supabase Auth Site URL points to the live Vercel deployment.
- [x] The HnCC Gmail inbox received a Supabase Auth invitation via SES SMTP.
- [x] Supabase recorded a successful password update through the staging recovery flow.
- [x] SES in Mumbai verified the HnCC domain and custom MAIL FROM records.
- [x] The environment example lists public configuration and secret names.

The staging Auth SMTP credential only allows mail from `events@hnccbits.com`
to `hnccbits@gmail.com`. The application SES configuration set is
`hncc-event-manager`, with bounce and complaint suppression.

## Pending

- [ ] Publish the first source commit to the GitHub repository and verify Actions.
- [ ] Verify the staging hostname in the Vercel scope that can manage the club
  domain. The personal staging scope returned a domain ownership error for
  `staging-events.hnccbits.com`. GoDaddy remains the authoritative DNS provider.
- [ ] Confirm registration email consent and implement and verify application
  bounce and complaint handling before submitting the SES production request.
- [ ] Set up a separate production Supabase project and a private encrypted
  backup destination. Record a successful backup and restore check.
