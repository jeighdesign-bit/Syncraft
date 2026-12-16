-- Run in a local test database after database/setup_welcome_credits.sql.
-- No real users, auth requests or generation calls.
BEGIN;
DO $$
DECLARE
  verified uuid := gen_random_uuid();
  delayed uuid := gen_random_uuid();
  anonymous_user uuid := gen_random_uuid();
BEGIN
  INSERT INTO auth.users (id, email, email_confirmed_at, is_anonymous)
  VALUES (verified, verified || '@example.test', now(), false),
         (delayed, delayed || '@example.test', NULL, false),
         (anonymous_user, anonymous_user || '@example.test', now(), true);

  IF NOT EXISTS (SELECT FROM public.profiles WHERE id = verified AND credits = 12 AND NOT welcome_credits_pending)
     OR NOT EXISTS (SELECT FROM public.profiles WHERE id = delayed AND credits = 0 AND welcome_credits_pending)
     OR NOT EXISTS (SELECT FROM public.profiles WHERE id = anonymous_user AND credits = 0 AND NOT welcome_credits_pending)
     OR EXISTS (SELECT FROM public.credit_logs WHERE user_id IN (delayed, anonymous_user)) THEN
    RAISE EXCEPTION 'Incorrect initial welcome grant or eligibility';
  END IF;

  -- Preserve an intervening top-up and an already-spent welcome balance.
  UPDATE public.profiles SET credits = 20 WHERE id = delayed;
  UPDATE auth.users SET email_confirmed_at = now() WHERE id = delayed;
  UPDATE public.profiles SET credits = 0 WHERE id = verified;
  UPDATE auth.users SET last_sign_in_at = now() WHERE id IN (verified, delayed);
  UPDATE auth.users SET email_confirmed_at = NULL WHERE id IN (verified, delayed);
  UPDATE auth.users SET email_confirmed_at = now() WHERE id IN (verified, delayed);

  IF NOT EXISTS (SELECT FROM public.profiles WHERE id = verified AND credits = 0)
     OR NOT EXISTS (SELECT FROM public.profiles WHERE id = delayed AND credits = 32 AND NOT welcome_credits_pending)
     OR (SELECT count(*) FROM public.credit_logs WHERE user_id IN (verified, delayed)) <> 2
     OR (SELECT count(DISTINCT user_id) FROM public.credit_logs
         WHERE user_id IN (verified, delayed) AND amount = 12
           AND transaction_type = 'grant' AND transaction_status = 'succeeded'
           AND feature = 'welcome_credits' AND verified_at IS NOT NULL
           AND idempotency_key = 'welcome_credits:' || user_id
           AND balance_before = CASE WHEN user_id = verified THEN 0 ELSE 20 END
           AND balance_after = balance_before + 12) <> 2 THEN
    RAISE EXCEPTION 'Expected exactly one verified 12-credit grant per eligible account';
  END IF;
END;
$$;
ROLLBACK;
