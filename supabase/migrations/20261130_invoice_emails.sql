-- The customer's copy of the tax invoice the site raised (src/lib/invoice-email.ts).
--
-- customer_email_claimed_at  set before sending, cleared if the send fails, so two
--                            overlapping runs cannot both email the buyer
-- customer_emailed_at        when it went; set = never again
-- customer_email             who it went to
-- customer_email_attempts    failed sends so far; stops at 3 and accounts are told
-- customer_email_error       the last failure
--
-- APPLY BEFORE INVOICE_EMAILS_FROM IS SET.
alter table order_completions
  add column if not exists customer_email_claimed_at timestamptz,
  add column if not exists customer_emailed_at       timestamptz,
  add column if not exists customer_email            text,
  add column if not exists customer_email_attempts   integer not null default 0,
  add column if not exists customer_email_error      text;
