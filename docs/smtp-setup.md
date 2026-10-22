# SMTP Setup

SMTP is used for administrator invitations. Rank-and-File employee login
provisioning does not send email or verification codes.

## Recommended production setup

Use a transactional SMTP provider with a verified domain. Example values for
Resend SMTP:

```env
SMTP_HOST=smtp.resend.com
SMTP_PORT=465
SMTP_SECURE=true
SMTP_USER=resend
SMTP_PASS=<Resend API key>
MAIL_FROM_EMAIL=auth@yourdomain.com
MAIL_FROM_NAME=Mahalo
MAIL_REPLY_TO=you@example.com
```

- `MAIL_FROM_EMAIL` must belong to a domain verified with the provider.
- `MAIL_REPLY_TO` is optional.
- Restart the application after changing SMTP credentials.
- Configure SPF, DKIM, and DMARC for the sending domain.

## Employee first-time access

HR provisions Rank-and-File access from Employee Readiness and communicates the
credentials outside the application. Employees sign in with their assigned
email and an initial password made from their normalized lowercase last name
plus employee number without leading zeroes. After that sign-in, they must set
a permanent password containing at least six characters.

No employee onboarding password, verification code, or OTP is sent through
SMTP.

## Inbound email

SMTP only sends outbound email. Reading incoming mail would require a separate
mechanism such as IMAP polling or an email-provider webhook.
