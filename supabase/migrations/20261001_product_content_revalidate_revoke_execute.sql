-- Take product_content_revalidate() off the public API.
--
-- The security advisor flagged it: a SECURITY DEFINER function in `public` is
-- exposed by PostgREST as /rest/v1/rpc/product_content_revalidate, and
-- Postgres grants EXECUTE to PUBLIC by default, with Supabase adding explicit
-- grants to anon and authenticated on top. Nothing is meant to call it that
-- way: its only callers are the two triggers on product_content created in
-- 20260921_product_content_revalidate_webhook.sql, and the loader pings the
-- site itself rather than going through this function.
--
-- REVOKING DOES NOT BREAK THE TRIGGERS. Postgres checks EXECUTE on a trigger
-- function when the trigger is CREATED, not each time it fires, so an UPDATE
-- by any role still runs it. The owner (postgres) and service_role keep their
-- grants.

revoke execute on function public.product_content_revalidate() from anon, authenticated, public;

-- ---------------------------------------------------------------- verifying
--
--   select has_function_privilege('anon', 'public.product_content_revalidate()', 'execute');          -- false
--   select has_function_privilege('authenticated', 'public.product_content_revalidate()', 'execute'); -- false
--
-- Then fire the trigger as in the 20260921 file (update updated_by to
-- 'webhook-test', read net._http_response in a separate run, put it back to
-- 'content.load') and expect a 200.
